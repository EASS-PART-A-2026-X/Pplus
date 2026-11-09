"""Posting (spec 7.3; 8.3 tests 2, 3, 4, 5, post half of 9, held-lock part of 11)."""

from __future__ import annotations

import time
from collections.abc import Callable
from decimal import Decimal
from typing import Any
from uuid import UUID

import httpx
import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from app.modules.documents.repo import DocumentRepo
from app.platform.db import UnitOfWork
from app.platform.ids import uuid7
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
from tests.helpers import assert_problem, audit_actions, fetch, outbox_payloads

UowFactory = Callable[[UUID | None], UnitOfWork]


async def _tenant_id(app_engine: AsyncEngine) -> UUID:
    async with app_engine.connect() as conn:
        found = (await conn.execute(text("SELECT tenant_id_by_slug('pplus')"))).scalar_one()
    assert isinstance(found, UUID)
    return found


async def _locations(client: httpx.AsyncClient) -> dict[str, str]:
    rows = (await client.get("/api/v1/locations")).json()["items"]
    return {row["kind"]: row["id"] for row in rows}


# --------------------------------------------------------------------------------------
# Spec 8.3 tests 2-5
# --------------------------------------------------------------------------------------


async def test_first_receipt_of_new_item_creates_balance(
    client: httpx.AsyncClient, migrator_engine: AsyncEngine
) -> None:  # spec test 2
    item = await make_item(client)
    sup = await make_supplier(client)
    assert (
        await fetch(migrator_engine, "SELECT 1 FROM stock_balance WHERE item_id = :i", i=item.id)
        == []
    )
    doc = await make_receipt(client, sup.id, [(item.id, "2", "carton")])
    r = await post_doc(client, doc)
    assert r.status_code == 200, r.text
    rows = await fetch(
        migrator_engine,
        "SELECT b.on_hand FROM stock_balance b JOIN location l ON l.id = b.location_id"
        " WHERE b.item_id = :i AND l.is_default",
        i=item.id,
    )
    assert [row["on_hand"] for row in rows] == [Decimal("500")]  # 2 x 250


async def test_post_receipt_full_effects_in_one_transaction(
    client: httpx.AsyncClient, migrator_engine: AsyncEngine
) -> None:  # spec test 3
    item = await make_item(client)
    sup = await make_supplier(client)
    d1 = await make_receipt(client, sup.id, [(item.id, "2", "carton")])
    d2 = await make_receipt(client, sup.id, [(item.id, "1", "roll")])
    r1 = await post_doc(client, d1)
    r2 = await post_doc(client, d2)
    adj = await make_adjustment(client, "count_error", [(item.id, "5", "unit")])
    r3 = await post_doc(client, adj)
    assert [r.status_code for r in (r1, r2, r3)] == [200, 200, 200], r3.text
    assert [
        (r.json()["status"], r.json()["number"], r.json()["display_number"], r.json()["version"])
        for r in (r1, r2, r3)
    ] == [
        ("posted", 1, "RCT-000001", 2),
        ("posted", 2, "RCT-000002", 2),
        ("posted", 1, "ADJ-000001", 2),
    ]
    body = r1.json()
    assert body["posted_at"] is not None
    assert body["posted_by"] is not None
    [line] = body["lines"]
    [m] = line["moves"]
    assert (line["uom_factor_snapshot"], line["qty_base"]) == ("250", "500")
    assert (m["qty_display"], m["qty_base"], m["uom_code"], m["uom_factor_snapshot"]) == (
        "2",
        "500",
        "carton",
        "250",
    )
    assert (m["document_kind"], m["document_number"], m["line_id"]) == (
        "receipt",
        "RCT-000001",
        line["id"],
    )
    locs = await _locations(client)
    assert (m["location_from_id"], m["location_to_id"]) == (locs["supplier"], locs["internal"])
    stamped = await fetch(
        migrator_engine,
        "SELECT location_from_id, location_to_id FROM document_line WHERE id = :i",
        i=UUID(line["id"]),
    )
    assert [(str(s["location_from_id"]), str(s["location_to_id"])) for s in stamped] == [
        (locs["supplier"], locs["internal"])
    ]
    keys = await fetch(
        migrator_engine, "SELECT idempotency_key FROM stock_move WHERE document_id = :d", d=d1.id
    )
    assert [k["idempotency_key"] for k in keys] == [f"{d1.id}:{line['id']}"]

    assert await on_hand(client, item.id) == "530"  # 500 + 25 + 5
    stat = await fetch(
        migrator_engine, "SELECT on_hand, available FROM item_stat WHERE item_id = :i", i=item.id
    )
    assert [(s["on_hand"], s["available"]) for s in stat] == [(Decimal("530"), Decimal("530"))]
    posted = await outbox_payloads(migrator_engine, "document.posted")
    assert [p["document_id"] for p in posted] == [str(d1.id), str(d2.id), str(adj.id)]
    assert (posted[0]["kind"], posted[0]["number"], posted[0]["item_ids"]) == (
        "receipt",
        1,
        [str(item.id)],
    )
    assert await audit_actions(migrator_engine, "document", d1.id) == ["create", "post"]
    # GET returns the same posted document with its moves.
    assert (await client.get(f"/api/v1/documents/{d1.id}")).json() == body


