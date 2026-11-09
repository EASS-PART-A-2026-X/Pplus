"""Concurrent posting (spec 8.3 test 11, ADR 0002).

Two documents touching the same balance rows in opposite line order are posted at the same
time through the app's pooled engine, so each request runs its own transaction on its own
Postgres connection. Sorted `NOWAIT` locks mean: no deadlock ever, the loser (if any) gets
`409 stock.busy`, and at least one of the two always posts.

Left alone, the two requests rarely reach the balance step at the same moment (one is a few
round trips ahead and simply finds the rows held), so a lock-order bug would go unseen. Two
starting gates, held on side connections, line them up:

1. the document rows `FOR UPDATE`: both posts queue on step 1 (`SELECT document ... FOR
   UPDATE`, an unbounded wait) until Postgres shows both waiting;
2. a no-op `UPDATE` of the items' balance rows: after gate 1 opens, both posts queue in
   `ensure_rows` (`INSERT ... ON CONFLICT DO NOTHING` waits on an uncommitted update), right
   before the sorted `NOWAIT` locks. Gate 2 opens as soon as both wait, or after
   `GATE2_MAX_S` at the latest, well inside the 2 s `lock_timeout` of that step.

When gate 2 opens both run the lock step in lockstep. Tested: with keys locked in line order
instead of sorted order, rounds where both posts get `409 stock.busy` appear.
"""

from __future__ import annotations

import asyncio
import logging
from collections.abc import Sequence
from uuid import UUID

import httpx
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncConnection, AsyncEngine

from app.modules.documents.schemas import DocumentOutT
from tests.conftest import key
from tests.factories import (
    make_customer,
    make_item,
    make_receipt,
    make_shipment,
    make_supplier,
    on_hand,
    post_doc,
    stock_in,
)
from tests.helpers import assert_problem, fetch

log = logging.getLogger(__name__)

ROUNDS = 100
GATE1_MAX_S = 10.0  # unbounded wait on the document row: only a safety net
GATE2_MAX_S = 1.0  # must stay below the 2 s lock_timeout the posts wait under
_DEADLOCKS = "SELECT deadlocks FROM pg_stat_database WHERE datname = current_database()"


async def _deadlocks(engine: AsyncEngine) -> int:
    rows = await fetch(engine, _DEADLOCKS)
    return int(rows[0]["deadlocks"])


async def _tenant_id(app_engine: AsyncEngine) -> UUID:
    async with app_engine.connect() as conn:
        found = (await conn.execute(text("SELECT tenant_id_by_slug('pplus')"))).scalar_one()
    assert isinstance(found, UUID)
    return found


async def _waiting_backends(engine: AsyncEngine) -> int:
    rows = await fetch(engine, "SELECT count(DISTINCT pid) AS n FROM pg_locks WHERE NOT granted")
    return int(rows[0]["n"])


async def _until_waiting(
    probe: AsyncEngine, posts: Sequence[asyncio.Task[httpx.Response]], within_s: float
) -> bool:
    """Poll until every post waits on a lock; False after `within_s` (or if one finished)."""
    loop = asyncio.get_running_loop()
    deadline = loop.time() + within_s
    while await _waiting_backends(probe) < len(posts):
        if any(p.done() for p in posts) or loop.time() > deadline:
            return False
        await asyncio.sleep(0.002)
    return True


async def _bound(conn: AsyncConnection, tenant_id: UUID) -> None:
    await conn.execute(text("SELECT set_config('app.tenant_id', :t, true)"), {"t": str(tenant_id)})


async def _post_together(
    client: httpx.AsyncClient,
    *,
    gate_engine: AsyncEngine,
    probe: AsyncEngine,
    tenant_id: UUID,
    docs: Sequence[DocumentOutT],
    item_ids: Sequence[UUID],
) -> tuple[list[httpx.Response], bool]:
    """Post `docs` concurrently through the two starting gates (see the module docstring).

    Returns the responses and whether both posts were seen waiting at gate 2.
    """
    async with gate_engine.connect() as gate1, gate_engine.connect() as gate2:
        await gate1.begin()
        await gate2.begin()
        await _bound(gate1, tenant_id)
        await _bound(gate2, tenant_id)
        held = await gate1.execute(
            text("SELECT id FROM document WHERE id = ANY(:ids) FOR UPDATE"),
            {"ids": [d.id for d in docs]},
        )
        assert len(held.all()) == len(docs)
        await gate2.execute(
            text("UPDATE stock_balance SET on_hand = on_hand WHERE item_id = ANY(:ids)"),
            {"ids": list(item_ids)},
        )
        posts = [asyncio.create_task(post_doc(client, d)) for d in docs]
        try:
            assert await _until_waiting(probe, posts, GATE1_MAX_S), "posts never reached gate 1"
            await gate1.commit()  # waiters get the document rows as the commit releases them
            lined_up = await _until_waiting(probe, posts, GATE2_MAX_S)
            await gate2.rollback()
        except BaseException:
            for p in posts:  # never leave a request running into the next test
                p.cancel()
            await asyncio.gather(*posts, return_exceptions=True)
            raise
    return list(await asyncio.gather(*posts)), lined_up


