"""Document drafts: create / get / list / patch / delete (spec 5.4, 6.5, 8.3 tests 6, 7, 9)."""

from __future__ import annotations

import asyncio
from collections.abc import Callable
from datetime import datetime
from decimal import Decimal
from typing import Any
from uuid import UUID

import httpx
import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from app.modules.catalog.service import ItemService
from app.modules.documents.repo import DocumentRepo
from app.modules.documents.schemas import AdjustmentOut
from app.platform.db import UnitOfWork
from app.platform.ids import uuid7
from tests.conftest import key
from tests.factories import (
    lines_json,
    make_adjustment,
    make_customer,
    make_item,
    make_receipt,
    make_supplier,
    make_uom,
)
from tests.helpers import admin_id, assert_problem, audit_actions, audit_diff, fetch
from tests.integration.sql_helpers import insert_location, insert_stock_move

UowFactory = Callable[[UUID | None], UnitOfWork]


async def _tenant_id(app_engine: AsyncEngine) -> UUID:
    async with app_engine.connect() as conn:
        found = (await conn.execute(text("SELECT tenant_id_by_slug('pplus')"))).scalar_one()
    assert isinstance(found, UUID)
    return found


# --------------------------------------------------------------------------------------
# Create / get / list
# --------------------------------------------------------------------------------------


async def test_create_get_list_receipt_draft(client: httpx.AsyncClient) -> None:
    item = await make_item(client)
    sup = await make_supplier(client)
    r = await client.post(
        "/api/v1/receipts",
        json={
            "supplier_id": str(sup.id),
            "external_ref": "DN-1",
            "lines": lines_json((item.id, "2", "carton")),
        },
        headers=key(),
    )
    assert r.status_code == 201, r.text
    d = r.json()
    assert r.headers["Location"] == f"/api/v1/documents/{d['id']}"
    assert (d["kind"], d["status"], d["number"], d["display_number"], d["version"]) == (
        "receipt",
        "draft",
        None,
        None,
        1,
    )
    assert [
        (ln["line_no"], ln["qty"], ln["qty_base"], ln["uom_factor_snapshot"], ln["moves"])
        for ln in d["lines"]
    ] == [(1, "2", None, None, [])]
    got = await client.get(f"/api/v1/documents/{d['id']}")
    assert got.status_code == 200 and got.json() == d
    assert got.json()["supplier_id"] == str(sup.id)
    lst = (
        await client.get(
            "/api/v1/documents",
            params={"kind": "receipt", "status": "draft", "item_id": str(item.id)},
        )
    ).json()
    assert [(x["id"], x["line_count"], x["partner_id"]) for x in lst["items"]] == [
        (d["id"], 1, str(sup.id))
    ]


async def test_create_records_audit_and_expected_qty_base(
    client: httpx.AsyncClient, migrator_engine: AsyncEngine
) -> None:
    item = await make_item(client)
    sup = await make_supplier(client)
    line = {"item_id": str(item.id), "qty": "2", "uom_code": "carton", "expected_qty": "3"}
    line |= {"weight_kg": "1.5", "note": "שורה"}
    r = await client.post(
        "/api/v1/receipts",
        json={"supplier_id": str(sup.id), "notes": "הערה", "lines": [line]},
        headers=key(),
    )
    assert r.status_code == 201, r.text
    d = r.json()
    ln = d["lines"][0]
    assert (ln["expected_qty_base"], ln["weight_kg"], ln["note"]) == ("750", "1.5", "שורה")
    assert d["occurred_at"] and d["source"] == "manual" and d["notes"] == "הערה"
    assert await audit_actions(migrator_engine, "document", UUID(d["id"])) == ["create"]


