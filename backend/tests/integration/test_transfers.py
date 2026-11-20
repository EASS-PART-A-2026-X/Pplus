"""Backlog W4: transfer documents (internal -> internal) and slots on receipt/shipment lines.

Every stock change still goes through `POST /documents/{id}/post` (the ledger transaction).
"""

from __future__ import annotations

from decimal import Decimal
from typing import Any
from uuid import UUID

import httpx
from pydantic import TypeAdapter

from app.modules.documents.schemas import DocumentOut, DocumentOutT
from tests.conftest import key
from tests.factories import make_customer, make_item, make_supplier, on_hand, post_doc
from tests.helpers import assert_problem

CAPS = "/api/v1/tenant/capabilities"
_DOC: TypeAdapter[DocumentOutT] = TypeAdapter(DocumentOut)


async def _locations_on(client: httpx.AsyncClient) -> None:
    r = await client.patch(CAPS, json={"on": ["locations"]}, headers=key())
    assert r.status_code == 200, r.text


async def _location(client: httpx.AsyncClient, name: str, parent: UUID | None = None) -> UUID:
    body: dict[str, Any] = {"name": name}
    if parent is not None:
        body["parent_id"] = str(parent)
    r = await client.post("/api/v1/locations", json=body, headers=key())
    assert r.status_code == 201, r.text
    return UUID(r.json()["id"])


async def _system(client: httpx.AsyncClient, kind: str) -> UUID:
    rows = (await client.get("/api/v1/locations")).json()["items"]
    return UUID(next(r["id"] for r in rows if r["kind"] == kind and r["is_system"]))


async def _slots(client: httpx.AsyncClient) -> tuple[UUID, UUID, UUID]:
    """Locations on; a warehouse with two slots: (warehouse, slot A, slot B)."""
    await _locations_on(client)
    wh = await _location(client, "מחסן 2")
    return wh, await _location(client, "A", wh), await _location(client, "B", wh)


def _doc(r: httpx.Response, status: int = 201) -> DocumentOutT:
    assert r.status_code == status, r.text
    return _DOC.validate_python(r.json())


async def _receive_into(
    client: httpx.AsyncClient, item_id: UUID, qty: str, slot: UUID
) -> DocumentOutT:
    sup = await make_supplier(client)
    body = {
        "supplier_id": str(sup.id),
        "lines": [
            {"item_id": str(item_id), "qty": qty, "uom_code": "carton", "location_to_id": str(slot)}
        ],
    }
    doc = _doc(await client.post("/api/v1/receipts", json=body, headers=key()))
    return _doc(await post_doc(client, doc), 200)


def _transfer_body(item_id: UUID, qty: str, frm: UUID, to: UUID) -> dict[str, Any]:
    return {
        "notes": "העברה",
        "lines": [
            {
                "item_id": str(item_id),
                "qty": qty,
                "uom_code": "carton",
                "location_from_id": str(frm),
                "location_to_id": str(to),
            }
        ],
    }


async def _by_location(client: httpx.AsyncClient, item_id: UUID) -> dict[UUID, str]:
    r = await client.get(f"/api/v1/items/{item_id}/availability")
    assert r.status_code == 200, r.text
    return {UUID(row["location_id"]): row["on_hand"] for row in r.json()["locations"]}


async def test_transfer_moves_stock_between_slots(client: httpx.AsyncClient) -> None:
    _, slot_a, slot_b = await _slots(client)
    item = await make_item(client)
    receipt = await _receive_into(client, item.id, "3", slot_a)
    assert receipt.lines[0].location_to_id == slot_a
    assert receipt.lines[0].moves[0].location_to_id == slot_a
    assert await on_hand(client, item.id) == "750"

    draft = _doc(
        await client.post(
            "/api/v1/transfers", json=_transfer_body(item.id, "2", slot_a, slot_b), headers=key()
        )
    )
    assert draft.kind == "transfer"
    assert draft.status == "draft"
    assert (draft.lines[0].location_from_id, draft.lines[0].location_to_id) == (slot_a, slot_b)

    posted = _doc(await post_doc(client, draft), 200)
    assert posted.status == "posted"
    assert posted.display_number == "TRF-000001"
    [move] = posted.lines[0].moves
    assert (move.location_from_id, move.location_to_id, move.qty_base) == (
        slot_a,
        slot_b,
        Decimal(500),
    )
    assert await _by_location(client, item.id) == {slot_a: "250", slot_b: "500"}
    assert await on_hand(client, item.id) == "750"  # internal -> internal: item_stat unchanged

    r = await client.get("/api/v1/moves", params={"document_kind": "transfer"})
    assert r.status_code == 200, r.text
    assert [m["document_number"] for m in r.json()["items"]] == ["TRF-000001"]


