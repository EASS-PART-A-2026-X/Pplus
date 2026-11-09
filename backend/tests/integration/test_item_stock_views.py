"""Item stock views and the locks that posted moves create (spec 6.3; 8.3 test 8)."""

from __future__ import annotations

from uuid import UUID

import httpx

from tests.conftest import key
from tests.factories import make_item, make_receipt, make_supplier, post_doc, stock_in
from tests.helpers import assert_problem


async def test_uom_factor_edit_leaves_posted_moves_unchanged(client: httpx.AsyncClient) -> None:
    item = await make_item(client)
    sup = await make_supplier(client)
    posted = await post_doc(client, await make_receipt(client, sup.id, [(item.id, "4", "carton")]))
    assert posted.status_code == 200, posted.text
    doc_id = posted.json()["id"]
    r = await client.put(
        f"/api/v1/items/{item.id}/units",
        json={
            "version": 1,
            "units": [
                {"uom_code": "unit"},
                {"uom_code": "roll", "parent_uom_code": "unit", "factor_to_parent": "25"},
                {"uom_code": "carton", "parent_uom_code": "roll", "factor_to_parent": "12"},
            ],
        },
        headers=key(),
    )
    assert r.status_code == 200, r.text
    [m] = (await client.get(f"/api/v1/items/{item.id}/moves")).json()["items"]
    assert (m["qty_display"], m["uom_code"], m["uom_factor_snapshot"], m["qty_base"]) == (
        "4",
        "carton",
        "250",
        "1000",
    )
    line = (await client.get(f"/api/v1/documents/{doc_id}")).json()["lines"][0]
    assert (line["uom_factor_snapshot"], line["qty_base"]) == ("250", "1000")
    a = (await client.get(f"/api/v1/items/{item.id}/availability")).json()
    assert (a["on_hand"], a["on_hand_display"]) == ("1000", "3")  # 1000 / 300, precision 0


async def test_availability_shape_with_location_breakdown(client: httpx.AsyncClient) -> None:
    item = await make_item(client)
    await stock_in(client, item.id, "2", "carton")
    a = (await client.get(f"/api/v1/items/{item.id}/availability")).json()
    assert {
        k: a[k] for k in ("on_hand", "reserved", "available", "on_hand_display", "display_uom_code")
    } == {
        "on_hand": "500",
        "reserved": "0",
        "available": "500",
        "on_hand_display": "2",
        "display_uom_code": "carton",
    }
    assert (a["item_id"], a["base_uom_code"]) == (str(item.id), "unit")
    assert [(loc["name"], loc["on_hand"], loc["on_hand_display"]) for loc in a["locations"]] == [
        ("מחסן ראשי", "500", "2")
    ]


async def test_availability_without_stock_is_zero(client: httpx.AsyncClient) -> None:
    item = await make_item(client)
    a = (await client.get(f"/api/v1/items/{item.id}/availability")).json()
    assert (a["on_hand"], a["available_display"], a["locations"]) == ("0", "0", [])


async def test_explain_arithmetic_and_last_10_moves(client: httpx.AsyncClient) -> None:
    item = await make_item(client)
    for _ in range(12):
        await stock_in(client, item.id, "1", "unit")
    e = (await client.get(f"/api/v1/items/{item.id}/explain")).json()
    assert e["available"] == "12"
    assert e["reservations"] == []
    assert [(r["label_he"], r["qty_base"]) for r in e["arithmetic"]] == [
        ("במלאי", "12"),
        ("שמור", "0"),
        ("זמין", "12"),
    ]
    assert len(e["last_moves"]) == 10
    assert e["last_moves"][0]["id"] > e["last_moves"][-1]["id"]


async def test_item_moves_cursor_newest_first(client: httpx.AsyncClient) -> None:
    item = await make_item(client)
    for _ in range(3):
        await stock_in(client, item.id, "1", "unit")
    url = f"/api/v1/items/{item.id}/moves"
    first = (await client.get(url, params={"limit": 2})).json()
    assert len(first["items"]) == 2
    assert first["next_cursor"]
    rest = (await client.get(url, params={"limit": 2, "cursor": first["next_cursor"]})).json()
    ids = [m["id"] for m in first["items"] + rest["items"]]
    assert len(ids) == 3
    assert ids == sorted(ids, reverse=True)
    assert rest["next_cursor"] is None


async def test_stock_views_unknown_item_404(client: httpx.AsyncClient) -> None:
    missing = UUID(int=1)
    for suffix in ("availability", "moves", "explain"):
        assert_problem(await client.get(f"/api/v1/items/{missing}/{suffix}"), 404, "not_found")


async def test_stock_views_are_tenant_scoped(
    client: httpx.AsyncClient, second_tenant_client: httpx.AsyncClient
) -> None:
    item = await make_item(client)
    await stock_in(client, item.id, "1", "unit")
    for suffix in ("availability", "moves", "explain"):
        r = await second_tenant_client.get(f"/api/v1/items/{item.id}/{suffix}")
        assert_problem(r, 404, "not_found")
    assert (await second_tenant_client.get("/api/v1/moves")).json()["items"] == []


async def test_sku_change_after_moves_is_locked(client: httpx.AsyncClient) -> None:
    item = await make_item(client)
    await stock_in(client, item.id, "1", "unit")
    r = await client.patch(
        f"/api/v1/items/{item.id}", json={"version": 1, "sku": "NEW-SKU"}, headers=key()
    )
    assert_problem(r, 409, "item.sku_locked")
    ok = await client.patch(
        f"/api/v1/items/{item.id}", json={"version": 1, "name_he": "שם חדש"}, headers=key()
    )
    assert ok.status_code == 200, ok.text


async def test_sku_change_without_moves_is_allowed(client: httpx.AsyncClient) -> None:
    item = await make_item(client)
    r = await client.patch(
        f"/api/v1/items/{item.id}", json={"version": 1, "sku": "NEW-SKU"}, headers=key()
    )
    assert r.status_code == 200, r.text
    assert r.json()["sku"] == "NEW-SKU"


async def test_delete_item_referenced_by_document_is_in_use(client: httpx.AsyncClient) -> None:
    item = await make_item(client)
    sup = await make_supplier(client)
    await make_receipt(client, sup.id, [(item.id, "1", "carton")])
    body = assert_problem(await client.delete(f"/api/v1/items/{item.id}"), 409, "item.in_use")
    assert "is_active=false" in body["detail"]


async def test_delete_item_with_posted_moves_is_in_use(client: httpx.AsyncClient) -> None:
    item = await make_item(client)
    await stock_in(client, item.id, "1", "unit")
    body = assert_problem(await client.delete(f"/api/v1/items/{item.id}"), 409, "item.in_use")
    assert "is_active=false" in body["detail"]
    deactivated = await client.patch(
        f"/api/v1/items/{item.id}", json={"version": 1, "is_active": False}, headers=key()
    )
    assert deactivated.status_code == 200, deactivated.text
