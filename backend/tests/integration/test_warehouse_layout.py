"""Warehouse floor plans (backlog W1, W2, W7, W8, W9) through the API."""

from __future__ import annotations

from typing import Any
from uuid import UUID

import httpx
from pydantic import TypeAdapter
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from app.modules.documents.schemas import DocumentOut, DocumentOutT
from tests.conftest import key
from tests.factories import make_item, make_supplier, post_doc
from tests.helpers import admin_id, assert_problem

CAPS = "/api/v1/tenant/capabilities"
_DOC: TypeAdapter[DocumentOutT] = TypeAdapter(DocumentOut)


async def enable_locations(client: httpx.AsyncClient) -> None:
    r = await client.patch(CAPS, json={"on": ["locations"]}, headers=key())
    assert r.status_code == 200, r.text


async def receive_into(client: httpx.AsyncClient, item_id: UUID, qty: str, slot: str) -> None:
    """Post a receipt of `qty` cartons whose line puts the stock away into `slot` (W4)."""
    sup = await make_supplier(client)
    line = {"item_id": str(item_id), "qty": qty, "uom_code": "carton", "location_to_id": slot}
    r = await client.post(
        "/api/v1/receipts", json={"supplier_id": str(sup.id), "lines": [line]}, headers=key()
    )
    assert r.status_code == 201, r.text
    doc = _DOC.validate_python(r.json())
    r = await post_doc(client, doc)
    assert r.status_code == 200, r.text


async def default_location(client: httpx.AsyncClient) -> UUID:
    rows = (await client.get("/api/v1/locations")).json()["items"]
    return UUID(next(r["id"] for r in rows if r["is_default"]))


def rack(rid: str = "a-01", code: str = "A-01", bays: int = 2, levels: int = 2) -> dict[str, Any]:
    return {
        "id": rid,
        "code": code,
        "kind": "rack",
        "x": "8.5",
        "z": "6",
        "rot": 0,
        "bays": bays,
        "levels": levels,
        "zone_id": "z1",
    }


def plan(*racks: dict[str, Any], **over: Any) -> dict[str, Any]:
    body: dict[str, Any] = {
        "width": "40",
        "depth": "24",
        "zones": [
            {
                "id": "z1",
                "name": "אחסון",
                "color": "#4f7cac",
                "x": "10",
                "z": "6",
                "w": "20",
                "d": "10",
            }
        ],
        "racks": list(racks),
        "docks": [{"id": "d1", "label": "רמפה 1", "x": "6"}],
        "fixtures": [
            {"id": "p1", "kind": "pillar", "x": "10", "z": "12", "rot": 0, "locked": True},
            {"id": "o1", "kind": "office", "x": "36", "z": "3", "rot": 90, "label": "משרד"},
        ],
        "slot_capacity": "40",
    }
    body.update(over)
    return body


async def put(
    client: httpx.AsyncClient, wh: UUID, version: int, body: dict[str, Any], **kw: Any
) -> httpx.Response:
    return await client.put(
        f"/api/v1/warehouses/{wh}/layout",
        json={"version": version, "plan": body},
        headers=kw.get("headers") or key(),
    )


async def test_routes_need_the_locations_capability(client: httpx.AsyncClient) -> None:
    wh = await default_location(client)
    for r in (
        await client.get("/api/v1/warehouses"),
        await client.get(f"/api/v1/warehouses/{wh}/layout"),
        await put(client, wh, 0, plan(rack())),
        await client.get("/api/v1/stock/balances", params={"location_id": str(wh)}),
    ):
        body = assert_problem(r, 404, "capability.off")
        assert body["capability"] == "locations"


