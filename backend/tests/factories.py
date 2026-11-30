"""Test data builders going through the public API (later tasks add more here)."""

from __future__ import annotations

from collections.abc import Sequence
from typing import Any
from uuid import UUID

import httpx
from pydantic import TypeAdapter

from app.modules.catalog.schemas import CategoryOut, ItemOut, UomOut
from app.modules.documents.schemas import DocumentOut, DocumentOutT
from app.modules.partners.schemas import CustomerOut, SupplierOut
from app.platform.ids import uuid7
from tests.conftest import key


async def make_category(client: httpx.AsyncClient, **over: Any) -> CategoryOut:
    body: dict[str, Any] = {"slug": "general", "name_he": "כללי", "sort": 0}
    body.update(over)
    r = await client.post("/api/v1/categories", json=body, headers=key())
    assert r.status_code == 201, r.text
    return CategoryOut.model_validate(r.json())


async def make_uom(client: httpx.AsyncClient, **over: Any) -> UomOut:
    body: dict[str, Any] = {"code": "unit", "name_he": "יחידה", "precision": 0}
    body.update(over)
    r = await client.post("/api/v1/uoms", json=body, headers=key())
    assert r.status_code == 201, r.text
    return UomOut.model_validate(r.json())


async def make_customer(client: httpx.AsyncClient, **over: Any) -> CustomerOut:
    body: dict[str, Any] = {"name": "לקוח", "kind": "other"}
    body.update(over)
    r = await client.post("/api/v1/customers", json=body, headers=key())
    assert r.status_code == 201, r.text
    return CustomerOut.model_validate(r.json())


async def make_supplier(client: httpx.AsyncClient, **over: Any) -> SupplierOut:
    body: dict[str, Any] = {"name": "ספק"}
    body.update(over)
    r = await client.post("/api/v1/suppliers", json=body, headers=key())
    assert r.status_code == 201, r.text
    return SupplierOut.model_validate(r.json())


# unit -> roll (25 units) -> carton (10 rolls): factor_to_base unit 1, roll 25, carton 250.
HIER_CARTON: list[dict[str, Any]] = [
    {"uom_code": "unit"},
    {"uom_code": "roll", "parent_uom_code": "unit", "factor_to_parent": "25"},
    {"uom_code": "carton", "parent_uom_code": "roll", "factor_to_parent": "10"},
]
# HIER_CARTON plus a pallet of 4 cartons (1,000 units).
HIER_PALLET: list[dict[str, Any]] = [
    *HIER_CARTON,
    {"uom_code": "pallet", "parent_uom_code": "carton", "factor_to_parent": "4"},
]
ITEM_CATEGORY_SLUG = "items-auto"


async def ensure_uoms(client: httpx.AsyncClient, *codes: str) -> None:
    """Create each uom (precision 0) unless the tenant already has it."""
    for code in codes:
        if (await client.get(f"/api/v1/uoms/{code}")).status_code == 404:
            await make_uom(client, code=code, name_he=code)


async def _item_category(client: httpx.AsyncClient) -> str:
    """The id of the category `make_item` uses, created on first use in a test."""
    for row in (await client.get("/api/v1/categories")).json()["items"]:
        if row["slug"] == ITEM_CATEGORY_SLUG:
            return str(row["id"])
    return str((await make_category(client, slug=ITEM_CATEGORY_SLUG, name_he="פריטים")).id)


async def make_item(
    client: httpx.AsyncClient,
    *,
    sku: str | None = None,
    display: str = "carton",
    units: list[dict[str, Any]] | None = HIER_CARTON,
    reorder_point: str = "0",
    **over: Any,
) -> ItemOut:
    """An item with base `unit`; the uoms of `units` (and `unit`) are created if missing."""
    codes = {"unit", display, *(u["uom_code"] for u in units or [])}
    await ensure_uoms(client, *sorted(codes))
    body: dict[str, Any] = {
        "sku": sku or f"SKU-{uuid7().hex[-10:]}",
        "name_he": "פריט",
        "category_id": await _item_category(client),
        "base_uom_code": "unit",
        "display_uom_code": display,
        "reorder_point": reorder_point,
        "units": units,
    }
    body.update(over)
    r = await client.post("/api/v1/items", json=body, headers=key())
    assert r.status_code == 201, r.text
    return ItemOut.model_validate(r.json())


# --------------------------------------------------------------------------------------
# Document drafts (Task 4.4)
# --------------------------------------------------------------------------------------

LineSpec = tuple[UUID | str, str, str]  # (item_id, qty, uom_code)
_DOCUMENT_OUT: TypeAdapter[DocumentOutT] = TypeAdapter(DocumentOut)


def lines_json(*lines: LineSpec) -> list[dict[str, Any]]:
    return [{"item_id": str(i), "qty": q, "uom_code": u} for i, q, u in lines]