async def test_transfer_beyond_slot_stock_is_negative(client: httpx.AsyncClient) -> None:
    _, slot_a, slot_b = await _slots(client)
    item = await make_item(client)
    await _receive_into(client, item.id, "1", slot_a)
    draft = _doc(
        await client.post(
            "/api/v1/transfers", json=_transfer_body(item.id, "2", slot_a, slot_b), headers=key()
        )
    )
    body = assert_problem(await post_doc(client, draft), 422, "stock.negative")
    assert body["location_id"] == str(slot_a)
    assert await _by_location(client, item.id) == {slot_a: "250"}


async def test_transfers_need_the_locations_capability(client: httpx.AsyncClient) -> None:
    item = await make_item(client)
    rows = (await client.get("/api/v1/locations")).json()["items"]
    default = UUID(next(r["id"] for r in rows if r["is_default"]))
    sup = await _system(client, "supplier")
    r = await client.post(
        "/api/v1/transfers", json=_transfer_body(item.id, "1", default, sup), headers=key()
    )
    body = assert_problem(r, 404, "capability.off")
    assert body["capability"] == "locations"


async def test_transfer_line_validation(client: httpx.AsyncClient) -> None:
    _, slot_a, slot_b = await _slots(client)
    item = await make_item(client)
    same = await client.post(
        "/api/v1/transfers", json=_transfer_body(item.id, "1", slot_a, slot_a), headers=key()
    )
    assert_problem(same, 422, "validation.failed")

    sup = await _system(client, "supplier")
    r = await client.post(
        "/api/v1/transfers", json=_transfer_body(item.id, "1", slot_a, sup), headers=key()
    )
    body = assert_problem(r, 422, "location.not_internal")
    assert body["detail"] == str(sup)

    r = await client.patch(f"/api/v1/locations/{slot_b}", json={"is_active": False}, headers=key())
    assert r.status_code == 200, r.text
    r = await client.post(
        "/api/v1/transfers", json=_transfer_body(item.id, "1", slot_a, slot_b), headers=key()
    )
    assert assert_problem(r, 422, "location.inactive")["detail"] == str(slot_b)

    missing = UUID("0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4fff")
    r = await client.post(
        "/api/v1/transfers", json=_transfer_body(item.id, "1", slot_a, missing), headers=key()
    )
    assert assert_problem(r, 404, "not_found")["detail"] == "location"


async def test_slot_retired_after_draft_blocks_the_post(client: httpx.AsyncClient) -> None:
    _, slot_a, slot_b = await _slots(client)
    item = await make_item(client)
    await _receive_into(client, item.id, "1", slot_a)
    draft = _doc(
        await client.post(
            "/api/v1/transfers", json=_transfer_body(item.id, "1", slot_a, slot_b), headers=key()
        )
    )
    r = await client.patch(f"/api/v1/locations/{slot_b}", json={"is_active": False}, headers=key())
    assert r.status_code == 200, r.text
    assert assert_problem(await post_doc(client, draft), 422, "location.inactive")["detail"] == str(
        slot_b
    )


async def test_shipment_picks_from_its_slot(client: httpx.AsyncClient) -> None:
    _, slot_a, _ = await _slots(client)
    item = await make_item(client)
    await _receive_into(client, item.id, "2", slot_a)
    cus = await make_customer(client)
    body = {
        "customer_id": str(cus.id),
        "lines": [
            {
                "item_id": str(item.id),
                "qty": "1",
                "uom_code": "carton",
                "location_from_id": str(slot_a),
            }
        ],
    }
    doc = _doc(await client.post("/api/v1/shipments", json=body, headers=key()))
    posted = _doc(await post_doc(client, doc), 200)
    assert posted.lines[0].moves[0].location_from_id == slot_a
    assert await _by_location(client, item.id) == {slot_a: "250"}


