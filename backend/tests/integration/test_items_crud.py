"""Items CRUD (spec 5.2, 6.3, 8.3 test 1 items; plan D9, D13, D15, D16, D25)."""

from __future__ import annotations

from collections.abc import Callable
from decimal import Decimal
from typing import Any
from uuid import UUID

import httpx
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from app.platform.db import UnitOfWork
from app.platform.ids import uuid7
from tests.conftest import key
from tests.factories import HIER_CARTON, ensure_uoms, make_category, make_item
from tests.helpers import (
    admin_id,
    assert_problem,
    audit_actions,
    audit_diff,
    outbox_payloads,
)
from tests.integration.sql_helpers import (
    insert_document,
    insert_document_line,
    insert_location,
    insert_stock_move,
)

UowFactory = Callable[[UUID | None], UnitOfWork]


def item_body(cid: object, **over: Any) -> dict[str, Any]:
    body: dict[str, Any] = {
        "sku": "BAG-75x90-28-LD",
        "name_he": "שקית אשפה 75×90 28 מיקרון",  # noqa: RUF001 - Hebrew product name
        "category_id": str(cid),
        "base_uom_code": "unit",
        "display_uom_code": "carton",
        "reorder_point": "5000",
        "units": HIER_CARTON,
        "spec": {"size_w_cm": "75", "size_h_cm": "90", "micron": "28", "material": "LD"},
    }
    body.update(over)
    return body


async def _tenant_id(app_engine: AsyncEngine) -> UUID:
    async with app_engine.connect() as conn:
        found = (await conn.execute(text("SELECT tenant_id_by_slug('pplus')"))).scalar_one()
    assert isinstance(found, UUID)
    return found


async def _ready(client: httpx.AsyncClient, slug: str = "bags") -> UUID:
    await ensure_uoms(client, "unit", "roll", "carton")
    return (await make_category(client, slug=slug)).id


async def test_crud_items(client: httpx.AsyncClient, migrator_engine: AsyncEngine) -> None:
    cid = await _ready(client)
    r = await client.post("/api/v1/items", json=item_body(cid), headers=key())
    assert r.status_code == 201, r.text
    item = r.json()
    iid = item["id"]
    assert r.headers["Location"] == f"/api/v1/items/{iid}"
    assert item["version"] == 1 and item["spec"]["micron"] == "28"
    assert item["reorder_point"] == "5000"
    assert {u["uom_code"]: u["factor_to_base"] for u in item["units"]} == {
        "unit": "1",
        "roll": "25",
        "carton": "250",
    }
    assert item["stat"] == {
        "on_hand": "0",
        "reserved": "0",
        "available": "0",
        "on_hand_display": "0",
        "reserved_display": "0",
        "available_display": "0",
        "display_uom_code": "carton",
        "low_since": None,
    }
    assert (await client.get(f"/api/v1/items/{iid}")).json() == item
    r = await client.patch(
        f"/api/v1/items/{iid}", json={"version": 1, "name_en": "Trash bag 75x90"}, headers=key()
    )
    assert r.status_code == 200 and r.json()["version"] == 2
    assert await audit_diff(migrator_engine, "item", iid, "update") == {
        "name_en": {"from": None, "to": "Trash bag 75x90"}
    }
    assert (await client.delete(f"/api/v1/items/{iid}")).status_code == 204
    assert_problem(await client.get(f"/api/v1/items/{iid}"), 404, "not_found")
    assert await audit_actions(migrator_engine, "item", UUID(iid)) == [
        "create",
        "update",
        "delete",
    ]
    r = await client.post("/api/v1/items", json=item_body(cid, reorder_point="-1"), headers=key())
    assert assert_problem(r, 422, "validation.failed")["errors"][0]["loc"] == [
        "body",
        "reorder_point",
    ]


async def test_item_without_units_gets_single_base_row(client: httpx.AsyncClient) -> None:
    item = await make_item(client, display="unit", units=None)
    assert [(u.uom_code, u.factor_to_base, u.parent_uom_code) for u in item.units] == [
        ("unit", Decimal(1), None)
    ]
    assert item.stat.display_uom_code == "unit"


