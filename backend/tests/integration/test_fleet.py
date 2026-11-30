"""Vehicles and the truck on shipment lines (backlog F1-F5), through the API."""

from __future__ import annotations

import httpx

from tests.conftest import key
from tests.factories import (
    HIER_PALLET,
    make_customer,
    make_item,
    make_shipment,
    make_supplier,
    make_vehicle,
    post_doc,
    stock_in,
    vehicle_json,
)
from tests.helpers import assert_problem


async def test_vehicle_crud_and_pallet_spots(client: httpx.AsyncClient) -> None:
    v = await make_vehicle(client, driver_name="Yossi")
    assert (v["kind"], v["payload_kg"], v["pallet_spots"], v["is_active"]) == (
        "medium",
        "3000",
        8,
        True,
    )
    r = await client.get(f"/api/v1/vehicles/{v['id']}")
    assert r.status_code == 200
    assert r.json()["driver_name"] == "Yossi"

    r = await client.patch(
        f"/api/v1/vehicles/{v['id']}",
        json={"driver_name": None, "cargo_length_m": "6.51", "cargo_width_m": "2.40"},
        headers=key(),
    )
    assert r.status_code == 200, r.text
    assert (r.json()["driver_name"], r.json()["pallet_spots"]) == (None, 16)

    r = await client.delete(f"/api/v1/vehicles/{v['id']}", headers=key())
    assert r.status_code == 204
    assert_problem(await client.get(f"/api/v1/vehicles/{v['id']}"), 404, "not_found")


async def test_list_filters_by_active_and_pages(client: httpx.AsyncClient) -> None:
    a = await make_vehicle(client)
    b = await make_vehicle(client)
    r = await client.patch(f"/api/v1/vehicles/{b['id']}", json={"is_active": False}, headers=key())
    assert r.status_code == 200
    active = (await client.get("/api/v1/vehicles", params={"is_active": True})).json()
    assert [v["id"] for v in active["items"]] == [a["id"]]
    page = (await client.get("/api/v1/vehicles", params={"limit": 1})).json()
    assert len(page["items"]) == 1
    assert page["next_cursor"] is not None
    rest = (
        await client.get("/api/v1/vehicles", params={"limit": 1, "cursor": page["next_cursor"]})
    ).json()
    assert [v["id"] for v in rest["items"]] == [b["id"]]


async def test_duplicate_plate_is_a_field_error(client: httpx.AsyncClient) -> None:
    await make_vehicle(client, plate="12-345-67")
    r = await client.post("/api/v1/vehicles", json=vehicle_json(plate="12-345-67"), headers=key())
    body = assert_problem(r, 422, "validation.failed")
    assert body["errors"][0]["loc"] == ["body", "plate"]
    other = await make_vehicle(client, plate="98-765-43")
    r = await client.patch(
        f"/api/v1/vehicles/{other['id']}", json={"plate": "12-345-67"}, headers=key()
    )
    assert assert_problem(r, 422, "validation.failed")["errors"][0]["loc"] == ["body", "plate"]


async def test_bad_input_is_rejected(client: httpx.AsyncClient) -> None:
    for body in (
        vehicle_json(plate="1234567"),
        vehicle_json(payload_kg="0"),
        vehicle_json(cargo_width_m="3.5"),
        vehicle_json(kind="truck"),
    ):
        r = await client.post("/api/v1/vehicles", json=body, headers=key())
        assert_problem(r, 422, "validation.failed")
    v = await make_vehicle(client)
    r = await client.patch(f"/api/v1/vehicles/{v['id']}", json={"name": None}, headers=key())
    assert_problem(r, 422, "validation.failed")
    missing = "0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a99"
    r = await client.patch(f"/api/v1/vehicles/{missing}", json={"name": "x"}, headers=key())
    assert_problem(r, 404, "not_found")
    assert_problem(await client.delete(f"/api/v1/vehicles/{missing}"), 404, "not_found")