async def test_create_shipment_and_adjustment(client: httpx.AsyncClient) -> None:
    item = await make_item(client)
    cus = await make_customer(client)
    r = await client.post(
        "/api/v1/shipments",
        json={"customer_id": str(cus.id), "lines": lines_json((item.id, "1", "roll"))},
        headers=key(),
    )
    assert r.status_code == 201, r.text
    assert (r.json()["kind"], r.json()["customer_id"]) == ("shipment", str(cus.id))
    adj = await make_adjustment(client, "other", [(item.id, "-3", "unit")], notes="ספירה")
    assert isinstance(adj, AdjustmentOut)
    assert (adj.kind, adj.reason_code, adj.lines[0].qty) == ("adjustment", "other", Decimal(-3))
    lst = (await client.get("/api/v1/documents", params={"kind": "adjustment"})).json()
    assert [(x["id"], x["partner_id"]) for x in lst["items"]] == [(str(adj.id), None)]


async def test_empty_lines_allowed_on_draft(client: httpx.AsyncClient) -> None:
    sup = await make_supplier(client)
    doc = await make_receipt(client, sup.id, [])
    assert doc.lines == []


async def test_idempotent_receipt_create_exactly_one_document(
    client: httpx.AsyncClient,
) -> None:  # spec test 6
    item = await make_item(client)
    sup = await make_supplier(client)
    k = key()
    body = {"supplier_id": str(sup.id), "lines": lines_json((item.id, "1", "carton"))}
    r1 = await client.post("/api/v1/receipts", json=body, headers=k)
    r2 = await client.post("/api/v1/receipts", json=body, headers=k)
    assert (r1.status_code, r2.status_code) == (201, 201)
    assert r2.json() == r1.json()
    assert r2.headers["Idempotency-Replayed"] == "true"
    assert len((await client.get("/api/v1/documents")).json()["items"]) == 1
    assert_problem(
        await client.post("/api/v1/receipts", json={**body, "notes": "x"}, headers=k),
        422,
        "idempotency.mismatch",
    )
    assert_problem(await client.post("/api/v1/receipts", json=body), 428, "idempotency.required")


async def test_get_unknown_document_is_404(client: httpx.AsyncClient) -> None:
    r = await client.get(f"/api/v1/documents/{uuid7()}")
    assert assert_problem(r, 404, "not_found")["detail"] == "document"


async def test_list_filters_and_cursor(client: httpx.AsyncClient) -> None:
    item = await make_item(client)
    other = await make_item(client)
    sup = await make_supplier(client)
    sup2 = await make_supplier(client, name="אחר")
    a = await make_receipt(client, sup.id, [(item.id, "1", "carton")])
    b = await make_receipt(client, sup2.id, [(other.id, "1", "carton")])
    c = await make_receipt(
        client, sup.id, [(other.id, "1", "unit")], occurred_at="2020-01-01T00:00:00Z"
    )

    async def ids(**params: Any) -> list[str]:
        r = await client.get("/api/v1/documents", params=params)
        assert r.status_code == 200, r.text
        return [x["id"] for x in r.json()["items"]]

    assert await ids() == [str(c.id), str(b.id), str(a.id)]  # newest first (D20)
    assert await ids(partner_id=str(sup.id)) == [str(c.id), str(a.id)]
    assert await ids(item_id=str(other.id)) == [str(c.id), str(b.id)]
    assert await ids(occurred_to="2021-01-01T00:00:00Z") == [str(c.id)]
    assert await ids(occurred_from="2021-01-01T00:00:00Z") == [str(b.id), str(a.id)]
    assert await ids(kind="shipment") == []

    first = (await client.get("/api/v1/documents", params={"limit": 2})).json()
    assert [x["id"] for x in first["items"]] == [str(c.id), str(b.id)]
    second = (
        await client.get("/api/v1/documents", params={"limit": 2, "cursor": first["next_cursor"]})
    ).json()
    assert [x["id"] for x in second["items"]] == [str(a.id)]
    assert second["next_cursor"] is None


async def test_list_rejects_unknown_kind(client: httpx.AsyncClient) -> None:
    r = await client.get("/api/v1/documents", params={"kind": "quote"})
    assert_problem(r, 422, "validation.failed")


# --------------------------------------------------------------------------------------
# Validation on create
# --------------------------------------------------------------------------------------


