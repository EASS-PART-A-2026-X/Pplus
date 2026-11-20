"""Internal locations: create, rename, retire with the stock rule, reactivate (backlog W2, W8)."""

from __future__ import annotations

from typing import Any
from uuid import UUID

import httpx
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from tests.conftest import key
from tests.factories import make_item
from tests.helpers import assert_problem

LOC = "/api/v1/locations"
CAPS = "/api/v1/tenant/capabilities"


async def _locations_on(client: httpx.AsyncClient) -> None:
    r = await client.patch(CAPS, json={"on": ["locations"]}, headers=key())
    assert r.status_code == 200, r.text


async def _create(client: httpx.AsyncClient, **body: Any) -> dict[str, Any]:
    r = await client.post(LOC, json=body, headers=key())
    assert r.status_code == 201, r.text
    out: dict[str, Any] = r.json()
    assert r.headers["Location"] == f"/api/v1/locations/{out['id']}"
    return out


async def _by_kind(client: httpx.AsyncClient) -> dict[str, dict[str, Any]]:
    items = (await client.get(LOC)).json()["items"]
    return {("default" if i["is_default"] else i["kind"]): i for i in items}


async def _put_stock(engine: AsyncEngine, location_id: str, item_id: UUID, qty: str) -> None:
    """A balance row written as the migrator (the API path for slot stock is a receipt line
    with `location_to_id`, covered by the transfer tests); only the retire rule reads it."""
    async with engine.begin() as conn:
        await conn.execute(
            text(
                "INSERT INTO stock_balance (tenant_id, item_id, location_id, on_hand, updated_at)"
                " SELECT tenant_id, :item, id, :qty, now() FROM location WHERE id = :loc"
            ),
            {"item": item_id, "loc": UUID(location_id), "qty": qty},
        )


async def test_location_writes_need_the_locations_capability(client: httpx.AsyncClient) -> None:
    r = await client.post(LOC, json={"name": "מחסן צפון"}, headers=key())
    body = assert_problem(r, 404, "capability.off")
    assert body["capability"] == "locations"


async def test_create_warehouse_and_area(client: httpx.AsyncClient) -> None:
    await _locations_on(client)
    wh = await _create(client, name="מחסן צפון", code="WH-2")
    assert wh["kind"] == "internal"
    assert wh["parent_id"] is None
    assert wh["is_active"] is True
    assert wh["code"] == "WH-2"
    assert (wh["rack_id"], wh["level"], wh["bay"]) == (None, None, None)
    area = await _create(client, name="אזור קירור", parent_id=wh["id"])
    assert area["parent_id"] == wh["id"]

    children = (await client.get(LOC, params={"parent_id": wh["id"]})).json()["items"]
    assert [c["id"] for c in children] == [area["id"]]
    got = await client.get(f"{LOC}/{area['id']}")
    assert got.status_code == 200
    assert got.json() == area


async def test_create_under_a_bad_parent(client: httpx.AsyncClient) -> None:
    await _locations_on(client)
    locs = await _by_kind(client)
    r = await client.post(
        LOC, json={"name": "x", "parent_id": locs["supplier"]["id"]}, headers=key()
    )
    assert_problem(r, 422, "location.not_internal")
    r = await client.post(
        LOC, json={"name": "x", "parent_id": "0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a99"}, headers=key()
    )
    assert assert_problem(r, 404, "not_found")["detail"] == "location"
    wh = await _create(client, name="ישן")
    r = await client.patch(f"{LOC}/{wh['id']}", json={"is_active": False}, headers=key())
    assert r.status_code == 200
    r = await client.post(LOC, json={"name": "x", "parent_id": wh["id"]}, headers=key())
    assert_problem(r, 422, "location.inactive")


