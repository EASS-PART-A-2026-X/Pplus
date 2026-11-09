"""Customers and suppliers CRUD (spec 6.4, 8.3 test 1 d/e; plan D15, D16, D20)."""

from __future__ import annotations

from collections.abc import Callable
from uuid import UUID

import httpx
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from app.platform.db import UnitOfWork
from tests.conftest import key
from tests.factories import make_customer, make_supplier
from tests.helpers import assert_problem, audit_actions
from tests.integration.sql_helpers import insert_document

UowFactory = Callable[[UUID | None], UnitOfWork]

HOLON = {
    "name": "עיריית חולון",
    "kind": "municipality",
    "payment_terms": "net60",
    "addresses": [{"street": "דרך ירושלים 58", "city": "חולון"}],
    "contacts": [{"name": "רכש", "phone": "03-5027777"}],
}


async def _tenant_id(app_engine: AsyncEngine) -> UUID:
    async with app_engine.connect() as conn:
        found = (await conn.execute(text("SELECT tenant_id_by_slug('pplus')"))).scalar_one()
    assert isinstance(found, UUID)
    return found


async def test_crud_customers(client: httpx.AsyncClient) -> None:
    r = await client.post("/api/v1/customers", json=HOLON, headers=key())
    assert r.status_code == 201
    cid = r.json()["id"]
    assert r.headers["Location"] == f"/api/v1/customers/{cid}"
    assert (await client.get(f"/api/v1/customers/{cid}")).json()["addresses"][0]["city"] == "חולון"
    r = await client.patch(f"/api/v1/customers/{cid}", json={"tax_id": "500250006"}, headers=key())
    assert r.status_code == 200 and r.json()["tax_id"] == "500250006"
    assert (await client.delete(f"/api/v1/customers/{cid}")).status_code == 204
    assert_problem(await client.get(f"/api/v1/customers/{cid}"), 404, "not_found")
    r = await client.post("/api/v1/customers", json={**HOLON, "tax_id": "123456789"}, headers=key())
    assert assert_problem(r, 422, "validation.failed")["errors"][0]["loc"] == ["body", "tax_id"]


async def test_crud_suppliers(client: httpx.AsyncClient) -> None:
    r = await client.post(
        "/api/v1/suppliers", json={"name": "פלסטופק", "lead_time_days": 7}, headers=key()
    )
    assert r.status_code == 201
    sid = r.json()["id"]
    assert r.headers["Location"] == f"/api/v1/suppliers/{sid}"
    r = await client.patch(f"/api/v1/suppliers/{sid}", json={"lead_time_days": 10}, headers=key())
    assert r.json()["lead_time_days"] == 10
    assert (await client.delete(f"/api/v1/suppliers/{sid}")).status_code == 204
    assert_problem(await client.get(f"/api/v1/suppliers/{sid}"), 404, "not_found")
    r = await client.post(
        "/api/v1/suppliers", json={"name": "x", "lead_time_days": -1}, headers=key()
    )
    errors = assert_problem(r, 422, "validation.failed")["errors"]
    assert errors[0]["loc"] == ["body", "lead_time_days"]


def _names(r: httpx.Response) -> list[str]:
    return [c["name"] for c in r.json()["items"]]


async def test_customer_filters(client: httpx.AsyncClient) -> None:
    await make_customer(client, name="עיריית חולון", kind="municipality")
    await make_customer(client, name="בית חולים וולפסון", kind="healthcare", is_active=False)
    r = await client.get("/api/v1/customers", params={"kind": "healthcare"})
    assert _names(r) == ["בית חולים וולפסון"]
    assert _names(await client.get("/api/v1/customers", params={"q": "חולון"})) == ["עיריית חולון"]
    r = await client.get("/api/v1/customers", params={"is_active": "true"})
    assert _names(r) == ["עיריית חולון"]


async def test_supplier_filters_and_like_escaping(client: httpx.AsyncClient) -> None:
    await make_supplier(client, name="פלסטופק")
    await make_supplier(client, name="100% פלסטיק", is_active=False)
    r = await client.get("/api/v1/suppliers", params={"q": "100%"})
    assert _names(r) == ["100% פלסטיק"]
    r = await client.get("/api/v1/suppliers", params={"q": "%"})
    assert _names(r) == ["100% פלסטיק"]
    r = await client.get("/api/v1/suppliers", params={"is_active": "true"})
    assert _names(r) == ["פלסטופק"]


async def test_customers_paginate_ascending_by_id(client: httpx.AsyncClient) -> None:
    made = [await make_customer(client, name=f"c{i}") for i in range(3)]
    r = await client.get("/api/v1/customers", params={"limit": 2})
    assert r.status_code == 200, r.text
    first = r.json()
    assert [c["id"] for c in first["items"]] == [str(made[0].id), str(made[1].id)]
    assert first["next_cursor"]
    second = (
        await client.get("/api/v1/customers", params={"limit": 2, "cursor": first["next_cursor"]})
    ).json()
    assert [c["id"] for c in second["items"]] == [str(made[2].id)]
    assert second["next_cursor"] is None
    r = await client.get("/api/v1/customers", params={"cursor": "!!"})
    assert_problem(r, 400, "request.malformed")