async def test_create_read_and_slots(
    client: httpx.AsyncClient, migrator_engine: AsyncEngine
) -> None:
    await enable_locations(client)
    wh = await default_location(client)
    assert_problem(await client.get(f"/api/v1/warehouses/{wh}/layout"), 404, "not_found")
    warehouses = (await client.get("/api/v1/warehouses")).json()["items"]
    assert [(w["location"]["id"], w["layout_version"]) for w in warehouses] == [(str(wh), None)]

    item = await make_item(client)
    r = await put(client, wh, 0, plan(rack(), assign={"a-01/2/1": str(item.id)}))
    assert r.status_code == 200, r.text
    out = r.json()
    assert out["version"] == 1
    assert out["updated_by"] == str(await admin_id(migrator_engine))
    assert out["plan"]["assign"] == {"a-01/2/1": str(item.id)}
    assert out["plan"]["fixtures"][0]["locked"] is True
    assert out["plan"]["fixtures"][1]["label"] == "משרד"
    assert out["plan"]["racks"][0]["x"] == "8.5"
    assert [s["key"] for s in out["slots"]] == ["a-01/1/1", "a-01/1/2", "a-01/2/1", "a-01/2/2"]
    assert out["slots"][2]["code"] == "A-01-2-01"

    children = (await client.get("/api/v1/locations", params={"parent_id": str(wh)})).json()[
        "items"
    ]
    assert {c["id"] for c in children} == {s["location_id"] for s in out["slots"]}
    assert all(c["kind"] == "internal" and c["is_active"] for c in children)

    got = await client.get(f"/api/v1/warehouses/{wh}/layout")
    assert got.status_code == 200 and got.json() == out
    warehouses = (await client.get("/api/v1/warehouses")).json()["items"]
    assert warehouses[0]["layout_version"] == 1


async def test_stale_version_conflicts(client: httpx.AsyncClient) -> None:
    await enable_locations(client)
    wh = await default_location(client)
    assert (await put(client, wh, 0, plan(rack()))).status_code == 200
    body = assert_problem(await put(client, wh, 0, plan(rack())), 409, "version.conflict")
    assert body["current_version"] == 1 and body["changed_by"] and body["changed_at"]
    assert (await put(client, wh, 1, plan(rack(bays=3)))).json()["version"] == 2
    body = assert_problem(await put(client, wh, 5, plan()), 409, "version.conflict")
    assert body["current_version"] == 2


async def test_shrink_retires_and_regrow_reactivates(client: httpx.AsyncClient) -> None:
    await enable_locations(client)
    wh = await default_location(client)
    first = (await put(client, wh, 0, plan(rack(bays=3)))).json()
    ids = {s["key"]: s["location_id"] for s in first["slots"]}
    shrunk = (await put(client, wh, 1, plan(rack(bays=1)))).json()
    assert [s["key"] for s in shrunk["slots"]] == ["a-01/1/1", "a-01/2/1"]
    retired = (
        await client.get(
            "/api/v1/locations", params={"parent_id": str(wh), "include_retired": "true"}
        )
    ).json()["items"]
    assert sum(1 for r in retired if not r["is_active"] and r["retired_at"]) == 4

    regrown = (await put(client, wh, 2, plan(rack(bays=3, code="A-9")))).json()
    assert {s["key"]: s["location_id"] for s in regrown["slots"]} == ids
    assert regrown["slots"][0]["code"] == "A-9-1-01"


async def test_removing_a_stocked_slot_is_refused(client: httpx.AsyncClient) -> None:
    await enable_locations(client)
    wh = await default_location(client)
    out = (await put(client, wh, 0, plan(rack()))).json()
    slot = out["slots"][0]["location_id"]
    item = await make_item(client)
    await receive_into(client, item.id, "2", slot)

    body = assert_problem(await put(client, wh, 1, plan()), 409, "location.not_empty")
    assert body["location_id"] == slot and body["item_ids"] == [str(item.id)]
    # Nothing changed: the slot is still active and the plan still at version 1.
    again = (await client.get(f"/api/v1/warehouses/{wh}/layout")).json()
    assert again["version"] == 1 and len(again["slots"]) == 4


async def test_invalid_plans(client: httpx.AsyncClient) -> None:
    await enable_locations(client)
    wh = await default_location(client)
    r = await put(client, wh, 0, plan(rack(), rack(code="A-02")))
    body = assert_problem(r, 422, "validation.failed")
    assert [e["loc"] for e in body["errors"]] == [
        ["body", "plan", "racks", 0, "id"],
        ["body", "plan", "racks", 1, "id"],
    ]
    missing = "0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a60"
    r = await put(client, wh, 0, plan(rack(), assign={"a-01/9/9": missing, "a-01/1/1": missing}))
    body = assert_problem(r, 422, "validation.failed")
    assert {(e["loc"][-1], e["code"]) for e in body["errors"]} == {
        ("a-01/9/9", "unknown"),
        ("a-01/1/1", "unknown"),
    }
    r = await put(client, wh, 0, {**plan(rack()), "colour": "red"})
    assert_problem(r, 422, "validation.failed")
    assert_problem(await client.get(f"/api/v1/warehouses/{wh}/layout"), 404, "not_found")


