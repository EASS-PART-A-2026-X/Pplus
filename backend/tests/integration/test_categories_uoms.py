"""Categories and units of measure (spec 6.3, 8.3 test 1 a/b; plan D15, D20)."""

from __future__ import annotations

from collections.abc import Callable
from uuid import UUID

import httpx
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from app.platform.db import UnitOfWork
from tests.conftest import key
from tests.factories import make_category, make_uom
from tests.helpers import ANY_MESSAGES, assert_problem, audit_actions
from tests.integration.sql_helpers import insert_min_item

UowFactory = Callable[[UUID | None], UnitOfWork]


async def _tenant_id(app_engine: AsyncEngine) -> UUID:
    async with app_engine.connect() as conn:
        found = (await conn.execute(text("SELECT tenant_id_by_slug('pplus')"))).scalar_one()
    assert isinstance(found, UUID)
    return found


async def test_crud_categories(client: httpx.AsyncClient) -> None:
    r = await client.post(
        "/api/v1/categories",
        json={"slug": "trash-bags", "name_he": "שקיות אשפה", "sort": 1},
        headers=key(),
    )
    assert r.status_code == 201
    cid = r.json()["id"]
    assert r.headers["Location"] == f"/api/v1/categories/{cid}"
    assert (await client.get(f"/api/v1/categories/{cid}")).json()["name_he"] == "שקיות אשפה"
    r = await client.patch(
        f"/api/v1/categories/{cid}", json={"name_en": "Trash bags"}, headers=key()
    )
    assert r.status_code == 200 and r.json()["name_en"] == "Trash bags"
    assert (await client.delete(f"/api/v1/categories/{cid}")).status_code == 204
    assert_problem(await client.get(f"/api/v1/categories/{cid}"), 404, "not_found")
    r = await client.post(
        "/api/v1/categories", json={"slug": "Bad Slug!", "name_he": "x"}, headers=key()
    )
    assert assert_problem(r, 422, "validation.failed")["errors"][0]["loc"] == ["body", "slug"]


async def test_crud_uoms(client: httpx.AsyncClient) -> None:
    r = await client.post(
        "/api/v1/uoms", json={"code": "box", "name_he": "קופסה", "precision": 0}, headers=key()
    )
    assert r.status_code == 201 and r.headers["Location"] == "/api/v1/uoms/box"
    r = await client.patch("/api/v1/uoms/box", json={"precision": 2}, headers=key())
    assert r.json()["precision"] == 2
    assert (await client.get("/api/v1/uoms/box")).json()["precision"] == 2
    assert (await client.delete("/api/v1/uoms/box")).status_code == 204
    assert_problem(await client.get("/api/v1/uoms/box"), 404, "not_found")
    r = await client.post("/api/v1/uoms", json={"code": "Box", "name_he": "x"}, headers=key())
    assert assert_problem(r, 422, "validation.failed")["errors"][0]["loc"] == ["body", "code"]


async def test_categories_sorted_by_sort_then_name(client: httpx.AsyncClient) -> None:
    await make_category(client, slug="b", name_he="ב", sort=2)
    await make_category(client, slug="a", name_he="א", sort=1)
    page = (await client.get("/api/v1/categories")).json()
    assert [c["slug"] for c in page["items"]] == ["a", "b"]
    assert page["next_cursor"] is None


async def test_duplicate_slug_is_422_duplicate(client: httpx.AsyncClient) -> None:
    await make_category(client, slug="dup")
    r = await client.post("/api/v1/categories", json={"slug": "dup", "name_he": "x"}, headers=key())
    body = assert_problem(r, 422, "validation.failed")
    assert body["errors"][0] == {**ANY_MESSAGES, "loc": ["body", "slug"], "code": "duplicate"}


async def test_duplicate_slug_on_patch_is_422_duplicate(client: httpx.AsyncClient) -> None:
    await make_category(client, slug="one")
    two = await make_category(client, slug="two")
    r = await client.patch(f"/api/v1/categories/{two.id}", json={"slug": "one"}, headers=key())
    body = assert_problem(r, 422, "validation.failed")
    assert body["errors"][0]["loc"] == ["body", "slug"] and body["errors"][0]["code"] == "duplicate"


async def test_duplicate_uom_code_is_422_duplicate(client: httpx.AsyncClient) -> None:
    await make_uom(client, code="box")
    r = await client.post("/api/v1/uoms", json={"code": "box", "name_he": "x"}, headers=key())
    body = assert_problem(r, 422, "validation.failed")
    assert body["errors"][0] == {**ANY_MESSAGES, "loc": ["body", "code"], "code": "duplicate"}


async def test_patch_code_on_uom_is_rejected(client: httpx.AsyncClient) -> None:
    r = await client.patch("/api/v1/uoms/unit", json={"code": "piece"}, headers=key())
    assert_problem(r, 422, "validation.failed")