async def _make_document(
    client: httpx.AsyncClient, path: str, body: dict[str, Any]
) -> DocumentOutT:
    r = await client.post(f"/api/v1/{path}", json=body, headers=key())
    assert r.status_code == 201, r.text
    return _DOCUMENT_OUT.validate_python(r.json())


async def make_receipt(
    client: httpx.AsyncClient, supplier_id: UUID, lines: Sequence[LineSpec], **over: Any
) -> DocumentOutT:
    body: dict[str, Any] = {"supplier_id": str(supplier_id), "lines": lines_json(*lines)}
    body.update(over)
    return await _make_document(client, "receipts", body)


async def make_shipment(
    client: httpx.AsyncClient, customer_id: UUID, lines: Sequence[LineSpec], **over: Any
) -> DocumentOutT:
    body: dict[str, Any] = {"customer_id": str(customer_id), "lines": lines_json(*lines)}
    body.update(over)
    return await _make_document(client, "shipments", body)


async def make_adjustment(
    client: httpx.AsyncClient, reason_code: str, lines: Sequence[LineSpec], **over: Any
) -> DocumentOutT:
    body: dict[str, Any] = {"reason_code": reason_code, "lines": lines_json(*lines)}
    body.update(over)
    return await _make_document(client, "adjustments", body)


# --------------------------------------------------------------------------------------
# Posting (Task 4.5)
# --------------------------------------------------------------------------------------


async def post_doc(
    client: httpx.AsyncClient, doc: DocumentOutT, *, version: int | None = None
) -> httpx.Response:
    """`POST /documents/{id}/post` with the document's version (or `version`)."""
    body = {"version": doc.version if version is None else version}
    return await client.post(f"/api/v1/documents/{doc.id}/post", json=body, headers=key())


async def stock_in(client: httpx.AsyncClient, item_id: UUID, qty: str, uom_code: str) -> None:
    """Receive `qty uom_code` of the item from a new supplier and post it."""
    sup = await make_supplier(client)
    r = await post_doc(client, await make_receipt(client, sup.id, [(item_id, qty, uom_code)]))
    assert r.status_code == 200, r.text


async def on_hand(client: httpx.AsyncClient, item_id: UUID) -> str:
    """The item's on-hand quantity in base units, as rendered by `GET /items/{id}`."""
    r = await client.get(f"/api/v1/items/{item_id}")
    assert r.status_code == 200, r.text
    value: str = r.json()["stat"]["on_hand"]
    return value


# --------------------------------------------------------------------------------------
# Get-or-create builders (Task 4.9: Hypothesis examples share one database per test)
# --------------------------------------------------------------------------------------


async def ensure_items(client: httpx.AsyncClient, skus: Sequence[str]) -> list[ItemOut]:
    """One item per sku (base `unit`, `roll` = 25 units, display `unit`), made on first use."""
    found: list[ItemOut] = []
    for sku in skus:
        r = await client.get("/api/v1/items", params={"q": sku})
        assert r.status_code == 200, r.text
        rows = [row for row in r.json()["items"] if row["sku"] == sku]
        if rows:
            r = await client.get(f"/api/v1/items/{rows[0]['id']}")
            assert r.status_code == 200, r.text
            found.append(ItemOut.model_validate(r.json()))
        else:
            found.append(await make_item(client, sku=sku, display="unit", units=HIER_CARTON[:2]))
    return found


async def ensure_partners(client: httpx.AsyncClient) -> tuple[SupplierOut, CustomerOut]:
    """The first supplier and customer of the tenant, made on first use."""
    sups = (await client.get("/api/v1/suppliers")).json()["items"]
    cuss = (await client.get("/api/v1/customers")).json()["items"]
    sup = SupplierOut.model_validate(sups[0]) if sups else await make_supplier(client)
    cus = CustomerOut.model_validate(cuss[0]) if cuss else await make_customer(client)
    return sup, cus


def vehicle_json(**over: Any) -> dict[str, Any]:
    """A medium truck: 3,000 kg, 4.8 x 2.36 x 2.24 m (8 Euro-pallet spots)."""
    body: dict[str, Any] = {
        "name": "Truck",
        "plate": f"{uuid7().int % 900 + 100}-{uuid7().int % 90 + 10}-{uuid7().int % 900 + 100}",
        "kind": "medium",
        "payload_kg": "3000",
        "cargo_length_m": "4.80",
        "cargo_width_m": "2.36",
        "cargo_height_m": "2.24",
    }
    body.update(over)
    return body


async def make_vehicle(client: httpx.AsyncClient, **over: Any) -> dict[str, Any]:
    r = await client.post("/api/v1/vehicles", json=vehicle_json(**over), headers=key())
    assert r.status_code == 201, r.text
    data: dict[str, Any] = r.json()
    return data