async def test_opposite_order_documents_never_deadlock(
    client: httpx.AsyncClient, app_engine: AsyncEngine, migrator_engine: AsyncEngine
) -> None:  # spec test 11
    tenant_id = await _tenant_id(app_engine)
    deadlocks_at_start = await _deadlocks(migrator_engine)
    a = await make_item(client, sku="CC-A", display="unit", units=None)
    b = await make_item(client, sku="CC-B", display="unit", units=None)
    sup = await make_supplier(client)
    cus = await make_customer(client)
    for it in (a, b):
        await stock_in(client, it.id, "1000", "unit")

    ok_r = ok_s = busy_r = busy_s = in_lockstep = 0
    for _ in range(ROUNDS):
        rct = await make_receipt(client, sup.id, [(a.id, "1", "unit"), (b.id, "1", "unit")])
        shp = await make_shipment(client, cus.id, [(b.id, "1", "unit"), (a.id, "1", "unit")])
        (r1, r2), lined_up = await _post_together(
            client,
            gate_engine=app_engine,
            probe=migrator_engine,
            tenant_id=tenant_id,
            docs=[rct, shp],
            item_ids=[a.id, b.id],
        )
        in_lockstep += lined_up
        for r in (r1, r2):
            # A deadlock (SQLSTATE 40P01) or any other error would surface as a 500.
            assert r.status_code in (200, 409), r.text
            if r.status_code == 409:
                assert_problem(r, 409, "stock.busy")
        # Sorted lock order: whoever takes the first shared row first always gets through.
        assert 200 in (r1.status_code, r2.status_code), (r1.text, r2.text)
        ok_r += r1.status_code == 200
        ok_s += r2.status_code == 200
        busy_r += r1.status_code == 409
        busy_s += r2.status_code == 409

    log.info(
        "opposite-order rounds=%d lockstep=%d receipt ok=%d busy=%d, shipment ok=%d busy=%d",
        ROUNDS, in_lockstep, ok_r, busy_r, ok_s, busy_s,
    )  # fmt: skip
    assert in_lockstep >= ROUNDS * 9 // 10, (
        f"only {in_lockstep}/{ROUNDS} rounds lined up at the gate; the race is not being exercised"
    )
    expected = str(1000 + ok_r - ok_s)
    assert (await on_hand(client, a.id), await on_hand(client, b.id)) == (expected, expected)
    r = await client.post("/api/v1/admin/ledger/rebuild", headers=key())
    assert r.status_code == 200, r.text
    assert r.json()["drift_count"] == 0
    assert await _deadlocks(migrator_engine) == deadlocks_at_start


async def test_held_balance_lock_yields_exactly_one_stock_busy(
    client: httpx.AsyncClient, app_engine: AsyncEngine
) -> None:
    item = await make_item(client, display="unit", units=None)
    await stock_in(client, item.id, "10", "unit")
    cus = await make_customer(client)
    shp = await make_shipment(client, cus.id, [(item.id, "1", "unit")])
    tenant_id = await _tenant_id(app_engine)
    async with app_engine.connect() as conn, conn.begin():  # a second, raw connection
        await conn.execute(
            text("SELECT set_config('app.tenant_id', :t, true)"), {"t": str(tenant_id)}
        )
        held = await conn.execute(
            text("SELECT on_hand FROM stock_balance WHERE item_id = :i FOR UPDATE"),
            {"i": item.id},
        )
        assert len(held.all()) == 2  # supplier and internal rows of the receipt
        assert_problem(await post_doc(client, shp), 409, "stock.busy")
    r = await post_doc(client, shp)  # same version, fresh key, lock released
    assert r.status_code == 200, r.text
    assert await on_hand(client, item.id) == "9"