async def test_suppliers_paginate(client: httpx.AsyncClient) -> None:
    made = [await make_supplier(client, name=f"s{i}") for i in range(3)]
    first = (await client.get("/api/v1/suppliers", params={"limit": 2})).json()
    assert len(first["items"]) == 2 and first["next_cursor"]
    second = (
        await client.get("/api/v1/suppliers", params={"limit": 2, "cursor": first["next_cursor"]})
    ).json()
    assert [s["id"] for s in second["items"]] == [str(made[2].id)]


async def test_address_and_contact_rules_enforced(client: httpx.AsyncClient) -> None:
    two_defaults = [
        {"street": "a", "city": "b", "is_default": True},
        {"street": "c", "city": "d", "is_default": True},
    ]
    r = await client.post(
        "/api/v1/customers", json={**HOLON, "addresses": two_defaults}, headers=key()
    )
    errors = assert_problem(r, 422, "validation.failed")["errors"]
    assert errors[0]["loc"][:2] == ["body", "addresses"]
    too_many = [{"name": f"n{i}"} for i in range(21)]
    r = await client.post(
        "/api/v1/suppliers", json={"name": "x", "contacts": too_many}, headers=key()
    )
    errors = assert_problem(r, 422, "validation.failed")["errors"]
    assert errors[0]["loc"][:2] == ["body", "contacts"]


async def test_patch_null_rules(client: httpx.AsyncClient) -> None:
    c = await make_customer(client, tax_id="500250006", payment_terms="net30")
    r = await client.patch(f"/api/v1/customers/{c.id}", json={"name": None}, headers=key())
    assert assert_problem(r, 422, "validation.failed")["errors"][0]["loc"] == ["body", "name"]
    r = await client.patch(
        f"/api/v1/customers/{c.id}", json={"tax_id": None, "payment_terms": None}, headers=key()
    )
    assert r.status_code == 200
    assert r.json()["tax_id"] is None and r.json()["payment_terms"] is None


async def test_customer_in_use_is_409(
    client: httpx.AsyncClient, app_engine: AsyncEngine, uow_factory: UowFactory
) -> None:
    c = await make_customer(client)
    async with uow_factory(await _tenant_id(app_engine)) as uow:
        await insert_document(uow, kind="shipment", partner_kind="customer", partner_id=c.id)
    assert_problem(await client.delete(f"/api/v1/customers/{c.id}"), 409, "customer.in_use")
    assert (await client.get(f"/api/v1/customers/{c.id}")).status_code == 200


async def test_supplier_in_use_is_409(
    client: httpx.AsyncClient, app_engine: AsyncEngine, uow_factory: UowFactory
) -> None:
    s = await make_supplier(client)
    async with uow_factory(await _tenant_id(app_engine)) as uow:
        await insert_document(uow, kind="receipt", partner_kind="supplier", partner_id=s.id)
    assert_problem(await client.delete(f"/api/v1/suppliers/{s.id}"), 409, "supplier.in_use")
    assert (await client.get(f"/api/v1/suppliers/{s.id}")).status_code == 200


async def test_partner_changes_are_audited(
    client: httpx.AsyncClient, migrator_engine: AsyncEngine
) -> None:
    c = await make_customer(client)
    await client.patch(f"/api/v1/customers/{c.id}", json={"name": "חדש"}, headers=key())
    await client.patch(f"/api/v1/customers/{c.id}", json={"name": "חדש"}, headers=key())
    await client.delete(f"/api/v1/customers/{c.id}")
    assert await audit_actions(migrator_engine, "customer", c.id) == ["create", "update", "delete"]
    s = await make_supplier(client)
    await client.patch(f"/api/v1/suppliers/{s.id}", json={"lead_time_days": 3}, headers=key())
    assert await audit_actions(migrator_engine, "supplier", s.id) == ["create", "update"]


async def test_other_tenant_cannot_see_partners(
    client: httpx.AsyncClient, second_tenant_client: httpx.AsyncClient
) -> None:
    c = await make_customer(client)
    s = await make_supplier(client)
    assert_problem(await second_tenant_client.get(f"/api/v1/customers/{c.id}"), 404, "not_found")
    r = await second_tenant_client.delete(f"/api/v1/suppliers/{s.id}")
    assert_problem(r, 404, "not_found")
    assert (await second_tenant_client.get("/api/v1/customers")).json()["items"] == []


async def test_create_requires_key_and_replays(client: httpx.AsyncClient) -> None:
    r = await client.post("/api/v1/suppliers", json={"name": "k"})
    assert_problem(r, 428, "idempotency.required")
    headers = key()
    a = await client.post("/api/v1/suppliers", json={"name": "once"}, headers=headers)
    b = await client.post("/api/v1/suppliers", json={"name": "once"}, headers=headers)
    assert a.status_code == b.status_code == 201 and b.json() == a.json()
    assert len((await client.get("/api/v1/suppliers")).json()["items"]) == 1
