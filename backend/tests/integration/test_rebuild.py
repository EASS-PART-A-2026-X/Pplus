"""Ledger rebuild/compare (spec §7.4, §6.6; spec test 14 part b: manual tampering is reported).

Documents cannot be posted yet (Task 4.5), so moves and balances are inserted directly:
as `pplus_app` through a tenant-bound UnitOfWork (it may INSERT `stock_move`), and the
tampering of `stock_balance` is done as `pplus_migrator`, as spec test 14 says.
"""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass
from datetime import timedelta
from decimal import Decimal
from typing import Any
from uuid import UUID

import httpx
from sqlalchemy import event, text
from sqlalchemy.ext.asyncio import AsyncEngine

from app.modules.ledger.rebuild import compute_drift
from app.platform.clock import utcnow
from app.platform.db import UnitOfWork
from app.platform.ids import uuid7
from tests.conftest import OTHER_TENANT_SLUG, key
from tests.helpers import assert_problem, fetch, outbox_payloads
from tests.integration.sql_helpers import (
    ensure_reason,
    insert_document,
    insert_document_line,
    insert_location,
    insert_min_item,
    insert_stock_move,
    insert_user,
)

UowFactory = Callable[[UUID | None], UnitOfWork]
NO_LOT = "00000000-0000-0000-0000-000000000000"
REBUILD = "/api/v1/admin/ledger/rebuild"
CHECKS = "/api/v1/admin/ledger/checks"
_T = "NULLIF(current_setting('app.tenant_id', true), '')::uuid"


@dataclass(frozen=True)
class Stock:
    tenant_id: UUID
    item: UUID
    main: UUID
    adjustment: UUID


async def _tenant_id(engine: AsyncEngine, slug: str) -> UUID:
    async with engine.connect() as conn:
        found = (await conn.execute(text("SELECT tenant_id_by_slug(:s)"), {"s": slug})).scalar_one()
    return UUID(str(found))


async def _insert_balance(uow: UnitOfWork, item: UUID, location: UUID, on_hand: Decimal) -> None:
    await uow.session.execute(
        text(
            f"INSERT INTO stock_balance (tenant_id, item_id, location_id, on_hand, updated_at)"
            f" VALUES ({_T}, :item, :loc, :qty, now())"
        ),
        {"item": item, "loc": location, "qty": on_hand},
    )


async def _receive(
    uow_factory: UowFactory,
    tenant_id: UUID,
    qty: Decimal = Decimal(500),
    *,
    balances: bool = True,
    source_kind: str = "adjustment",
) -> Stock:
    """One move `source -> main` of `qty` base units, plus (optionally) the matching
    `stock_balance` rows (+qty at main, -qty at the source location, field `adjustment`).
    The source is a new location of `source_kind` (an adjustment location by default)."""
    tag = uuid7().hex[-8:]
    async with uow_factory(tenant_id) as uow:
        item = await insert_min_item(uow, sku=f"RB-{tag}")
        main = await insert_location(uow)
        adjustment = await insert_location(uow, kind=source_kind)
        reason = await ensure_reason(uow, "rebuild_test")
        user = await insert_user(uow, f"rb-{tag}@example.com")
        doc = await insert_document(uow, reason_code=reason)
        line = await insert_document_line(
            uow,
            document_id=doc,
            item_id=item,
            location_from_id=adjustment,
            location_to_id=main,
        )
        await insert_stock_move(
            uow,
            item_id=item,
            location_from_id=adjustment,
            location_to_id=main,
            document_id=doc,
            line_id=line,
            user_id=user,
            qty_base=qty,
            reason_code=reason,
        )
        if balances:
            await _insert_balance(uow, item, main, qty)
            await _insert_balance(uow, item, adjustment, -qty)
    return Stock(tenant_id=tenant_id, item=item, main=main, adjustment=adjustment)


async def _as_migrator(engine: AsyncEngine, tenant_id: UUID, sql: str, **params: object) -> None:
    """Run `sql` as pplus_migrator with the tenant bound (works without superuser, too)."""
    async with engine.begin() as conn:
        await conn.execute(
            text("SELECT set_config('app.tenant_id', :tid, true)"), {"tid": str(tenant_id)}
        )
        await conn.execute(text(sql), params)


