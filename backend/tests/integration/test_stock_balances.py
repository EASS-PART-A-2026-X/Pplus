"""`GET /stock/balances` (backlog W3): item x location on-hand under a location, one call."""

from __future__ import annotations

import httpx

from tests.conftest import key
from tests.factories import make_item, stock_in
from tests.helpers import assert_problem
from tests.integration.test_warehouse_layout import (
    default_location,
    enable_locations,
    plan,
    put,
    rack,
    receive_into,
)


async def test_balances_per_slot(client: httpx.AsyncClient) -> None:
    await enable_locations(client)
    wh = await default_location(client)
    slots = (await put(client, wh, 0, plan(rack()))).json()["slots"]
    s1, s2 = slots[0]["location_id"], slots[1]["location_id"]
    a = await make_item(client)
    b = await make_item(client)
    await receive_into(client, a.id, "2", s1)
    await receive_into(client, a.id, "1", s2)
    await receive_into(client, b.id, "3", s2)
    await stock_in(client, b.id, "1", "carton")  # default location = the warehouse itself

    r = await client.get("/api/v1/stock/balances", params={"location_id": str(wh)})
    assert r.status_code == 200, r.text
    rows = {(x["item_id"], x["location_id"]): x for x in r.json()["items"]}
    assert set(rows) == {
        (str(a.id), s1),
        (str(a.id), s2),
        (str(b.id), s2),
        (str(b.id), str(wh)),
    }
    row = rows[(str(a.id), s1)]
    # HIER_CARTON: carton = 10 rolls x 25 units = 250 units.
    assert row["display_uom_code"] == "carton"
    assert row["on_hand_display"] == "2"
    assert row["on_hand"] == "500"
    assert r.json()["next_cursor"] is None

    only_wh = await client.get(
        "/api/v1/stock/balances", params={"location_id": str(wh), "include_children": "false"}
    )
    assert [(x["item_id"], x["location_id"]) for x in only_wh.json()["items"]] == [
        (str(b.id), str(wh))
    ]
    only_a = await client.get(
        "/api/v1/stock/balances", params={"location_id": str(wh), "item_id": str(a.id)}
    )
    assert {x["location_id"] for x in only_a.json()["items"]} == {s1, s2}
    one_slot = await client.get("/api/v1/stock/balances", params={"location_id": s2})
    assert len(one_slot.json()["items"]) == 2


async def test_balances_errors(client: httpx.AsyncClient) -> None:
    await enable_locations(client)
    unknown = "0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4aff"
    body = assert_problem(
        await client.get("/api/v1/stock/balances", params={"location_id": unknown}),
        404,
        "not_found",
    )
    assert body["detail"] == "location"
    assert_problem(await client.get("/api/v1/stock/balances"), 422, "validation.failed")
    r = await client.get(
        "/api/v1/stock/balances", params={"location_id": str(await default_location(client))}
    )
    assert r.status_code == 200 and r.json()["items"] == []
    assert key()  # keyed helpers stay importable for the layout module