async def test_shipment_exceeding_available_is_422_then_allowed_by_rule(
    client: httpx.AsyncClient, migrator_engine: AsyncEngine
) -> None:  # spec test 4
    item = await make_item(client)
    cus = await make_customer(client)
    await stock_in(client, item.id, "1", "carton")  # 250
    shp = await make_shipment(client, cus.id, [(item.id, "2", "carton")])
    body = assert_problem(await post_doc(client, shp), 422, "stock.negative")
    locs = await _locations(client)
    assert (body["item_id"], body["location_id"], body["resulting_on_hand"]) == (
        str(item.id),
        locs["internal"],
        "-250",
    )
    # Nothing of the failed post persisted.
    assert (
        await fetch(migrator_engine, "SELECT 1 FROM stock_move WHERE document_id = :d", d=shp.id)
        == []
    )
    assert await on_hand(client, item.id) == "250"
    r = await client.patch(
        "/api/v1/tenant/rules", json={"allow_negative_stock": True}, headers=key()
    )
    assert r.status_code == 200, r.text
    r = await post_doc(client, shp)  # the failed post did not bump the version
    assert r.status_code == 200, r.text
    assert r.json()["number"] == 1  # the failed post consumed no number
    assert await on_hand(client, item.id) == "-250"


async def test_adjustment_negative_reduces_stock_and_other_requires_note(
    client: httpx.AsyncClient,
) -> None:  # spec test 5
    item = await make_item(client)
    await stock_in(client, item.id, "2", "carton")  # 500
    r = await post_doc(client, await make_adjustment(client, "damage", [(item.id, "-10", "unit")]))
    assert r.status_code == 200, r.text
    assert await on_hand(client, item.id) == "490"
    [m] = r.json()["lines"][0]["moves"]
    locs = await _locations(client)
    assert (m["location_from_id"], m["location_to_id"], m["qty_base"], m["reason_code"]) == (
        locs["internal"],
        locs["adjustment"],
        "10",
        "damage",
    )
    r = await client.post(
        "/api/v1/adjustments",
        json={
            "reason_code": "other",
            "lines": [{"item_id": str(item.id), "qty": "-1", "uom_code": "unit"}],
        },
        headers=key(),
    )
    assert_problem(r, 422, "adjustment.reason_note_required")


async def test_receipt_onto_negative_balance_with_rule_off_is_accepted(
    client: httpx.AsyncClient,
) -> None:  # R47: only a decrease is guarded
    item = await make_item(client)
    cus = await make_customer(client)
    await stock_in(client, item.id, "1", "carton")  # 250
    rules = "/api/v1/tenant/rules"
    r = await client.patch(rules, json={"allow_negative_stock": True}, headers=key())
    assert r.status_code == 200, r.text
    shp = await make_shipment(client, cus.id, [(item.id, "2", "carton")])
    assert (await post_doc(client, shp)).status_code == 200
    assert await on_hand(client, item.id) == "-250"
    r = await client.patch(rules, json={"allow_negative_stock": False}, headers=key())
    assert r.status_code == 200, r.text
    await stock_in(client, item.id, "1", "roll")  # +25 onto -250: accepted
    assert await on_hand(client, item.id) == "-225"
    # A decrease is still refused while the rule is off.
    shp = await make_shipment(client, cus.id, [(item.id, "1", "unit")])
    body = assert_problem(await post_doc(client, shp), 422, "stock.negative")
    assert body["resulting_on_hand"] == "-226"