async def _rebuild(client: httpx.AsyncClient) -> dict[str, Any]:
    r = await client.post(REBUILD, headers=key())
    assert r.status_code == 200, r.text
    body: dict[str, Any] = r.json()
    return body


async def test_rebuild_consistent_ledger_reports_zero_drift(
    client: httpx.AsyncClient,
    app_engine: AsyncEngine,
    migrator_engine: AsyncEngine,
    uow_factory: UowFactory,
) -> None:
    await _receive(uow_factory, await _tenant_id(app_engine, "pplus"))

    c = await _rebuild(client)

    assert (c["drift_count"], c["drift"], c["triggered_by"]) == (0, [], "manual")
    assert set(c) == {"id", "run_at", "drift", "drift_count", "triggered_by"}
    rows = await fetch(
        migrator_engine,
        "SELECT drift, drift_count, triggered_by FROM balance_check WHERE id = :i",
        i=UUID(str(c["id"])),
    )
    assert rows == [{"drift": [], "drift_count": 0, "triggered_by": "manual"}]
    assert await outbox_payloads(migrator_engine, "balance.drift") == []


async def test_rebuild_reports_exactly_the_tampered_row(
    client: httpx.AsyncClient,
    app_engine: AsyncEngine,
    migrator_engine: AsyncEngine,
    uow_factory: UowFactory,
) -> None:
    """Spec test 14, part b: a manual tampering of stock_balance is reported, not corrected."""
    s = await _receive(uow_factory, await _tenant_id(app_engine, "pplus"))
    await _as_migrator(
        migrator_engine,
        s.tenant_id,
        "UPDATE stock_balance SET on_hand = on_hand + 1 WHERE item_id = :i AND location_id = :l",
        i=s.item,
        l=s.main,
    )

    c = await _rebuild(client)

    expected = {
        "item_id": str(s.item),
        "location_id": str(s.main),
        "lot_id": NO_LOT,
        "ledger_on_hand": "500",
        "balance_on_hand": "501",
    }
    assert c["drift_count"] == 1
    assert c["drift"] == [expected]
    stored = await fetch(
        migrator_engine, "SELECT drift FROM balance_check WHERE id = :i", i=UUID(str(c["id"]))
    )
    assert stored[0]["drift"] == [expected]
    assert await outbox_payloads(migrator_engine, "balance.drift") == [
        {"check_id": c["id"], "drift_count": 1}
    ]
    rows = await fetch(
        migrator_engine,
        "SELECT on_hand FROM stock_balance WHERE item_id = :i AND location_id = :l",
        i=s.item,
        l=s.main,
    )
    assert rows[0]["on_hand"] == Decimal("501")  # never auto-corrected


async def test_rebuild_reports_missing_rows_on_either_side(
    client: httpx.AsyncClient,
    app_engine: AsyncEngine,
    uow_factory: UowFactory,
) -> None:
    tenant_id = await _tenant_id(app_engine, "pplus")
    # Ledger moves without any balance rows: both sides of the move are reported.
    s = await _receive(uow_factory, tenant_id, Decimal("2.5"), balances=False)
    # A non-zero balance with no moves behind it is reported; a zero one is not.
    async with uow_factory(tenant_id) as uow:
        orphan = await insert_location(uow)
        zero = await insert_location(uow)
        await _insert_balance(uow, s.item, orphan, Decimal(7))
        await _insert_balance(uow, s.item, zero, Decimal(0))

    c = await _rebuild(client)

    got = {(d["location_id"], d["ledger_on_hand"], d["balance_on_hand"]) for d in c["drift"]}
    assert got == {
        (str(s.main), "2.5", "0"),
        (str(s.adjustment), "-2.5", "0"),
        (str(orphan), "0", "7"),
    }
    assert c["drift_count"] == 3


async def test_rebuild_sees_only_the_callers_tenant(
    client: httpx.AsyncClient,
    second_tenant_client: httpx.AsyncClient,
    app_engine: AsyncEngine,
    migrator_engine: AsyncEngine,
    uow_factory: UowFactory,
) -> None:
    other_tenant = await _tenant_id(app_engine, OTHER_TENANT_SLUG)
    await _receive(uow_factory, await _tenant_id(app_engine, "pplus"))
    other = await _receive(uow_factory, other_tenant, balances=False)

    mine = await _rebuild(client)
    theirs = await _rebuild(second_tenant_client)

    assert mine["drift_count"] == 0
    assert theirs["drift_count"] == 2
    assert {d["item_id"] for d in theirs["drift"]} == {str(other.item)}
    mine_checks = (await client.get(CHECKS)).json()["items"]
    assert [c["id"] for c in mine_checks] == [mine["id"]]
    tenants = await fetch(
        migrator_engine, "SELECT tenant_id FROM balance_check WHERE id = :i", i=UUID(theirs["id"])
    )
    assert tenants == [{"tenant_id": other_tenant}]