async def test_display_differs_without_units_is_422(client: httpx.AsyncClient) -> None:
    cid = await _ready(client)
    body = item_body(cid)
    del body["units"]
    r = await client.post("/api/v1/items", json=body, headers=key())
    assert assert_problem(r, 422, "validation.failed")["errors"][0]["loc"] == ["body", "units"]


async def test_patch_item_stale_version_is_409(
    client: httpx.AsyncClient, migrator_engine: AsyncEngine
) -> None:
    item = await make_item(client)
    await client.patch(
        f"/api/v1/items/{item.id}", json={"version": 1, "name_en": "a"}, headers=key()
    )
    r = await client.patch(
        f"/api/v1/items/{item.id}", json={"version": 1, "name_en": "b"}, headers=key()
    )
    body = assert_problem(r, 409, "version.conflict")
    assert body["current_version"] == 2
    assert body["changed_by"] == str(await admin_id(migrator_engine))
    assert body["changed_at"]


async def test_noop_patch_keeps_version(client: httpx.AsyncClient) -> None:
    item = await make_item(client, name_en="same")
    r = await client.patch(
        f"/api/v1/items/{item.id}", json={"version": 1, "name_en": "same"}, headers=key()
    )
    assert r.status_code == 200 and r.json()["version"] == 1


async def test_unknown_category_is_404(client: httpx.AsyncClient) -> None:
    r = await client.post("/api/v1/items", json=item_body(uuid7()), headers=key())
    assert assert_problem(r, 404, "not_found")["detail"] == "category"


async def test_patch_unknown_category_is_404(client: httpx.AsyncClient) -> None:
    item = await make_item(client)
    r = await client.patch(
        f"/api/v1/items/{item.id}", json={"version": 1, "category_id": str(uuid7())}, headers=key()
    )
    assert assert_problem(r, 404, "not_found")["detail"] == "category"


async def test_display_unit_not_in_units_is_422(client: httpx.AsyncClient) -> None:
    cid = await _ready(client)
    body = item_body(cid, display_uom_code="pallet")
    r = await client.post("/api/v1/items", json=body, headers=key())
    assert_problem(r, 422, "uom.not_defined_for_item")


async def test_patch_display_unit_not_in_units_is_422(client: httpx.AsyncClient) -> None:
    item = await make_item(client)
    await ensure_uoms(client, "pallet")
    r = await client.patch(
        f"/api/v1/items/{item.id}", json={"version": 1, "display_uom_code": "pallet"}, headers=key()
    )
    assert_problem(r, 422, "uom.not_defined_for_item")
    r = await client.patch(
        f"/api/v1/items/{item.id}", json={"version": 1, "display_uom_code": "roll"}, headers=key()
    )
    assert r.status_code == 200 and r.json()["stat"]["display_uom_code"] == "roll"


async def test_unknown_unit_code_is_422_unknown(client: httpx.AsyncClient) -> None:
    cid = await _ready(client)
    units = [
        *HIER_CARTON,
        {"uom_code": "bundle", "parent_uom_code": "unit", "factor_to_parent": "5"},
    ]
    r = await client.post("/api/v1/items", json=item_body(cid, units=units), headers=key())
    body = assert_problem(r, 422, "validation.failed")
    assert body["errors"][0]["code"] == "unknown"
    assert body["errors"][0]["loc"] == ["body", "units", 3, "uom_code"]


async def test_unknown_base_uom_without_units_is_422_unknown(client: httpx.AsyncClient) -> None:
    cid = await _ready(client)
    body = item_body(cid, base_uom_code="kg", display_uom_code="kg", units=None)
    r = await client.post("/api/v1/items", json=body, headers=key())
    errors = assert_problem(r, 422, "validation.failed")["errors"]
    assert errors[0]["code"] == "unknown" and errors[0]["loc"] == ["body", "base_uom_code"]