# --------------------------------------------------------------------------------------
# item_stat and low-stock events
# --------------------------------------------------------------------------------------


async def test_low_stock_event_once_per_crossing(
    client: httpx.AsyncClient, migrator_engine: AsyncEngine
) -> None:
    item = await make_item(client, reorder_point="300")
    cus = await make_customer(client)
    await stock_in(client, item.id, "2", "carton")  # 500 >= 300 -> no event
    assert await outbox_payloads(migrator_engine, "item.low_stock") == []
    for qty, uom in (("1", "carton"), ("4", "roll")):  # 250 (< 300: event), then 150 (still low)
        shp = await make_shipment(client, cus.id, [(item.id, qty, uom)])
        assert (await post_doc(client, shp)).status_code == 200
    assert len(await outbox_payloads(migrator_engine, "item.low_stock")) == 1
    low = await fetch(
        migrator_engine, "SELECT low_since FROM item_stat WHERE item_id = :i", i=item.id
    )
    assert low[0]["low_since"] is not None
    await stock_in(client, item.id, "1", "carton")  # 400 -> low_since cleared
    low = await fetch(
        migrator_engine, "SELECT low_since FROM item_stat WHERE item_id = :i", i=item.id
    )
    assert low[0]["low_since"] is None
    shp = await make_shipment(client, cus.id, [(item.id, "1", "carton")])
    assert (await post_doc(client, shp)).status_code == 200  # 150 -> second event
    events = await outbox_payloads(migrator_engine, "item.low_stock")
    assert len(events) == 2
    assert events[-1] == {"item_id": str(item.id), "available": "150", "reorder_point": "300"}
    # The event follows the document.posted of the same post (step 13 after step 12).
    order = await fetch(
        migrator_engine,
        "SELECT event_type FROM outbox WHERE event_type IN ('document.posted', 'item.low_stock')"
        " ORDER BY id DESC LIMIT 2",
    )
    assert [o["event_type"] for o in order] == ["item.low_stock", "document.posted"]


# --------------------------------------------------------------------------------------
# Re-validation at post time
# --------------------------------------------------------------------------------------


async def test_posting_snapshots_factor_at_post_time(client: httpx.AsyncClient) -> None:
    item = await make_item(client)
    sup = await make_supplier(client)
    doc = await make_receipt(client, sup.id, [(item.id, "1", "carton")])
    units = [
        {"uom_code": "unit"},
        {"uom_code": "roll", "parent_uom_code": "unit", "factor_to_parent": "25"},
        {"uom_code": "carton", "parent_uom_code": "roll", "factor_to_parent": "12"},
    ]
    r = await client.put(
        f"/api/v1/items/{item.id}/units", json={"version": 1, "units": units}, headers=key()
    )
    assert r.status_code == 200, r.text
    r = await post_doc(client, doc)
    assert r.status_code == 200, r.text
    [line] = r.json()["lines"]
    assert (line["uom_factor_snapshot"], line["qty_base"]) == ("300", "300")
    assert await on_hand(client, item.id) == "300"


async def test_post_rejects_unit_removed_from_item_after_draft(
    client: httpx.AsyncClient, migrator_engine: AsyncEngine
) -> None:
    item = await make_item(client, display="unit")
    sup = await make_supplier(client)
    doc = await make_receipt(client, sup.id, [(item.id, "1", "carton")])
    units = [
        {"uom_code": "unit"},
        {"uom_code": "roll", "parent_uom_code": "unit", "factor_to_parent": "25"},
    ]
    r = await client.put(
        f"/api/v1/items/{item.id}/units", json={"version": 1, "units": units}, headers=key()
    )
    assert r.status_code == 200, r.text
    body = assert_problem(await post_doc(client, doc), 422, "uom.not_defined_for_item")
    assert body["detail"] == "carton"
    assert (
        await fetch(migrator_engine, "SELECT 1 FROM stock_balance WHERE item_id = :i", i=item.id)
        == []
    )
    assert (await client.get(f"/api/v1/documents/{doc.id}")).json()["status"] == "draft"