async def test_checks_lists_newest_first(client: httpx.AsyncClient) -> None:
    first = await _rebuild(client)
    second = await _rebuild(client)

    r = await client.get(CHECKS)

    assert r.status_code == 200
    body = r.json()
    assert body["next_cursor"] is None
    assert [c["id"] for c in body["items"]] == [second["id"], first["id"]]
    assert body["items"][0]["run_at"] >= body["items"][1]["run_at"]


async def test_checks_returns_at_most_the_newest_20(
    client: httpx.AsyncClient, app_engine: AsyncEngine, uow_factory: UowFactory
) -> None:
    tenant_id = await _tenant_id(app_engine, "pplus")
    base = utcnow() - timedelta(days=1)
    ids: list[UUID] = []
    async with uow_factory(tenant_id) as uow:
        for n in range(22):
            ids.append(uuid7())
            await uow.session.execute(
                text(
                    f"INSERT INTO balance_check (id, tenant_id, run_at, drift, drift_count,"
                    f" triggered_by) VALUES (:id, {_T}, :at, '[]', 0, 'scheduled')"
                ),
                {"id": ids[-1], "at": base + timedelta(minutes=n)},
            )

    items = (await client.get(CHECKS)).json()["items"]

    assert [c["id"] for c in items] == [str(i) for i in reversed(ids[2:])]
    assert {c["triggered_by"] for c in items} == {"scheduled"}


async def test_rebuild_is_idempotent_and_requires_a_key(
    client: httpx.AsyncClient, migrator_engine: AsyncEngine
) -> None:
    headers = key()
    first = await client.post(REBUILD, headers=headers)
    replay = await client.post(REBUILD, headers=headers)

    assert first.status_code == replay.status_code == 200
    assert replay.json() == first.json()
    assert replay.headers.get("Idempotency-Replayed") == "true"
    assert len(await fetch(migrator_engine, "SELECT id FROM balance_check")) == 1
    assert_problem(await client.post(REBUILD), 428, "idempotency.required")


async def test_rebuild_counts_both_sides_of_an_internal_transfer(
    client: httpx.AsyncClient, app_engine: AsyncEngine, uow_factory: UowFactory
) -> None:
    tenant_id = await _tenant_id(app_engine, "pplus")
    consistent = await _receive(uow_factory, tenant_id, Decimal(3), source_kind="internal")
    missing = await _receive(
        uow_factory, tenant_id, Decimal(4), source_kind="internal", balances=False
    )

    c = await _rebuild(client)

    got = {(d["location_id"], d["ledger_on_hand"], d["balance_on_hand"]) for d in c["drift"]}
    assert got == {(str(missing.main), "4", "0"), (str(missing.adjustment), "-4", "0")}
    assert consistent.item not in {UUID(d["item_id"]) for d in c["drift"]}


async def test_compute_drift_reads_both_tables_in_one_statement(
    app_engine: AsyncEngine, uow_factory: UowFactory
) -> None:
    """Ruling R41: at READ COMMITTED each statement has its own snapshot, so stock_move and
    stock_balance must be read by the same statement or a concurrent posting shows as drift."""
    tenant_id = await _tenant_id(app_engine, "pplus")
    await _receive(uow_factory, tenant_id)
    statements: list[str] = []

    def capture(*args: Any) -> None:
        statements.append(str(args[2]))  # (conn, cursor, statement, params, context, many)

    event.listen(app_engine.sync_engine, "before_cursor_execute", capture)
    try:
        async with uow_factory(tenant_id) as uow:
            statements.clear()  # only what compute_drift issues
            drift = await compute_drift(uow.session)
    finally:
        event.remove(app_engine.sync_engine, "before_cursor_execute", capture)

    assert drift == []
    touching = [s for s in statements if "stock_move" in s or "stock_balance" in s]
    assert len(touching) == 1, statements
    assert "stock_move" in touching[0]
    assert "stock_balance" in touching[0]