async def test_receipt_and_shipment_take_only_their_side(client: httpx.AsyncClient) -> None:
    _, slot_a, _ = await _slots(client)
    item = await make_item(client)
    sup = await make_supplier(client)
    line = {"item_id": str(item.id), "qty": "1", "uom_code": "carton"}
    r = await client.post(
        "/api/v1/receipts",
        json={"supplier_id": str(sup.id), "lines": [{**line, "location_from_id": str(slot_a)}]},
        headers=key(),
    )
    body = assert_problem(r, 422, "validation.failed")
    assert body["errors"][0]["loc"] == ["body", "lines", 0, "location_from_id"]
    assert body["errors"][0]["code"] == "extra_forbidden"

    cus = await make_customer(client)
    r = await client.post(
        "/api/v1/shipments",
        json={"customer_id": str(cus.id), "lines": [{**line, "location_to_id": str(slot_a)}]},
        headers=key(),
    )
    body = assert_problem(r, 422, "validation.failed")
    assert body["errors"][0]["loc"] == ["body", "lines", 0, "location_to_id"]


async def test_reverse_transfer_restores_both_slots(client: httpx.AsyncClient) -> None:
    _, slot_a, slot_b = await _slots(client)
    item = await make_item(client)
    await _receive_into(client, item.id, "2", slot_a)
    draft = _doc(
        await client.post(
            "/api/v1/transfers", json=_transfer_body(item.id, "2", slot_a, slot_b), headers=key()
        )
    )
    posted = _doc(await post_doc(client, draft), 200)
    assert await _by_location(client, item.id) == {slot_a: "0", slot_b: "500"}
    rev = _doc(await client.post(f"/api/v1/documents/{posted.id}/reverse", headers=key()), 200)
    assert rev.kind == "transfer"
    assert rev.display_number == "TRF-000002"
    assert (rev.lines[0].location_from_id, rev.lines[0].location_to_id) == (slot_b, slot_a)
    assert await _by_location(client, item.id) == {slot_a: "500", slot_b: "0"}


async def test_patch_transfer_draft_lines(client: httpx.AsyncClient) -> None:
    wh, slot_a, slot_b = await _slots(client)
    slot_c = await _location(client, "C", wh)
    item = await make_item(client)
    draft = _doc(
        await client.post(
            "/api/v1/transfers", json=_transfer_body(item.id, "1", slot_a, slot_b), headers=key()
        )
    )
    line = {"item_id": str(item.id), "qty": "2", "uom_code": "carton"}
    url = f"/api/v1/documents/{draft.id}"

    r = await client.patch(url, json={"version": 1, "lines": [line]}, headers=key())
    body = assert_problem(r, 422, "validation.failed")
    assert {tuple(e["loc"]) for e in body["errors"]} == {
        ("body", "lines", 0, "location_from_id"),
        ("body", "lines", 0, "location_to_id"),
    }
    assert {e["code"] for e in body["errors"]} == {"missing"}

    same = {**line, "location_from_id": str(slot_a), "location_to_id": str(slot_a)}
    r = await client.patch(url, json={"version": 1, "lines": [same]}, headers=key())
    assert assert_problem(r, 422, "validation.failed")["errors"][0]["code"] == "not_equal"

    r = await client.patch(
        url, json={"version": 1, "notes": "x", "reason_code": "damage"}, headers=key()
    )
    assert assert_problem(r, 422, "validation.failed")["errors"][0]["loc"] == [
        "body",
        "reason_code",
    ]

    moved = {**line, "location_from_id": str(slot_c), "location_to_id": str(slot_b)}
    patched = _doc(
        await client.patch(url, json={"version": 1, "lines": [moved]}, headers=key()), 200
    )
    assert patched.version == 2
    assert (patched.lines[0].location_from_id, patched.lines[0].qty) == (slot_c, Decimal(2))


async def test_adjustment_patch_lines_take_no_locations(client: httpx.AsyncClient) -> None:
    _, slot_a, _ = await _slots(client)
    item = await make_item(client)
    body = {
        "reason_code": "damage",
        "lines": [{"item_id": str(item.id), "qty": "1", "uom_code": "carton"}],
    }
    doc = _doc(await client.post("/api/v1/adjustments", json=body, headers=key()))
    line = {
        "item_id": str(item.id),
        "qty": "-1",
        "uom_code": "carton",
        "location_to_id": str(slot_a),
    }
    r = await client.patch(
        f"/api/v1/documents/{doc.id}", json={"version": 1, "lines": [line]}, headers=key()
    )
    err = assert_problem(r, 422, "validation.failed")["errors"][0]
    assert (err["loc"], err["code"]) == (["body", "lines", 0, "location_to_id"], "extra_forbidden")