async def test_bad_unit_tree_is_422(client: httpx.AsyncClient) -> None:
    cid = await _ready(client)
    units = [
        {"uom_code": "unit"},
        {"uom_code": "carton", "parent_uom_code": "roll", "factor_to_parent": "10"},
    ]
    r = await client.post("/api/v1/items", json=item_body(cid, units=units), headers=key())
    assert_problem(r, 422, "uom.parent_missing")


async def test_duplicate_barcode_is_422_duplicate(client: httpx.AsyncClient) -> None:
    await make_item(client, sku="A-1", barcode="7290000000011")
    cid = await _ready(client, slug="c2")
    r = await client.post(
        "/api/v1/items",
        json=item_body(cid, sku="A-2", barcode="7290000000011"),
        headers=key(),
    )
    errors = assert_problem(r, 422, "validation.failed")["errors"]
    assert errors[0]["code"] == "duplicate" and errors[0]["loc"] == ["body", "barcode"]


async def test_duplicate_sku_case_insensitive_is_422_duplicate(client: httpx.AsyncClient) -> None:
    await make_item(client, sku="abc-1")
    other = await make_item(client, sku="ABC-2")
    r = await client.patch(
        f"/api/v1/items/{other.id}", json={"version": 1, "sku": "ABC-1"}, headers=key()
    )
    errors = assert_problem(r, 422, "validation.failed")["errors"]
    assert errors[0]["code"] == "duplicate" and errors[0]["loc"] == ["body", "sku"]


async def test_sku_change_allowed_without_moves(client: httpx.AsyncClient) -> None:
    item = await make_item(client, sku="OLD-1")
    r = await client.patch(
        f"/api/v1/items/{item.id}", json={"version": 1, "sku": "NEW-1"}, headers=key()
    )
    assert r.status_code == 200 and r.json()["sku"] == "NEW-1"


async def _with_move(
    app_engine: AsyncEngine, uow_factory: UowFactory, item_id: UUID, *, move: bool
) -> None:
    """Reference `item_id` from a document line (and a stock move when `move`)."""
    tenant_id = await _tenant_id(app_engine)
    async with uow_factory(tenant_id) as uow:
        user = (
            await uow.session.execute(text('SELECT id FROM "user" ORDER BY created_at LIMIT 1'))
        ).scalar_one()
        loc_from = await insert_location(uow, kind="supplier")
        loc_to = await insert_location(uow)
        doc = await insert_document(uow)
        line = await insert_document_line(
            uow, document_id=doc, item_id=item_id, location_to_id=loc_to
        )
        if move:
            await insert_stock_move(
                uow,
                item_id=item_id,
                location_from_id=loc_from,
                location_to_id=loc_to,
                document_id=doc,
                line_id=line,
                user_id=user,
            )


async def test_sku_change_with_moves_is_409(
    client: httpx.AsyncClient, app_engine: AsyncEngine, uow_factory: UowFactory
) -> None:
    item = await make_item(client, sku="LOCK-1")
    await _with_move(app_engine, uow_factory, item.id, move=True)
    r = await client.patch(
        f"/api/v1/items/{item.id}", json={"version": 1, "sku": "LOCK-2"}, headers=key()
    )
    assert_problem(r, 409, "item.sku_locked")
    r = await client.patch(
        f"/api/v1/items/{item.id}",
        json={"version": 1, "sku": "LOCK-1", "name_en": "x"},
        headers=key(),
    )
    assert r.status_code == 200


async def test_delete_item_with_document_line_is_409(
    client: httpx.AsyncClient, app_engine: AsyncEngine, uow_factory: UowFactory
) -> None:
    item = await make_item(client)
    await _with_move(app_engine, uow_factory, item.id, move=False)
    body = assert_problem(await client.delete(f"/api/v1/items/{item.id}"), 409, "item.in_use")
    assert body["detail"] == "set is_active=false"
    assert (await client.get(f"/api/v1/items/{item.id}")).status_code == 200