async def test_receipt_with_customer_as_supplier_is_partner_mismatch(
    client: httpx.AsyncClient,
) -> None:
    item = await make_item(client)
    cus = await make_customer(client)
    r = await client.post(
        "/api/v1/receipts",
        json={"supplier_id": str(cus.id), "lines": lines_json((item.id, "1", "carton"))},
        headers=key(),
    )
    assert_problem(r, 422, "document.partner_mismatch")


async def test_shipment_with_unknown_customer_is_partner_mismatch(
    client: httpx.AsyncClient,
) -> None:
    sup = await make_supplier(client)
    for partner in (sup.id, uuid7()):
        r = await client.post(
            "/api/v1/shipments", json={"customer_id": str(partner), "lines": []}, headers=key()
        )
        assert_problem(r, 422, "document.partner_mismatch")


async def test_line_uom_not_defined_for_item_is_422(client: httpx.AsyncClient) -> None:
    item = await make_item(client)  # HIER_CARTON has no pallet
    await make_uom(client, code="pallet", name_he="משטח")
    sup = await make_supplier(client)
    for code in ("pallet", "nosuch"):
        r = await client.post(
            "/api/v1/receipts",
            json={"supplier_id": str(sup.id), "lines": lines_json((item.id, "1", code))},
            headers=key(),
        )
        assert assert_problem(r, 422, "uom.not_defined_for_item")["detail"] == code


async def test_line_in_weight_uom_is_422(client: httpx.AsyncClient) -> None:
    await make_uom(client, code="kg", name_he='ק"ג', precision=3, is_weight=True)
    item = await make_item(client)
    sup = await make_supplier(client)
    r = await client.post(
        "/api/v1/receipts",
        json={"supplier_id": str(sup.id), "lines": lines_json((item.id, "1", "kg"))},
        headers=key(),
    )
    assert_problem(r, 422, "uom.weight_not_countable")


async def test_line_unknown_item_is_404(client: httpx.AsyncClient) -> None:
    sup = await make_supplier(client)
    r = await client.post(
        "/api/v1/receipts",
        json={"supplier_id": str(sup.id), "lines": lines_json((uuid7(), "1", "unit"))},
        headers=key(),
    )
    assert assert_problem(r, 404, "not_found")["detail"] == "item"


async def test_line_inactive_item_is_422(client: httpx.AsyncClient) -> None:
    item = await make_item(client, is_active=False)
    sup = await make_supplier(client)
    r = await client.post(
        "/api/v1/receipts",
        json={"supplier_id": str(sup.id), "lines": lines_json((item.id, "1", "unit"))},
        headers=key(),
    )
    assert assert_problem(r, 422, "document.item_inactive")["item_id"] == str(item.id)


async def test_line_qty_beyond_uom_precision_is_422(client: httpx.AsyncClient) -> None:
    item = await make_item(client)  # carton precision 0
    sup = await make_supplier(client)
    r = await client.post(
        "/api/v1/receipts",
        json={"supplier_id": str(sup.id), "lines": lines_json((item.id, "1.5", "carton"))},
        headers=key(),
    )
    body = assert_problem(r, 422, "validation.failed")
    assert body["errors"][0]["code"] == "precision"
    assert body["errors"][0]["loc"] == ["body", "lines", 0, "qty"]


async def test_receipt_non_positive_qty_is_422(client: httpx.AsyncClient) -> None:
    item = await make_item(client)
    sup = await make_supplier(client)
    r = await client.post(
        "/api/v1/receipts",
        json={"supplier_id": str(sup.id), "lines": lines_json((item.id, "0", "carton"))},
        headers=key(),
    )
    assert assert_problem(r, 422, "validation.failed")["errors"][0]["loc"] == [
        "body",
        "lines",
        0,
        "qty",
    ]


@pytest.mark.parametrize("reason", ["teleport", "inactive_one"])
async def test_adjustment_unknown_or_inactive_reason_is_422(
    client: httpx.AsyncClient, reason: str
) -> None:
    await client.post(
        "/api/v1/adjustment-reasons", json={"code": "inactive_one", "name_he": "ל"}, headers=key()
    )
    await client.patch(
        "/api/v1/adjustment-reasons/inactive_one", json={"is_active": False}, headers=key()
    )
    item = await make_item(client)
    r = await client.post(
        "/api/v1/adjustments",
        json={"reason_code": reason, "lines": lines_json((item.id, "1", "unit"))},
        headers=key(),
    )
    assert_problem(r, 422, "adjustment.reason_unknown")