async def test_rename_retire_and_reactivate(client: httpx.AsyncClient) -> None:
    await _locations_on(client)
    wh = await _create(client, name="מחסן צפון")
    area = await _create(client, name="אזור", parent_id=wh["id"])

    r = await client.patch(
        f"{LOC}/{wh['id']}", json={"name": "מחסן דרום", "code": None}, headers=key()
    )
    assert r.status_code == 200
    assert r.json()["name"] == "מחסן דרום"

    r = await client.patch(f"{LOC}/{wh['id']}", json={"is_active": False}, headers=key())
    assert r.status_code == 200
    assert r.json()["is_active"] is False
    assert r.json()["retired_at"] is not None
    # Retiring a warehouse retires its children; both disappear from the default list.
    child = (await client.get(f"{LOC}/{area['id']}")).json()
    assert child["is_active"] is False
    listed = {i["id"] for i in (await client.get(LOC)).json()["items"]}
    assert wh["id"] not in listed
    assert area["id"] not in listed
    everything = (await client.get(LOC, params={"include_retired": "true"})).json()["items"]
    assert {wh["id"], area["id"]} <= {i["id"] for i in everything}

    # A child cannot come back under a retired parent; the parent can.
    r = await client.patch(f"{LOC}/{area['id']}", json={"is_active": True}, headers=key())
    assert_problem(r, 422, "location.inactive")
    r = await client.patch(f"{LOC}/{wh['id']}", json={"is_active": True}, headers=key())
    assert r.status_code == 200
    assert (r.json()["is_active"], r.json()["retired_at"]) == (True, None)


async def test_retire_refused_while_stock_remains(
    client: httpx.AsyncClient, migrator_engine: AsyncEngine
) -> None:
    await _locations_on(client)
    item = await make_item(client)
    wh = await _create(client, name="מחסן צפון")
    area = await _create(client, name="אזור", parent_id=wh["id"])
    await _put_stock(migrator_engine, area["id"], item.id, "5")

    r = await client.patch(f"{LOC}/{wh['id']}", json={"is_active": False}, headers=key())
    body = assert_problem(r, 409, "location.not_empty")
    assert body["location_id"] == area["id"]
    assert body["item_ids"] == [str(item.id)]
    assert (await client.get(f"{LOC}/{wh['id']}")).json()["is_active"] is True

    # An emptied balance row (on_hand 0) no longer blocks the retire.
    async with migrator_engine.begin() as conn:
        await conn.execute(
            text("UPDATE stock_balance SET on_hand = 0 WHERE location_id = :loc"),
            {"loc": UUID(area["id"])},
        )
    r = await client.patch(f"{LOC}/{wh['id']}", json={"is_active": False}, headers=key())
    assert r.status_code == 200


async def test_default_and_system_locations_are_protected(client: httpx.AsyncClient) -> None:
    await _locations_on(client)
    locs = await _by_kind(client)
    for loc in (locs["default"], locs["supplier"]):
        r = await client.patch(f"{LOC}/{loc['id']}", json={"is_active": False}, headers=key())
        assert assert_problem(r, 409, "location.protected")["detail"] == loc["id"]


async def test_patch_rejects_null_name_and_unknown_id(client: httpx.AsyncClient) -> None:
    await _locations_on(client)
    wh = await _create(client, name="מחסן")
    r = await client.patch(f"{LOC}/{wh['id']}", json={"name": None}, headers=key())
    assert_problem(r, 422, "validation.failed")
    r = await client.patch(
        f"{LOC}/0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a99", json={"name": "x"}, headers=key()
    )
    assert_problem(r, 404, "not_found")
    assert_problem(
        await client.get(f"{LOC}/0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a99"), 404, "not_found"
    )


async def test_create_is_idempotent(client: httpx.AsyncClient) -> None:
    await _locations_on(client)
    headers = key()
    first = await client.post(LOC, json={"name": "מחסן"}, headers=headers)
    again = await client.post(LOC, json={"name": "מחסן"}, headers=headers)
    assert first.status_code == again.status_code == 201
    assert again.headers["Idempotency-Replayed"] == "true"
    assert again.json() == first.json()
    names = [i["name"] for i in (await client.get(LOC)).json()["items"]]
    assert names.count("מחסן") == 1
