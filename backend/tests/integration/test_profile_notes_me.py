"""Phase B1: `GET /me`, the tenant business profile and partner notes (backlog UX1, D2, D3)."""

from __future__ import annotations

from collections.abc import Callable
from uuid import UUID

import httpx
from sqlalchemy import text

from app.platform.db import UnitOfWork
from tests.conftest import key
from tests.factories import make_customer, make_supplier
from tests.helpers import assert_problem

UowFactory = Callable[[UUID | None], UnitOfWork]

# ---- GET /me ------------------------------------------------------------------------


async def test_me_is_the_dev_user_in_the_seed_tenant(client: httpx.AsyncClient) -> None:
    r = await client.get("/api/v1/me")
    assert r.status_code == 200, r.text
    me = r.json()
    assert me["email"] == "admin@pplus.local"
    assert me["display_name"] == "Admin"
    assert me["role"] in {"owner", "admin"}
    assert me["tenant"]["slug"] == "pplus"
    assert me["tenant"]["name_he"]


# ---- /tenant/profile ----------------------------------------------------------------


async def test_profile_read_update_clear_and_audit(
    client: httpx.AsyncClient, uow_factory: UowFactory
) -> None:
    before = (await client.get("/api/v1/tenant/profile")).json()
    assert set(before) == {"name_he", "name_en", "tax_id", "address"}

    body = {"tax_id": "500250006", "address": "רחוב התעשייה 12, חולון"}
    r = await client.patch("/api/v1/tenant/profile", json=body, headers=key())
    assert r.status_code == 200, r.text
    assert r.json() == {**before, **body}
    assert (await client.get("/api/v1/tenant/profile")).json()["tax_id"] == "500250006"

    # null clears an optional field; an omitted field is unchanged.
    r = await client.patch("/api/v1/tenant/profile", json={"address": None}, headers=key())
    assert r.json()["address"] is None
    assert r.json()["tax_id"] == "500250006"

    me = (await client.get("/api/v1/me")).json()
    async with uow_factory(UUID(me["tenant"]["id"])) as uow:
        sql = "SELECT action, diff FROM audit_log WHERE entity = 'tenant' ORDER BY at, id"
        rows = (await uow.session.execute(text(sql))).all()
    profile_rows = [r for r in rows if r[0] == "update"]
    assert [sorted(r[1]) for r in profile_rows] == [["address", "tax_id"], ["address"]]


async def test_profile_validation(client: httpx.AsyncClient) -> None:
    r = await client.patch("/api/v1/tenant/profile", json={"tax_id": "123456789"}, headers=key())
    assert assert_problem(r, 422, "validation.failed")["errors"][0]["loc"] == ["body", "tax_id"]
    r = await client.patch("/api/v1/tenant/profile", json={"name_he": None}, headers=key())
    assert_problem(r, 422, "validation.failed")
    r = await client.patch("/api/v1/tenant/profile", json={"address": "x" * 301}, headers=key())
    assert_problem(r, 422, "validation.failed")
    r = await client.patch("/api/v1/tenant/profile", json={"color": "red"}, headers=key())
    assert_problem(r, 422, "validation.failed")


async def test_profile_patch_needs_idempotency_key(client: httpx.AsyncClient) -> None:
    r = await client.patch("/api/v1/tenant/profile", json={"address": "חולון"})
    assert_problem(r, 428, "idempotency.required")


# ---- partner notes ------------------------------------------------------------------


async def test_customer_notes_add_list_delete(client: httpx.AsyncClient) -> None:
    c = await make_customer(client)
    url = f"/api/v1/customers/{c.id}/notes"
    assert (await client.get(url)).json() == {"items": [], "next_cursor": None}

    first = await client.post(url, json={"body": "  מעדיפים משלוח בימי ראשון  "}, headers=key())
    assert first.status_code == 201, first.text
    assert first.json()["body"] == "מעדיפים משלוח בימי ראשון"
    assert first.json()["author_name"] == "Admin"
    second = await client.post(url, json={"body": "לשאול על הזמנה לחורף"}, headers=key())

    notes = (await client.get(url)).json()["items"]
    assert [n["id"] for n in notes] == [second.json()["id"], first.json()["id"]]  # newest first

    # Paging: one per page, the cursor leads to the older one.
    page1 = (await client.get(url, params={"limit": 1})).json()
    assert [n["id"] for n in page1["items"]] == [second.json()["id"]]
    page2 = (await client.get(url, params={"limit": 1, "cursor": page1["next_cursor"]})).json()
    assert [n["id"] for n in page2["items"]] == [first.json()["id"]]
    assert page2["next_cursor"] is None

    assert (await client.delete(f"{url}/{first.json()['id']}")).status_code == 204
    assert [n["id"] for n in (await client.get(url)).json()["items"]] == [second.json()["id"]]
    assert_problem(await client.delete(f"{url}/{first.json()['id']}"), 404, "not_found")


async def test_supplier_notes_and_ownership(client: httpx.AsyncClient) -> None:
    s = await make_supplier(client)
    c = await make_customer(client)
    note = await client.post(
        f"/api/v1/suppliers/{s.id}/notes", json={"body": "מינימום 20 קרטונים"}, headers=key()
    )
    assert note.status_code == 201, note.text
    nid = note.json()["id"]
    # The note belongs to the supplier: not reachable through a customer, and not listed there.
    assert_problem(await client.delete(f"/api/v1/customers/{c.id}/notes/{nid}"), 404, "not_found")
    assert (await client.get(f"/api/v1/customers/{c.id}/notes")).json()["items"] == []
    assert len((await client.get(f"/api/v1/suppliers/{s.id}/notes")).json()["items"]) == 1


async def test_notes_validation_and_missing_partner(client: httpx.AsyncClient) -> None:
    c = await make_customer(client)
    url = f"/api/v1/customers/{c.id}/notes"
    r = await client.post(url, json={"body": "   "}, headers=key())
    assert assert_problem(r, 422, "validation.failed")["errors"][0]["loc"] == ["body", "body"]
    assert_problem(
        await client.post(url, json={"body": "x" * 2001}, headers=key()), 422, "validation.failed"
    )
    assert_problem(await client.post(url, json={"body": "x"}), 428, "idempotency.required")
    missing = "00000000-0000-7000-8000-000000000000"
    assert_problem(await client.get(f"/api/v1/customers/{missing}/notes"), 404, "not_found")
    r = await client.post(f"/api/v1/suppliers/{missing}/notes", json={"body": "x"}, headers=key())
    assert_problem(r, 404, "not_found")


async def test_notes_go_with_their_customer(client: httpx.AsyncClient) -> None:
    c = await make_customer(client)
    await client.post(f"/api/v1/customers/{c.id}/notes", json={"body": "x"}, headers=key())
    assert (await client.delete(f"/api/v1/customers/{c.id}")).status_code == 204


async def test_second_tenant_cannot_see_notes(
    client: httpx.AsyncClient, second_tenant_client: httpx.AsyncClient
) -> None:
    c = await make_customer(client)
    r = await client.post(f"/api/v1/customers/{c.id}/notes", json={"body": "סודי"}, headers=key())
    nid = r.json()["id"]
    assert_problem(
        await second_tenant_client.get(f"/api/v1/customers/{c.id}/notes"), 404, "not_found"
    )
    r2 = await second_tenant_client.delete(f"/api/v1/customers/{c.id}/notes/{nid}")
    assert_problem(r2, 404, "not_found")
    assert len((await client.get(f"/api/v1/customers/{c.id}/notes")).json()["items"]) == 1
