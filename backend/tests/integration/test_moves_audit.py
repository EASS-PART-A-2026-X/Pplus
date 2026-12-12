"""`GET /moves` and `GET /audit` (spec 6.6)."""

from __future__ import annotations

from uuid import UUID

import httpx

from tests.conftest import key
from tests.factories import (
    make_customer,
    make_item,
    make_receipt,
    make_shipment,
    make_supplier,
    post_doc,
    stock_in,
)
from tests.helpers import assert_problem


async def test_moves_filters(client: httpx.AsyncClient) -> None:
    item = await make_item(client)
    cus = await make_customer(client)
    await stock_in(client, item.id, "2", "carton")
    await post_doc(client, await make_shipment(client, cus.id, [(item.id, "1", "carton")]))
    r = await client.get(
        "/api/v1/moves", params={"item_id": str(item.id), "document_kind": "shipment"}
    )
    assert [
        (m["document_kind"], m["qty_base"], m["document_number"]) for m in r.json()["items"]
    ] == [("shipment", "250", "SHP-000001")]
    both = (await client.get("/api/v1/moves", params={"item_id": str(item.id)})).json()["items"]
    assert len(both) == 2
    assert both[0]["id"] > both[1]["id"]


async def test_moves_filter_by_document_user_location_and_time(client: httpx.AsyncClient) -> None:
    item = await make_item(client)
    sup = await make_supplier(client)
    posted = (
        await post_doc(client, await make_receipt(client, sup.id, [(item.id, "1", "unit")]))
    ).json()
    await stock_in(client, item.id, "1", "unit")
    moves = (await client.get("/api/v1/moves")).json()["items"]
    assert len(moves) == 2
    mine = moves[-1]
    by_doc = (await client.get("/api/v1/moves", params={"document_id": posted["id"]})).json()
    assert [m["id"] for m in by_doc["items"]] == [mine["id"]]
    assert by_doc["items"][0]["document_number"] == "RCT-000001"
    by_user = (await client.get("/api/v1/moves", params={"user_id": mine["user_id"]})).json()
    assert len(by_user["items"]) == 2
    other_user = await client.get("/api/v1/moves", params={"user_id": str(UUID(int=5))})
    assert other_user.json()["items"] == []
    for loc in (mine["location_from_id"], mine["location_to_id"]):
        r = await client.get("/api/v1/moves", params={"location_id": loc})
        assert len(r.json()["items"]) == 2
    far = await client.get("/api/v1/moves", params={"occurred_from": "2999-01-01T00:00:00Z"})
    assert far.json()["items"] == []
    past = await client.get("/api/v1/moves", params={"occurred_to": "2000-01-01T00:00:00Z"})
    assert past.json()["items"] == []
    window = await client.get(
        "/api/v1/moves",
        params={"occurred_from": "2000-01-01T00:00:00Z", "occurred_to": "2999-01-01T00:00:00Z"},
    )
    assert len(window.json()["items"]) == 2


async def test_moves_cursor_and_bad_filter(client: httpx.AsyncClient) -> None:
    item = await make_item(client)
    for _ in range(3):
        await stock_in(client, item.id, "1", "unit")
    first = (await client.get("/api/v1/moves", params={"limit": 2})).json()
    rest = (
        await client.get("/api/v1/moves", params={"limit": 2, "cursor": first["next_cursor"]})
    ).json()
    ids = [m["id"] for m in first["items"] + rest["items"]]
    assert len(ids) == 3
    assert ids == sorted(ids, reverse=True)
    assert_problem(
        await client.get("/api/v1/moves", params={"document_kind": "bogus"}),
        422,
        "validation.failed",
    )


async def test_audit_requires_entity_and_lists_document_history(client: httpx.AsyncClient) -> None:
    assert_problem(await client.get("/api/v1/audit"), 422, "validation.failed")
    item = await make_item(client)
    sup = await make_supplier(client)
    doc = await make_receipt(client, sup.id, [(item.id, "1", "carton")])
    await post_doc(client, doc)
    r = await client.get("/api/v1/audit", params={"entity": "document", "entity_id": str(doc.id)})
    items = r.json()["items"]
    assert [a["action"] for a in items] == ["post", "create"]
    assert items[0]["entity"] == "document"
    assert items[0]["entity_id"] == str(doc.id)
    assert set(items[0]) == {
        "id",
        "entity",
        "entity_id",
        "action",
        "diff",
        "user_id",
        "request_id",
        "via",
        "conversation_id",
        "at",
    }


async def test_audit_cursor_and_validation(client: httpx.AsyncClient) -> None:
    item = await make_item(client)
    patched = await client.patch(
        f"/api/v1/items/{item.id}", json={"version": 1, "name_he": "חדש"}, headers=key()
    )
    assert patched.status_code == 200, patched.text
    params: dict[str, str | int] = {"entity": "item", "entity_id": str(item.id), "limit": 1}
    first = (await client.get("/api/v1/audit", params=params)).json()
    assert [a["action"] for a in first["items"]] == ["update"]
    rest = (
        await client.get("/api/v1/audit", params={**params, "cursor": first["next_cursor"]})
    ).json()
    assert [a["action"] for a in rest["items"]] == ["create"]
    assert rest["next_cursor"] is None
    assert_problem(
        await client.get("/api/v1/audit", params={"entity": "bogus", "entity_id": str(item.id)}),
        422,
        "validation.failed",
    )
    assert_problem(
        await client.get("/api/v1/audit", params={"entity": "item"}), 422, "validation.failed"
    )


async def test_audit_is_tenant_scoped(
    client: httpx.AsyncClient, second_tenant_client: httpx.AsyncClient
) -> None:
    item = await make_item(client)
    params = {"entity": "item", "entity_id": str(item.id)}
    assert len((await client.get("/api/v1/audit", params=params)).json()["items"]) == 1
    assert (await second_tenant_client.get("/api/v1/audit", params=params)).json()["items"] == []