async def test_delete_item_with_move_is_409(
    client: httpx.AsyncClient, app_engine: AsyncEngine, uow_factory: UowFactory
) -> None:
    item = await make_item(client)
    await _with_move(app_engine, uow_factory, item.id, move=True)
    assert_problem(await client.delete(f"/api/v1/items/{item.id}"), 409, "item.in_use")


async def test_delete_category_in_use_is_409(client: httpx.AsyncClient) -> None:
    item = await make_item(client)
    r = await client.delete(f"/api/v1/categories/{item.category_id}")
    assert_problem(r, 409, "category.in_use")


async def test_delete_uom_in_use_is_409(client: httpx.AsyncClient) -> None:
    await make_item(client)  # references unit, roll, carton
    assert_problem(await client.delete("/api/v1/uoms/roll"), 409, "uom.in_use")


async def test_item_patch_emits_item_updated(
    client: httpx.AsyncClient, migrator_engine: AsyncEngine
) -> None:
    item = await make_item(client)
    await client.patch(
        f"/api/v1/items/{item.id}", json={"version": 1, "is_active": False}, headers=key()
    )
    assert await outbox_payloads(migrator_engine, "item.updated") == [
        {"item_id": str(item.id), "fields": ["is_active"]}
    ]


async def test_spec_and_price_tiers_round_trip(client: httpx.AsyncClient) -> None:
    tiers = [{"min_qty": "1", "uom": "carton", "price_from": "10.00", "price_to": "12.50"}]
    item = await make_item(
        client,
        spec={"micron": "28", "standards": ["ISO 9001"], "rolls_per_carton": 10},
        price_tiers=tiers,
        sector_tags=["municipal"],
    )
    got = (await client.get(f"/api/v1/items/{item.id}")).json()
    assert got["price_tiers"] == [{**tiers[0], "min_qty": "1"}]
    assert got["spec"]["standards"] == ["ISO 9001"] and got["spec"]["rolls_per_carton"] == 10
    assert got["sector_tags"] == ["municipal"]
    r = await client.patch(
        f"/api/v1/items/{item.id}",
        json={"version": 1, "spec": {"micron": "30"}, "price_tiers": []},
        headers=key(),
    )
    assert r.status_code == 200 and r.json()["spec"]["micron"] == "30"
    assert r.json()["price_tiers"] == []


async def test_stat_rendered_in_display_unit(
    client: httpx.AsyncClient, migrator_engine: AsyncEngine
) -> None:
    item = await make_item(client)
    async with migrator_engine.begin() as conn:
        await conn.execute(
            text(
                "INSERT INTO item_stat (tenant_id, item_id, on_hand, reserved, available,"
                " updated_at) SELECT tenant_id, id, 500, 0, 500, now() FROM item WHERE id = :i"
            ),
            {"i": item.id},
        )
    stat = (await client.get(f"/api/v1/items/{item.id}")).json()["stat"]
    assert stat["on_hand"] == "500" and stat["on_hand_display"] == "2"
    assert stat["available_display"] == "2" and stat["reserved_display"] == "0"


async def test_item_routes_require_key_and_404(client: httpx.AsyncClient) -> None:
    cid = await _ready(client)
    assert_problem(
        await client.post("/api/v1/items", json=item_body(cid)), 428, "idempotency.required"
    )
    missing = uuid7()
    assert_problem(await client.get(f"/api/v1/items/{missing}"), 404, "not_found")
    assert_problem(
        await client.patch(f"/api/v1/items/{missing}", json={"version": 1}, headers=key()),
        404,
        "not_found",
    )
    assert_problem(await client.delete(f"/api/v1/items/{missing}"), 404, "not_found")


async def test_other_tenant_cannot_see_item(
    client: httpx.AsyncClient, second_tenant_client: httpx.AsyncClient
) -> None:
    item = await make_item(client)
    assert_problem(await second_tenant_client.get(f"/api/v1/items/{item.id}"), 404, "not_found")
    assert_problem(await second_tenant_client.delete(f"/api/v1/items/{item.id}"), 404, "not_found")