async def test_adjustment_reason_requiring_note_needs_notes(client: httpx.AsyncClient) -> None:
    item = await make_item(client)
    for notes in (None, "   "):
        body: dict[str, Any] = {"reason_code": "other", "lines": lines_json((item.id, "1", "unit"))}
        if notes is not None:
            body["notes"] = notes
        r = await client.post("/api/v1/adjustments", json=body, headers=key())
        assert_problem(r, 422, "adjustment.reason_note_required")


async def test_adjustment_zero_qty_is_422(client: httpx.AsyncClient) -> None:
    item = await make_item(client)
    r = await client.post(
        "/api/v1/adjustments",
        json={"reason_code": "damage", "lines": lines_json((item.id, "0", "unit"))},
        headers=key(),
    )
    assert_problem(r, 422, "validation.failed")


# --------------------------------------------------------------------------------------
# Duplicate delivery note (spec test 9, create part)
# --------------------------------------------------------------------------------------


async def test_duplicate_external_ref_at_create_is_409(client: httpx.AsyncClient) -> None:
    item = await make_item(client)
    sup = await make_supplier(client)
    sup2 = await make_supplier(client, name="אחר")
    first = await make_receipt(client, sup.id, [(item.id, "1", "carton")], external_ref="DN-7")
    r = await client.post(
        "/api/v1/receipts",
        json={"supplier_id": str(sup.id), "external_ref": "dn-7", "lines": []},
        headers=key(),
    )
    body = assert_problem(r, 409, "receipt.duplicate_external_ref")
    assert body["existing_document_id"] == str(first.id)
    # Another supplier may reuse the same delivery-note number.
    await make_receipt(client, sup2.id, [], external_ref="DN-7")


async def test_duplicate_external_ref_race_yields_one_document(
    client_factory: Callable[..., httpx.AsyncClient],
) -> None:
    c1, c2 = client_factory(), client_factory()
    sup = await make_supplier(c1)
    body = {"supplier_id": str(sup.id), "external_ref": "RACE-1", "lines": []}
    results = await asyncio.gather(
        *(c.post("/api/v1/receipts", json=body, headers=key()) for c in (c1, c2, c1, c2))
    )
    statuses = sorted(r.status_code for r in results)
    assert statuses == [201, 409, 409, 409], [r.text for r in results]
    created = next(r for r in results if r.status_code == 201).json()["id"]
    for r in results:
        if r.status_code == 409:
            assert (
                assert_problem(r, 409, "receipt.duplicate_external_ref")["existing_document_id"]
                == created
            )