async def test_sole_vehicle_is_the_default_on_shipment_lines(client: httpx.AsyncClient) -> None:
    item = await make_item(client)
    cus = await make_customer(client)
    none_yet = await make_shipment(client, cus.id, [(item.id, "1", "carton")])
    assert none_yet.lines[0].vehicle_id is None

    only = await make_vehicle(client)
    shp = await make_shipment(client, cus.id, [(item.id, "1", "carton")])
    assert str(shp.lines[0].vehicle_id) == only["id"]

    await make_vehicle(client)  # two trucks: the line keeps what it names, or none
    two = await make_shipment(client, cus.id, [(item.id, "1", "carton")])
    assert two.lines[0].vehicle_id is None


async def test_vehicle_only_on_shipment_lines(client: httpx.AsyncClient) -> None:
    v = await make_vehicle(client)
    item = await make_item(client)
    sup = await make_supplier(client)
    line = {"item_id": str(item.id), "qty": "1", "uom_code": "carton", "vehicle_id": v["id"]}
    r = await client.post(
        "/api/v1/receipts", json={"supplier_id": str(sup.id), "lines": [line]}, headers=key()
    )
    body = assert_problem(r, 422, "validation.failed")
    assert body["errors"][0]["loc"] == ["body", "lines", 0, "vehicle_id"]


async def test_unknown_vehicle_on_a_line(client: httpx.AsyncClient) -> None:
    item = await make_item(client)
    cus = await make_customer(client)
    line = {
        "item_id": str(item.id),
        "qty": "1",
        "uom_code": "carton",
        "vehicle_id": "0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a99",
    }
    r = await client.post(
        "/api/v1/shipments", json={"customer_id": str(cus.id), "lines": [line]}, headers=key()
    )
    assert assert_problem(r, 404, "not_found")["detail"] == "vehicle"


async def test_two_trucks_post_within_limits(client: httpx.AsyncClient) -> None:
    item = await make_item(client, units=HIER_PALLET, spec={"net_weight_g": "40"})
    await stock_in(client, item.id, "3", "pallet")
    cus = await make_customer(client)
    truck = await make_vehicle(client)
    van = await make_vehicle(client, kind="light", payload_kg="50")
    lines = [
        {"item_id": str(item.id), "qty": "2", "uom_code": "pallet", "vehicle_id": truck["id"]},
        {"item_id": str(item.id), "qty": "1", "uom_code": "pallet", "vehicle_id": van["id"]},
    ]
    r = await client.post(
        "/api/v1/shipments", json={"customer_id": str(cus.id), "lines": lines}, headers=key()
    )
    assert r.status_code == 201, r.text
    doc = r.json()
    assert [ln["vehicle_id"] for ln in doc["lines"]] == [truck["id"], van["id"]]
    r = await client.post(
        f"/api/v1/documents/{doc['id']}/post", json={"version": doc["version"]}, headers=key()
    )
    assert r.status_code == 200, r.text  # 40 kg on a 50 kg van, 80 kg on the truck


async def test_vehicle_retired_after_the_draft_blocks_post(client: httpx.AsyncClient) -> None:
    item = await make_item(client)
    cus = await make_customer(client)
    v = await make_vehicle(client)
    shp = await make_shipment(client, cus.id, [(item.id, "1", "carton")])
    assert str(shp.lines[0].vehicle_id) == v["id"]
    r = await client.patch(f"/api/v1/vehicles/{v['id']}", json={"is_active": False}, headers=key())
    assert r.status_code == 200
    body = assert_problem(await post_doc(client, shp), 422, "vehicle.inactive")
    assert body["detail"] == v["id"]


async def test_unknown_weight_counts_nothing(client: httpx.AsyncClient) -> None:
    item = await make_item(client, units=HIER_PALLET)  # no net_weight_g
    await stock_in(client, item.id, "1", "pallet")
    cus = await make_customer(client)
    await make_vehicle(client, payload_kg="1")
    shp = await make_shipment(client, cus.id, [(item.id, "1", "pallet")])
    r = await post_doc(client, shp)
    assert r.status_code == 200, r.text