async def test_post_rechecks_duplicate_external_ref(
    client: httpx.AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:  # spec test 9, post half: the check runs again at post
    item = await make_item(client)
    sup = await make_supplier(client)
    doc = await make_receipt(client, sup.id, [(item.id, "1", "carton")], external_ref="DN-7")
    other = uuid7()
    seen: list[tuple[UUID, str, UUID | None]] = []

    async def found(
        session: Any, partner_id: UUID, external_ref: str, *, exclude: UUID | None
    ) -> UUID:
        seen.append((partner_id, external_ref, exclude))
        return other

    # The partial unique index keeps two live receipts with one ref out of the table, so
    # the post-time check (defence in depth) is driven through the repo lookup.
    monkeypatch.setattr(DocumentRepo, "receipt_with_ref", staticmethod(found))
    body = assert_problem(await post_doc(client, doc), 409, "receipt.duplicate_external_ref")
    assert body["existing_document_id"] == str(other)
    assert seen == [(sup.id, "DN-7", doc.id)]
    monkeypatch.undo()
    assert (await post_doc(client, doc)).status_code == 200


async def test_receipt_posts_after_first_with_same_ref_is_cancelled(
    client: httpx.AsyncClient, migrator_engine: AsyncEngine
) -> None:  # spec test 9, post half
    item = await make_item(client)
    sup = await make_supplier(client)
    first = await make_receipt(client, sup.id, [(item.id, "1", "carton")], external_ref="DN-9")
    async with migrator_engine.begin() as conn:  # cancel is Task 4.6; set the state directly
        await conn.execute(
            text("UPDATE document SET status = 'cancelled' WHERE id = :i"), {"i": first.id}
        )
    second = await make_receipt(client, sup.id, [(item.id, "1", "carton")], external_ref="dn-9")
    r = await post_doc(client, second)
    assert r.status_code == 200, r.text
    assert_problem(await post_doc(client, first), 409, "document.immutable")


# --------------------------------------------------------------------------------------
# State guards
# --------------------------------------------------------------------------------------


async def test_post_guards(client: httpx.AsyncClient) -> None:
    item = await make_item(client)
    sup = await make_supplier(client)
    doc = await make_receipt(client, sup.id, [(item.id, "1", "carton")])

    body = assert_problem(await post_doc(client, doc, version=7), 409, "version.conflict")
    assert body["current_version"] == 1
    assert body["changed_by"] is not None
    assert body["changed_at"] is not None

    assert (await post_doc(client, doc)).status_code == 200
    assert_problem(await post_doc(client, doc, version=2), 409, "document.already_posted")

    r = await client.post(f"/api/v1/documents/{uuid7()}/post", json={"version": 1}, headers=key())
    assert_problem(r, 404, "not_found")


async def test_post_empty_document_is_422_no_lines(client: httpx.AsyncClient) -> None:
    sup = await make_supplier(client)
    doc = await make_receipt(client, sup.id, [])
    assert_problem(await post_doc(client, doc), 422, "document.no_lines")


async def test_post_with_inactive_item_is_422(client: httpx.AsyncClient) -> None:
    item = await make_item(client)
    sup = await make_supplier(client)
    doc = await make_receipt(client, sup.id, [(item.id, "1", "carton")])
    r = await client.patch(
        f"/api/v1/items/{item.id}", json={"version": 1, "is_active": False}, headers=key()
    )
    assert r.status_code == 200, r.text
    body = assert_problem(await post_doc(client, doc), 422, "document.item_inactive")
    assert body["item_id"] == str(item.id)


async def test_post_requires_approval_when_rule_on(client: httpx.AsyncClient) -> None:
    item = await make_item(client)
    sup = await make_supplier(client)
    doc = await make_receipt(client, sup.id, [(item.id, "1", "carton")])
    r = await client.patch(
        "/api/v1/tenant/rules", json={"require_approval_before_post": True}, headers=key()
    )
    assert r.status_code == 200, r.text
    assert_problem(await post_doc(client, doc), 422, "document.approval_required")


async def test_post_is_idempotent_by_key(
    client: httpx.AsyncClient, migrator_engine: AsyncEngine
) -> None:
    item = await make_item(client)
    sup = await make_supplier(client)
    doc = await make_receipt(client, sup.id, [(item.id, "1", "carton")])
    headers = key()
    path = f"/api/v1/documents/{doc.id}/post"
    r1 = await client.post(path, json={"version": 1}, headers=headers)
    r2 = await client.post(path, json={"version": 1}, headers=headers)
    assert (r1.status_code, r2.status_code) == (200, 200)
    assert r2.headers["Idempotency-Replayed"] == "true"
    assert r1.json() == r2.json()
    moves = await fetch(
        migrator_engine, "SELECT 1 FROM stock_move WHERE document_id = :d", d=doc.id
    )
    assert len(moves) == 1


# --------------------------------------------------------------------------------------
# Lock contention (spec 7.3: 55P03 -> 409 stock.busy; 8.3 test 11, held-lock part)
# --------------------------------------------------------------------------------------


async def test_post_with_held_balance_lock_is_409_stock_busy(
    client: httpx.AsyncClient,
    app_engine: AsyncEngine,
    uow_factory: UowFactory,
    migrator_engine: AsyncEngine,
) -> None:
    item = await make_item(client)
    cus = await make_customer(client)
    await stock_in(client, item.id, "1", "carton")
    shp = await make_shipment(client, cus.id, [(item.id, "1", "roll")])
    headers = key()
    path = f"/api/v1/documents/{shp.id}/post"

    async with uow_factory(await _tenant_id(app_engine)) as holder:
        held = await holder.session.execute(
            text("SELECT on_hand FROM stock_balance WHERE item_id = :i FOR UPDATE"),
            {"i": item.id},
        )
        assert len(held.all()) == 2  # supplier and internal rows of the receipt
        r = await client.post(path, json={"version": 1}, headers=headers)
        assert_problem(r, 409, "stock.busy")
        await holder.session.rollback()

    # The failed post left nothing behind and released the idempotency claim.
    assert (
        await fetch(migrator_engine, "SELECT 1 FROM stock_move WHERE document_id = :d", d=shp.id)
        == []
    )
    assert (
        await fetch(
            migrator_engine,
            "SELECT 1 FROM stock_balance b JOIN location l ON l.id = b.location_id"
            " WHERE b.item_id = :i AND l.kind = 'customer'",
            i=item.id,
        )
        == []
    )
    assert await on_hand(client, item.id) == "250"
    r = await client.post(path, json={"version": 1}, headers=headers)  # same key: a retry
    assert r.status_code == 200, r.text
    assert "Idempotency-Replayed" not in r.headers
    assert r.json()["number"] == 1
    assert await on_hand(client, item.id) == "225"


async def test_post_waits_at_most_lock_timeout_on_uncommitted_balance_update(
    client: httpx.AsyncClient,
    app_engine: AsyncEngine,
    uow_factory: UowFactory,
    migrator_engine: AsyncEngine,
) -> None:  # R48 / ADR 0002: bounded wait, then 409 stock.busy
    item = await make_item(client)
    cus = await make_customer(client)
    await stock_in(client, item.id, "1", "carton")
    shp = await make_shipment(client, cus.id, [(item.id, "1", "roll")])
    headers = key()
    path = f"/api/v1/documents/{shp.id}/post"

    async with uow_factory(await _tenant_id(app_engine)) as holder:
        held = await holder.session.execute(
            text("UPDATE stock_balance SET on_hand = on_hand WHERE item_id = :i"),
            {"i": item.id},
        )
        assert held.rowcount == 2  # type: ignore[attr-defined]  # CursorResult
        started = time.monotonic()
        r = await client.post(path, json={"version": 1}, headers=headers)
        elapsed = time.monotonic() - started
        assert_problem(r, 409, "stock.busy")
        # It waited for the 2 s lock_timeout (not NOWAIT), and no longer than that.
        assert 1.5 <= elapsed < 5, elapsed
        await holder.session.rollback()

    assert (
        await fetch(migrator_engine, "SELECT 1 FROM stock_move WHERE document_id = :d", d=shp.id)
        == []
    )
    r = await client.post(path, json={"version": 1}, headers=headers)  # same key: a retry
    assert r.status_code == 200, r.text
    assert "Idempotency-Replayed" not in r.headers
    assert await on_hand(client, item.id) == "225"
