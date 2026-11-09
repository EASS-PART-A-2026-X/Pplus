"""Reversal (spec 6.5, plan D11; spec 8.3 test 10)."""

from __future__ import annotations

import asyncio
from collections.abc import Callable
from uuid import UUID

import httpx
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from app.platform.db import UnitOfWork
from tests.conftest import key
from tests.factories import (
    make_adjustment,
    make_customer,
    make_item,
    make_receipt,
    make_shipment,
    make_supplier,
    on_hand,
    post_doc,
    stock_in,
)
from tests.helpers import assert_problem, audit_actions, audit_diff, fetch, outbox_payloads

LedgerState = tuple[set[tuple[str, ...]], set[tuple[str, ...]]]


async def _ledger_state(engine: AsyncEngine, item_ids: list[UUID]) -> LedgerState:
    """Every non-zero `stock_balance` row of the items (internal and counterparty
    locations) and their non-zero `item_stat` rows. Zero rows are dropped: posting
    upserts balance rows (`ensure_rows`) and `item_stat` that may not have existed."""
    ids = [str(i) for i in item_ids]
    balances = await fetch(
        engine,
        "SELECT item_id, location_id, lot_id, on_hand FROM stock_balance"
        " WHERE item_id = ANY(CAST(:ids AS uuid[])) AND on_hand <> 0",
        ids=ids,
    )
    stats = await fetch(
        engine,
        "SELECT item_id, on_hand, reserved, available FROM item_stat"
        " WHERE item_id = ANY(CAST(:ids AS uuid[]))"
        " AND (on_hand <> 0 OR reserved <> 0 OR available <> 0)",
        ids=ids,
    )
    return (
        {tuple(str(v) for v in row.values()) for row in balances},
        {tuple(str(v) for v in row.values()) for row in stats},
    )


async def test_reverse_mirrors_moves_restores_balances_and_blocks_second(
    client: httpx.AsyncClient, migrator_engine: AsyncEngine
) -> None:  # spec test 10
    item = await make_item(client)
    cus = await make_customer(client)
    await stock_in(client, item.id, "4", "carton")  # 1000
    before = await _ledger_state(migrator_engine, [item.id])
    r = await post_doc(client, await make_shipment(client, cus.id, [(item.id, "1", "carton")]))
    assert r.status_code == 200, r.text
    shp = r.json()
    assert await on_hand(client, item.id) == "750"

    r = await client.post(f"/api/v1/documents/{shp['id']}/reverse", headers=key())
    assert r.status_code == 200, r.text
    rev = r.json()
    assert (rev["kind"], rev["source"], rev["status"], rev["ref_document_id"], rev["number"]) == (
        "shipment",
        "reversal",
        "posted",
        shp["id"],
        2,
    )
    assert (rev["customer_id"], rev["external_ref"]) == (shp["customer_id"], None)
    [orig_move] = shp["lines"][0]["moves"]
    [rev_move] = rev["lines"][0]["moves"]
    assert (rev_move["location_from_id"], rev_move["location_to_id"]) == (
        orig_move["location_to_id"],
        orig_move["location_from_id"],
    )
    assert (rev_move["qty_base"], rev_move["reverses_move_id"]) == ("250", orig_move["id"])
    assert (rev["lines"][0]["qty"], rev["lines"][0]["uom_code"]) == ("1", "carton")
    assert await on_hand(client, item.id) == "1000"
    assert await _ledger_state(migrator_engine, [item.id]) == before

    original = (await client.get(f"/api/v1/documents/{shp['id']}")).json()
    assert (original["status"], original["reversed_by_document_id"]) == ("posted", rev["id"])
    r = await client.post(f"/api/v1/documents/{shp['id']}/reverse", headers=key())
    assert_problem(r, 409, "document.already_reversed")

    assert [
        p["reversal_document_id"]
        for p in await outbox_payloads(migrator_engine, "document.reversed")
    ] == [rev["id"]]
    assert (await audit_actions(migrator_engine, "document", shp["id"]))[-1] == "reverse"
    assert await audit_diff(migrator_engine, "document", shp["id"], "reverse") == {
        "reversed_by_document_id": {"from": None, "to": rev["id"]}
    }