async def test_patch_null_for_required_field_is_rejected(client: httpx.AsyncClient) -> None:
    c = await make_category(client, slug="nn")
    r = await client.patch(f"/api/v1/categories/{c.id}", json={"name_he": None}, headers=key())
    assert assert_problem(r, 422, "validation.failed")["errors"][0]["loc"] == ["body", "name_he"]
    r = await client.patch(f"/api/v1/categories/{c.id}", json={"name_en": None}, headers=key())
    assert r.status_code == 200


async def test_invalid_uuid_in_path_is_400(client: httpx.AsyncClient) -> None:
    assert_problem(await client.get("/api/v1/categories/not-a-uuid"), 400, "request.malformed")


async def test_category_create_requires_key(client: httpx.AsyncClient) -> None:
    r = await client.post("/api/v1/categories", json={"slug": "k", "name_he": "k"})
    assert_problem(r, 428, "idempotency.required")


async def test_create_replays_with_same_key(client: httpx.AsyncClient) -> None:
    headers = key()
    body = {"slug": "once", "name_he": "פעם"}
    first = await client.post("/api/v1/categories", json=body, headers=headers)
    second = await client.post("/api/v1/categories", json=body, headers=headers)
    assert first.status_code == second.status_code == 201
    assert second.headers["Idempotency-Replayed"] == "true"
    assert second.json() == first.json()
    assert len((await client.get("/api/v1/categories")).json()["items"]) == 1


async def test_category_changes_are_audited(
    client: httpx.AsyncClient, migrator_engine: AsyncEngine
) -> None:
    c = await make_category(client, slug="aud")
    await client.patch(f"/api/v1/categories/{c.id}", json={"sort": 5}, headers=key())
    assert await audit_actions(migrator_engine, "category", c.id) == ["create", "update"]
    await client.delete(f"/api/v1/categories/{c.id}")
    assert await audit_actions(migrator_engine, "category", c.id) == ["create", "update", "delete"]


async def test_uom_changes_are_audited(
    client: httpx.AsyncClient, app_engine: AsyncEngine, uow_factory: UowFactory
) -> None:
    await make_uom(client, code="aud")
    await client.patch("/api/v1/uoms/aud", json={"is_weight": True}, headers=key())
    async with uow_factory(await _tenant_id(app_engine)) as uow:
        rows = (
            await uow.session.execute(
                text("SELECT action FROM audit_log WHERE entity = 'uom' ORDER BY at, id")
            )
        ).scalars()
        assert list(rows) == ["create", "update"]


async def test_category_in_use_is_409(
    client: httpx.AsyncClient, app_engine: AsyncEngine, uow_factory: UowFactory
) -> None:
    cat = await make_category(client, slug="general")
    await make_uom(client, code="unit")
    async with uow_factory(await _tenant_id(app_engine)) as uow:
        await insert_min_item(uow, sku="S1")
    assert_problem(await client.delete(f"/api/v1/categories/{cat.id}"), 409, "category.in_use")
    assert (await client.get(f"/api/v1/categories/{cat.id}")).status_code == 200


async def test_uom_in_use_is_409(
    client: httpx.AsyncClient, app_engine: AsyncEngine, uow_factory: UowFactory
) -> None:
    await make_category(client, slug="general")
    await make_uom(client, code="unit")
    async with uow_factory(await _tenant_id(app_engine)) as uow:
        await insert_min_item(uow, sku="S1")
    assert_problem(await client.delete("/api/v1/uoms/unit"), 409, "uom.in_use")
    assert (await client.get("/api/v1/uoms/unit")).status_code == 200


async def test_other_tenant_cannot_see_category_or_uom(
    client: httpx.AsyncClient, second_tenant_client: httpx.AsyncClient
) -> None:
    c = await make_category(client, slug="mine")
    await make_uom(client, code="mine")
    assert_problem(await second_tenant_client.get(f"/api/v1/categories/{c.id}"), 404, "not_found")
    assert_problem(await second_tenant_client.get("/api/v1/uoms/mine"), 404, "not_found")
    assert_problem(
        await second_tenant_client.delete(f"/api/v1/categories/{c.id}"), 404, "not_found"
    )
    assert (await second_tenant_client.get("/api/v1/categories")).json()["items"] == []
    # the same natural key is free in the other tenant
    await make_category(second_tenant_client, slug="mine")


async def test_keyed_routes_document_response_schemas(client: httpx.AsyncClient) -> None:
    spec = (await client.get("/api/v1/openapi.json")).json()
    post = spec["paths"]["/api/v1/categories"]["post"]["responses"]["201"]
    ref = post["content"]["application/json"]["schema"]["$ref"]
    assert ref.endswith("/CategoryOut")
    patch = spec["paths"]["/api/v1/uoms/{code}"]["patch"]["responses"]["200"]
    assert patch["content"]["application/json"]["schema"]["$ref"].endswith("/UomOut")


async def test_uppercase_uom_code_in_path_is_422(client: httpx.AsyncClient) -> None:
    assert_problem(await client.get("/api/v1/uoms/Box"), 422, "validation.failed")
    assert_problem(await client.delete("/api/v1/uoms/Box"), 422, "validation.failed")