async def test_put_is_idempotent(client: httpx.AsyncClient) -> None:
    await enable_locations(client)
    wh = await default_location(client)
    headers = key()
    first = await put(client, wh, 0, plan(rack()), headers=headers)
    again = await put(client, wh, 0, plan(rack()), headers=headers)
    assert again.status_code == 200 and again.headers.get("Idempotency-Replayed") == "true"
    assert again.json() == first.json()
    assert_problem(await put(client, wh, 0, plan()), 409, "version.conflict")


async def test_only_active_internal_roots_are_warehouses(client: httpx.AsyncClient) -> None:
    await enable_locations(client)
    wh = await default_location(client)
    out = (await put(client, wh, 0, plan(rack()))).json()
    slot = out["slots"][0]["location_id"]
    body = assert_problem(await put(client, UUID(slot), 0, plan()), 422, "location.not_warehouse")
    assert body["detail"] == slot
    supplier_loc = next(
        r["id"]
        for r in (await client.get("/api/v1/locations")).json()["items"]
        if r["kind"] == "supplier"
    )
    assert_problem(
        await client.get(f"/api/v1/warehouses/{supplier_loc}/layout"),
        422,
        "location.not_warehouse",
    )
    unknown = "0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4aff"
    body = assert_problem(
        await client.get(f"/api/v1/warehouses/{unknown}/layout"), 404, "not_found"
    )
    assert body["detail"] == "location"

    second = await client.post("/api/v1/locations", json={"name": "מחסן צפון"}, headers=key())
    assert second.status_code == 201, second.text
    wh2 = second.json()["id"]
    r = await put(client, UUID(wh2), 0, plan(rack()))
    assert r.status_code == 200, r.text
    names = [w["location"]["id"] for w in (await client.get("/api/v1/warehouses")).json()["items"]]
    assert names[0] == str(wh) and wh2 in names


async def test_deleting_an_item_drops_its_assignments(client: httpx.AsyncClient) -> None:
    await enable_locations(client)
    wh = await default_location(client)
    item = await make_item(client)
    await put(client, wh, 0, plan(rack(), assign={"a-01/1/1": str(item.id)}))
    assert (await client.delete(f"/api/v1/items/{item.id}")).status_code == 204
    out = (await client.get(f"/api/v1/warehouses/{wh}/layout")).json()
    assert out["plan"]["assign"] == {}


async def test_tables_have_forced_rls(migrator_engine: AsyncEngine) -> None:
    tables = ["warehouse_layout", "slot_assignment"]
    async with migrator_engine.connect() as conn:
        rows = (
            (
                await conn.execute(
                    text(
                        "SELECT relrowsecurity AND relforcerowsecurity FROM pg_class"
                        " WHERE relkind = 'r' AND relname = ANY(:t)"
                    ),
                    {"t": tables},
                )
            )
            .scalars()
            .all()
        )
        policies = set(
            (
                await conn.execute(
                    text(
                        "SELECT tablename FROM pg_policies"
                        " WHERE policyname = 'tenant_isolation' AND tablename = ANY(:t)"
                    ),
                    {"t": tables},
                )
            ).scalars()
        )
    assert rows == [True, True] and policies == set(tables)


async def test_other_tenant_cannot_see_the_plan(
    client: httpx.AsyncClient, second_tenant_client: httpx.AsyncClient
) -> None:
    await enable_locations(client)
    wh = await default_location(client)
    assert (await put(client, wh, 0, plan(rack()))).status_code == 200
    await enable_locations(second_tenant_client)
    r = await second_tenant_client.get(f"/api/v1/warehouses/{wh}/layout")
    body = assert_problem(r, 404, "not_found")
    assert body["detail"] == "location"