async def test_unique_index_is_the_final_duplicate_guard(
    client: httpx.AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """When the pre-insert check misses a racing receipt, the partial unique index rejects
    the insert and the service still answers 409 with the existing document's id."""
    sup = await make_supplier(client)
    first = await make_receipt(client, sup.id, [], external_ref="IDX-1")
    real = DocumentRepo.receipt_with_ref
    calls: list[int] = []

    async def miss_first(*args: Any, **kwargs: Any) -> UUID | None:
        calls.append(1)
        return None if len(calls) == 1 else await real(*args, **kwargs)

    monkeypatch.setattr(DocumentRepo, "receipt_with_ref", miss_first)
    r = await client.post(
        "/api/v1/receipts",
        json={"supplier_id": str(sup.id), "external_ref": "idx-1", "lines": []},
        headers=key(),
    )
    body = assert_problem(r, 409, "receipt.duplicate_external_ref")
    assert body["existing_document_id"] == str(first.id) and len(calls) == 2
    monkeypatch.undo()
    assert len((await client.get("/api/v1/documents")).json()["items"]) == 1


async def test_unique_index_is_the_final_duplicate_guard_on_patch(
    client: httpx.AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """PATCH variant: the pre-check misses, the index rejects the update, and the 409 is
    built from plain values (the savepoint rollback expired the ORM row)."""
    sup = await make_supplier(client)
    first = await make_receipt(client, sup.id, [], external_ref="IDX-2")
    second = await make_receipt(client, sup.id, [], external_ref="OTHER")
    real = DocumentRepo.receipt_with_ref
    calls: list[int] = []

    async def miss_first(*args: Any, **kwargs: Any) -> UUID | None:
        calls.append(1)
        return None if len(calls) == 1 else await real(*args, **kwargs)

    monkeypatch.setattr(DocumentRepo, "receipt_with_ref", miss_first)
    r = await client.patch(
        f"/api/v1/documents/{second.id}",
        json={"version": 1, "external_ref": "idx-2"},
        headers=key(),
    )
    body = assert_problem(r, 409, "receipt.duplicate_external_ref")
    assert body["existing_document_id"] == str(first.id) and len(calls) == 2
    monkeypatch.undo()
    d = (await client.get(f"/api/v1/documents/{second.id}")).json()
    assert (d["external_ref"], d["version"]) == ("OTHER", 1)


async def test_line_item_deleted_concurrently_is_404_not_500(
    client: httpx.AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The catalog check passes but the item row is gone at insert: the FK violation on
    `fk_document_line_item` maps to `404 not_found` (D16), not a 500."""
    sup = await make_supplier(client)
    ghost = uuid7()

    async def flags(_uow: Any, ids: Any) -> dict[UUID, bool]:
        return dict.fromkeys(ids, True)

    async def factors(_uow: Any, ids: Any) -> dict[tuple[UUID, str], Decimal]:
        return {(i, "unit"): Decimal(1) for i in ids}

    monkeypatch.setattr(ItemService, "active_flags", flags)
    monkeypatch.setattr(ItemService, "factors_for", factors)
    await make_uom(client, code="unit", name_he="יחידה")
    r = await client.post(
        "/api/v1/receipts",
        json={"supplier_id": str(sup.id), "lines": lines_json((ghost, "1", "unit"))},
        headers=key(),
    )
    assert assert_problem(r, 404, "not_found")["detail"] == "item"


async def test_patch_to_duplicate_external_ref_is_409(client: httpx.AsyncClient) -> None:
    sup = await make_supplier(client)
    first = await make_receipt(client, sup.id, [], external_ref="DN-1")
    second = await make_receipt(client, sup.id, [], external_ref="DN-2")
    r = await client.patch(
        f"/api/v1/documents/{second.id}", json={"version": 1, "external_ref": "Dn-1"}, headers=key()
    )
    assert assert_problem(r, 409, "receipt.duplicate_external_ref")["existing_document_id"] == str(
        first.id
    )
    # Re-saving its own reference is not a duplicate.
    r = await client.patch(
        f"/api/v1/documents/{first.id}", json={"version": 1, "external_ref": "dn-1"}, headers=key()
    )
    assert r.status_code == 200, r.text


# --------------------------------------------------------------------------------------
# Patch
# --------------------------------------------------------------------------------------


async def test_patch_replaces_lines_atomically_and_bumps_version(
    client: httpx.AsyncClient, migrator_engine: AsyncEngine
) -> None:
    item = await make_item(client)
    sup = await make_supplier(client)
    doc = await make_receipt(client, sup.id, [(item.id, "1", "carton"), (item.id, "3", "roll")])
    r = await client.patch(
        f"/api/v1/documents/{doc.id}",
        json={"version": 1, "notes": "עודכן", "lines": lines_json((item.id, "5", "unit"))},
        headers=key(),
    )
    assert r.status_code == 200, r.text
    d = r.json()
    assert d["version"] == 2 and d["notes"] == "עודכן"
    assert [(ln["line_no"], ln["qty"], ln["uom_code"]) for ln in d["lines"]] == [(1, "5", "unit")]
    assert (await client.get(f"/api/v1/documents/{doc.id}")).json() == d
    changes = await audit_diff(migrator_engine, "document", doc.id, "update")
    assert changes == {"notes": {"from": None, "to": "עודכן"}, "lines": {"from": 2, "to": 1}}


async def test_patch_invalid_lines_keeps_old_lines(client: httpx.AsyncClient) -> None:
    item = await make_item(client)
    sup = await make_supplier(client)
    doc = await make_receipt(client, sup.id, [(item.id, "1", "carton")])
    r = await client.patch(
        f"/api/v1/documents/{doc.id}",
        json={"version": 1, "lines": lines_json((item.id, "1", "unit"), (uuid7(), "1", "unit"))},
        headers=key(),
    )
    assert_problem(r, 404, "not_found")
    d = (await client.get(f"/api/v1/documents/{doc.id}")).json()
    assert d["version"] == 1 and [ln["uom_code"] for ln in d["lines"]] == ["carton"]


async def test_patch_receipt_negative_qty_is_422(client: httpx.AsyncClient) -> None:
    item = await make_item(client)
    sup = await make_supplier(client)
    doc = await make_receipt(client, sup.id, [(item.id, "1", "carton")])
    r = await client.patch(
        f"/api/v1/documents/{doc.id}",
        json={"version": 1, "lines": lines_json((item.id, "-1", "carton"))},
        headers=key(),
    )
    err = assert_problem(r, 422, "validation.failed")["errors"][0]
    assert (err["loc"], err["code"]) == (["body", "lines", 0, "qty"], "greater_than")


async def test_patch_adjustment_lines_and_reason(client: httpx.AsyncClient) -> None:
    item = await make_item(client)
    doc = await make_adjustment(client, "damage", [(item.id, "-1", "unit")])
    r = await client.patch(
        f"/api/v1/documents/{doc.id}",
        json={"version": 1, "lines": lines_json((item.id, "0", "unit"))},
        headers=key(),
    )
    err = assert_problem(r, 422, "validation.failed")["errors"][0]
    assert (err["loc"], err["code"]) == (["body", "lines", 0, "qty"], "not_equal")
    r = await client.patch(
        f"/api/v1/documents/{doc.id}", json={"version": 1, "reason_code": "other"}, headers=key()
    )
    assert_problem(r, 422, "adjustment.reason_note_required")
    r = await client.patch(
        f"/api/v1/documents/{doc.id}", json={"version": 1, "reason_code": "nope"}, headers=key()
    )
    assert_problem(r, 422, "adjustment.reason_unknown")
    r = await client.patch(
        f"/api/v1/documents/{doc.id}",
        json={
            "version": 1,
            "reason_code": "other",
            "notes": "פירוט",
            "lines": lines_json((item.id, "2", "roll")),
        },
        headers=key(),
    )
    assert r.status_code == 200, r.text
    assert (r.json()["reason_code"], r.json()["lines"][0]["qty"]) == ("other", "2")


async def test_patch_field_not_valid_for_kind_is_422(client: httpx.AsyncClient) -> None:
    item = await make_item(client)
    sup = await make_supplier(client)
    rec = await make_receipt(client, sup.id, [])
    adj = await make_adjustment(client, "damage", [(item.id, "1", "unit")])
    for doc_id, body, field in (
        (rec.id, {"reason_code": "damage"}, "reason_code"),
        (adj.id, {"external_ref": "X"}, "external_ref"),
        (adj.id, {"partner_id": str(sup.id)}, "partner_id"),
    ):
        r = await client.patch(
            f"/api/v1/documents/{doc_id}", json={"version": 1, **body}, headers=key()
        )
        assert assert_problem(r, 422, "validation.failed")["errors"][0]["loc"] == ["body", field]


async def test_patch_partner(client: httpx.AsyncClient) -> None:
    sup = await make_supplier(client)
    sup2 = await make_supplier(client, name="אחר")
    cus = await make_customer(client)
    doc = await make_receipt(client, sup.id, [])
    r = await client.patch(
        f"/api/v1/documents/{doc.id}", json={"version": 1, "partner_id": str(cus.id)}, headers=key()
    )
    assert_problem(r, 422, "document.partner_mismatch")
    r = await client.patch(
        f"/api/v1/documents/{doc.id}",
        json={"version": 1, "partner_id": str(sup2.id)},
        headers=key(),
    )
    assert r.status_code == 200 and r.json()["supplier_id"] == str(sup2.id)


async def test_noop_patch_keeps_version(client: httpx.AsyncClient) -> None:
    sup = await make_supplier(client)
    doc = await make_receipt(client, sup.id, [], notes="same")
    r = await client.patch(
        f"/api/v1/documents/{doc.id}", json={"version": 1, "notes": "same"}, headers=key()
    )
    assert r.status_code == 200 and r.json()["version"] == 1


async def test_two_clients_patch_same_draft_second_gets_version_conflict(
    client: httpx.AsyncClient,
    second_user_client: httpx.AsyncClient,
    migrator_engine: AsyncEngine,
) -> None:  # spec test 7
    item = await make_item(client)
    sup = await make_supplier(client)
    doc = await make_receipt(client, sup.id, [(item.id, "1", "carton")])
    r = await client.patch(
        f"/api/v1/documents/{doc.id}", json={"version": 1, "notes": "a"}, headers=key()
    )
    assert r.status_code == 200, r.text
    r = await second_user_client.patch(
        f"/api/v1/documents/{doc.id}", json={"version": 1, "notes": "b"}, headers=key()
    )
    body = assert_problem(r, 409, "version.conflict")
    assert body["current_version"] == 2
    assert body["changed_by"] == str(await admin_id(migrator_engine))
    rows = await fetch(
        migrator_engine,
        "SELECT at FROM audit_log WHERE entity = 'document' AND entity_id = :i"
        " ORDER BY at DESC, id DESC LIMIT 1",
        i=doc.id,
    )
    assert datetime.fromisoformat(body["changed_at"]) == rows[0]["at"]  # D13: audit time


async def test_concurrent_patches_one_wins(
    client_factory: Callable[..., httpx.AsyncClient],
) -> None:
    c1, c2 = client_factory(), client_factory()
    sup = await make_supplier(c1)
    doc = await make_receipt(c1, sup.id, [])
    results = await asyncio.gather(
        *(
            c.patch(f"/api/v1/documents/{doc.id}", json={"version": 1, "notes": n}, headers=key())
            for c, n in ((c1, "a"), (c2, "b"), (c1, "c"), (c2, "d"))
        )
    )
    assert sorted(r.status_code for r in results) == [200, 409, 409, 409]
    assert (await c1.get(f"/api/v1/documents/{doc.id}")).json()["version"] == 2


async def test_patch_unknown_document_is_404(client: httpx.AsyncClient) -> None:
    r = await client.patch(f"/api/v1/documents/{uuid7()}", json={"version": 1}, headers=key())
    assert_problem(r, 404, "not_found")


async def test_patch_requires_version(client: httpx.AsyncClient) -> None:
    sup = await make_supplier(client)
    doc = await make_receipt(client, sup.id, [])
    r = await client.patch(f"/api/v1/documents/{doc.id}", json={"notes": "x"}, headers=key())
    assert assert_problem(r, 422, "validation.failed")["errors"][0]["loc"] == ["body", "version"]


# --------------------------------------------------------------------------------------
# Non-draft documents and delete
# --------------------------------------------------------------------------------------


async def _post_by_sql(
    app_engine: AsyncEngine, uow_factory: UowFactory, doc_id: UUID, *, status: str = "posted"
) -> None:
    """Mark a draft posted (with one stock move per line) without the ledger (Task 4.5)."""
    async with uow_factory(await _tenant_id(app_engine)) as uow:
        s = uow.session
        await s.execute(
            text(
                "UPDATE document SET status = CAST(:st AS document_status), number = 1"
                " WHERE id = :id"
            ),
            {"st": status, "id": doc_id},
        )
        if status != "posted":
            return
        user = (await s.execute(text('SELECT id FROM "user" ORDER BY created_at LIMIT 1'))).one()
        src = await insert_location(uow, kind="supplier")
        dst = await insert_location(uow)
        lines = (
            await s.execute(
                text("SELECT id, item_id FROM document_line WHERE document_id = :d"), {"d": doc_id}
            )
        ).all()
        for line_id, item_id in lines:
            await s.execute(
                text(
                    "UPDATE document_line SET qty_base = 250, uom_factor_snapshot = 250"
                    " WHERE id = :l"
                ),
                {"l": line_id},
            )
            await insert_stock_move(
                uow,
                item_id=item_id,
                location_from_id=src,
                location_to_id=dst,
                document_id=doc_id,
                line_id=line_id,
                user_id=user[0],
                qty_base=250,  # type: ignore[arg-type]
                idempotency_key=f"{doc_id}:{line_id}",
            )


async def test_get_posted_document_includes_moves(
    client: httpx.AsyncClient, app_engine: AsyncEngine, uow_factory: UowFactory
) -> None:
    item = await make_item(client)
    sup = await make_supplier(client)
    doc = await make_receipt(client, sup.id, [(item.id, "1", "carton")])
    await _post_by_sql(app_engine, uow_factory, doc.id)
    d = (await client.get(f"/api/v1/documents/{doc.id}")).json()
    assert (d["status"], d["number"], d["display_number"]) == ("posted", 1, "RCT-000001")
    ln = d["lines"][0]
    assert (ln["qty_base"], ln["uom_factor_snapshot"]) == ("250", "250")
    [move] = ln["moves"]
    assert (move["line_id"], move["qty_base"], move["document_kind"]) == (
        ln["id"],
        "250",
        "receipt",
    )
    assert (move["document_number"], move["item_id"]) == ("RCT-000001", str(item.id))


@pytest.mark.parametrize("status", ["posted", "cancelled", "approved"])
async def test_patch_and_delete_non_draft(
    client: httpx.AsyncClient, app_engine: AsyncEngine, uow_factory: UowFactory, status: str
) -> None:
    sup = await make_supplier(client)
    doc = await make_receipt(client, sup.id, [])
    await _post_by_sql(app_engine, uow_factory, doc.id, status=status)
    r = await client.patch(
        f"/api/v1/documents/{doc.id}", json={"version": 1, "notes": "x"}, headers=key()
    )
    assert_problem(r, 409, "document.not_draft")
    assert_problem(await client.delete(f"/api/v1/documents/{doc.id}"), 409, "document.immutable")


async def test_delete_draft(client: httpx.AsyncClient, migrator_engine: AsyncEngine) -> None:
    item = await make_item(client)
    sup = await make_supplier(client)
    doc = await make_receipt(client, sup.id, [(item.id, "1", "carton")])
    assert (await client.delete(f"/api/v1/documents/{doc.id}")).status_code == 204
    assert_problem(await client.get(f"/api/v1/documents/{doc.id}"), 404, "not_found")
    assert await audit_actions(migrator_engine, "document", doc.id) == ["create", "delete"]
    assert_problem(await client.delete(f"/api/v1/documents/{doc.id}"), 404, "not_found")


async def test_documents_are_tenant_isolated(
    client: httpx.AsyncClient, second_tenant_client: httpx.AsyncClient
) -> None:
    sup = await make_supplier(client)
    doc = await make_receipt(client, sup.id, [])
    assert_problem(await second_tenant_client.get(f"/api/v1/documents/{doc.id}"), 404, "not_found")
    assert (await second_tenant_client.get("/api/v1/documents")).json()["items"] == []
    r = await second_tenant_client.post(
        "/api/v1/receipts", json={"supplier_id": str(sup.id), "lines": []}, headers=key()
    )
    assert_problem(r, 422, "document.partner_mismatch")


async def test_patch_adjustment_notes_respect_reason(client: httpx.AsyncClient) -> None:
    item = await make_item(client)
    doc = await make_adjustment(client, "other", [(item.id, "1", "unit")], notes="סיבה")
    r = await client.patch(
        f"/api/v1/documents/{doc.id}", json={"version": 1, "notes": None}, headers=key()
    )
    assert_problem(r, 422, "adjustment.reason_note_required")
    r = await client.patch(
        f"/api/v1/documents/{doc.id}", json={"version": 1, "notes": "אחרת"}, headers=key()
    )
    assert r.status_code == 200 and r.json()["notes"] == "אחרת"