async def test_reverse_restores_every_balance_and_item_stat(
    client: httpx.AsyncClient, migrator_engine: AsyncEngine
) -> None:  # spec test 10: "balances return to the prior values", every location
    a = await make_item(client)
    b = await make_item(client)
    sup = await make_supplier(client)
    cus = await make_customer(client)
    await stock_in(client, b.id, "2", "carton")  # 500 of b, so the shipment can post

    # Receipt (supplier -> internal) of an item that had no stock at all.
    before = await _ledger_state(migrator_engine, [a.id, b.id])
    r = await post_doc(client, await make_receipt(client, sup.id, [(a.id, "3", "carton")]))
    assert r.status_code == 200, r.text
    rct = r.json()
    assert await _ledger_state(migrator_engine, [a.id, b.id]) != before
    r = await client.post(f"/api/v1/documents/{rct['id']}/reverse", headers=key())
    assert r.status_code == 200, r.text
    assert await _ledger_state(migrator_engine, [a.id, b.id]) == before

    # Two-line shipment (internal -> customer) of two items.
    await stock_in(client, a.id, "1", "carton")
    before = await _ledger_state(migrator_engine, [a.id, b.id])
    shp = await make_shipment(client, cus.id, [(a.id, "2", "roll"), (b.id, "1", "carton")])
    r = await post_doc(client, shp)
    assert r.status_code == 200, r.text
    assert await _ledger_state(migrator_engine, [a.id, b.id]) != before
    r = await client.post(f"/api/v1/documents/{shp.id}/reverse", headers=key())
    assert r.status_code == 200, r.text
    assert len(r.json()["lines"]) == 2
    assert await _ledger_state(migrator_engine, [a.id, b.id]) == before


async def test_a_reversal_can_itself_be_reversed(
    client: httpx.AsyncClient, migrator_engine: AsyncEngine
) -> None:
    """A reversal is a posted document like any other (spec: reverse = posted only), so
    it can be reversed once; that re-applies the original effect."""
    item = await make_item(client)
    sup = await make_supplier(client)
    r = await post_doc(client, await make_receipt(client, sup.id, [(item.id, "1", "carton")]))
    assert r.status_code == 200, r.text
    rct = r.json()
    after_receipt = await _ledger_state(migrator_engine, [item.id])
    r = await client.post(f"/api/v1/documents/{rct['id']}/reverse", headers=key())
    assert r.status_code == 200, r.text
    rev = r.json()
    assert await on_hand(client, item.id) == "0"

    r = await client.post(f"/api/v1/documents/{rev['id']}/reverse", headers=key())
    assert r.status_code == 200, r.text
    rev2 = r.json()
    assert (rev2["source"], rev2["ref_document_id"], rev2["number"]) == (
        "reversal",
        rev["id"],
        3,
    )
    assert rev2["lines"][0]["moves"][0]["reverses_move_id"] == rev["lines"][0]["moves"][0]["id"]
    assert await on_hand(client, item.id) == "250"
    assert await _ledger_state(migrator_engine, [item.id]) == after_receipt
    # The first reversal is now reversed too; the original keeps its link.
    got = (await client.get(f"/api/v1/documents/{rev['id']}")).json()
    assert got["reversed_by_document_id"] == rev2["id"]
    r = await client.post(f"/api/v1/documents/{rev['id']}/reverse", headers=key())
    assert_problem(r, 409, "document.already_reversed")


async def test_reverse_receipt_after_stock_left_is_stock_negative(
    client: httpx.AsyncClient, migrator_engine: AsyncEngine
) -> None:
    item = await make_item(client)
    cus = await make_customer(client)
    sup = await make_supplier(client)
    r = await post_doc(client, await make_receipt(client, sup.id, [(item.id, "1", "carton")]))
    assert r.status_code == 200, r.text
    rct = r.json()
    r = await post_doc(client, await make_shipment(client, cus.id, [(item.id, "1", "carton")]))
    assert r.status_code == 200, r.text
    r = await client.post(f"/api/v1/documents/{rct['id']}/reverse", headers=key())
    assert_problem(r, 422, "stock.negative")
    # Nothing of the failed reversal stays behind.
    original = (await client.get(f"/api/v1/documents/{rct['id']}")).json()
    assert original["reversed_by_document_id"] is None
    rows = await fetch(
        migrator_engine, "SELECT 1 FROM document WHERE ref_document_id = :i", i=rct["id"]
    )
    assert rows == []


async def test_reverse_multi_line_adjustment_mirrors_every_move(
    client: httpx.AsyncClient,
) -> None:
    a = await make_item(client)
    b = await make_item(client)
    await stock_in(client, a.id, "2", "carton")  # 500
    adj = await make_adjustment(
        client, "count_error", [(a.id, "-1", "carton"), (b.id, "3", "unit")]
    )
    r = await post_doc(client, adj)
    assert r.status_code == 200, r.text
    posted = r.json()
    assert (await on_hand(client, a.id), await on_hand(client, b.id)) == ("250", "3")

    r = await client.post(f"/api/v1/documents/{adj.id}/reverse", headers=key())
    assert r.status_code == 200, r.text
    rev = r.json()
    assert (rev["kind"], rev["reason_code"]) == ("adjustment", "count_error")
    orig_moves = [ln["moves"][0] for ln in posted["lines"]]
    rev_moves = [ln["moves"][0] for ln in rev["lines"]]
    assert [m["reverses_move_id"] for m in rev_moves] == [m["id"] for m in orig_moves]
    for o, m in zip(orig_moves, rev_moves, strict=True):
        assert (m["location_from_id"], m["location_to_id"], m["qty_base"]) == (
            o["location_to_id"],
            o["location_from_id"],
            o["qty_base"],
        )
    assert (await on_hand(client, a.id), await on_hand(client, b.id)) == ("500", "0")


async def test_reverse_is_allowed_under_the_approval_rule(client: httpx.AsyncClient) -> None:
    """The reversal is posted by the system: the approval rule does not hold it back."""
    item = await make_item(client)
    sup = await make_supplier(client)
    r = await post_doc(client, await make_receipt(client, sup.id, [(item.id, "1", "carton")]))
    assert r.status_code == 200, r.text
    rct = r.json()
    r = await client.patch(
        "/api/v1/tenant/rules", json={"require_approval_before_post": True}, headers=key()
    )
    assert r.status_code == 200, r.text
    r = await client.post(f"/api/v1/documents/{rct['id']}/reverse", headers=key())
    assert r.status_code == 200, r.text
    assert await on_hand(client, item.id) == "0"


async def test_reverse_cancelled_is_immutable(client: httpx.AsyncClient) -> None:
    item = await make_item(client)
    sup = await make_supplier(client)
    doc = await make_receipt(client, sup.id, [(item.id, "1", "carton")])
    r = await client.post(f"/api/v1/documents/{doc.id}/cancel", json={"version": 1}, headers=key())
    assert r.status_code == 200, r.text
    r = await client.post(f"/api/v1/documents/{doc.id}/reverse", headers=key())
    assert_problem(r, 409, "document.immutable")


async def test_concurrent_reverses_one_wins(
    client: httpx.AsyncClient, migrator_engine: AsyncEngine
) -> None:
    item = await make_item(client)
    sup = await make_supplier(client)
    r = await post_doc(client, await make_receipt(client, sup.id, [(item.id, "2", "carton")]))
    assert r.status_code == 200, r.text
    rct = r.json()
    url = f"/api/v1/documents/{rct['id']}/reverse"
    results = await asyncio.gather(client.post(url, headers=key()), client.post(url, headers=key()))
    codes = sorted(r.status_code for r in results)
    assert codes == [200, 409], [r.text for r in results]
    loser = next(r for r in results if r.status_code == 409)
    assert_problem(loser, 409, "document.already_reversed")
    assert await on_hand(client, item.id) == "0"
    rows = await fetch(
        migrator_engine, "SELECT 1 FROM document WHERE ref_document_id = :i", i=rct["id"]
    )
    assert len(rows) == 1


async def test_unique_reverses_move_index_is_the_final_guard(
    client: httpx.AsyncClient,
    app_engine: AsyncEngine,
    uow_factory: Callable[[UUID | None], UnitOfWork],
) -> None:
    """With the service check bypassed (the link cleared behind its back), the unique
    `reverses_move_id` index still refuses a second reversal: 409, not 500."""
    item = await make_item(client)
    sup = await make_supplier(client)
    r = await post_doc(client, await make_receipt(client, sup.id, [(item.id, "2", "carton")]))
    assert r.status_code == 200, r.text
    rct = r.json()
    r = await client.post(f"/api/v1/documents/{rct['id']}/reverse", headers=key())
    assert r.status_code == 200, r.text

    async with app_engine.connect() as conn:
        tenant_id = (await conn.execute(text("SELECT tenant_id_by_slug('pplus')"))).scalar_one()
    async with uow_factory(tenant_id) as uow:
        await uow.session.execute(
            text("UPDATE document SET reversed_by_document_id = NULL WHERE id = :i"),
            {"i": rct["id"]},
        )
    # Let the second reversal get past the negative-stock guard to the move insert.
    r = await client.patch(
        "/api/v1/tenant/rules", json={"allow_negative_stock": True}, headers=key()
    )
    assert r.status_code == 200, r.text

    r = await client.post(f"/api/v1/documents/{rct['id']}/reverse", headers=key())
    assert_problem(r, 409, "document.already_reversed")
    assert await on_hand(client, item.id) == "0"
