"""Adjustment reasons CRUD and default seeding (spec 5.4, 6.6; plan D15, D20, D22)."""

from __future__ import annotations

from collections.abc import Callable
from uuid import UUID

import httpx
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from app.modules.documents.service import AdjustmentReasonService
from app.platform.db import UnitOfWork
from app.platform.messages import DEFAULT_ADJUSTMENT_REASONS
from tests.conftest import SeededTenant, key
from tests.helpers import ANY_MESSAGES, assert_problem

UowFactory = Callable[[UUID | None], UnitOfWork]
URL = "/api/v1/adjustment-reasons"
DEFAULT_CODES = [
    ("shrinkage", False),
    ("damage", False),
    ("count_error", False),
    ("typing_error", False),
    ("samples", False),
    ("other", True),
]


async def test_reasons_seeded_in_order(client: httpx.AsyncClient) -> None:
    page = (await client.get(URL)).json()
    assert [(r["code"], r["requires_note"]) for r in page["items"]] == DEFAULT_CODES
    assert page["next_cursor"] is None
    assert all(r["is_active"] for r in page["items"])


async def test_reason_crud(client: httpx.AsyncClient) -> None:
    r = await client.post(URL, json={"code": "theft", "name_he": "גניבה", "sort": 7}, headers=key())
    assert r.status_code == 201 and r.headers["Location"] == f"{URL}/theft"
    assert r.json() == {
        "code": "theft",
        "name_he": "גניבה",
        "name_en": None,
        "requires_note": False,
        "is_active": True,
        "sort": 7,
    }
    r = await client.patch(
        f"{URL}/theft", json={"is_active": False, "name_en": "Theft"}, headers=key()
    )
    assert r.status_code == 200
    assert r.json()["is_active"] is False and r.json()["name_en"] == "Theft"
    assert (await client.delete(f"{URL}/theft")).status_code == 204
    codes = [x["code"] for x in (await client.get(URL)).json()["items"]]
    assert "theft" not in codes
    r = await client.post(URL, json={"code": "damage", "name_he": "x"}, headers=key())
    body = assert_problem(r, 422, "validation.failed")
    assert body["errors"][0] == {**ANY_MESSAGES, "loc": ["body", "code"], "code": "duplicate"}


async def test_invalid_code_is_422(client: httpx.AsyncClient) -> None:
    r = await client.post(URL, json={"code": "Bad Code", "name_he": "x"}, headers=key())
    assert assert_problem(r, 422, "validation.failed")["errors"][0]["loc"] == ["body", "code"]


async def test_patch_and_delete_unknown_code_are_404(client: httpx.AsyncClient) -> None:
    assert_problem(
        await client.patch(f"{URL}/nope", json={"sort": 1}, headers=key()), 404, "not_found"
    )
    assert_problem(await client.delete(f"{URL}/nope"), 404, "not_found")


async def test_patch_rejects_null_name_he(client: httpx.AsyncClient) -> None:
    r = await client.patch(f"{URL}/damage", json={"name_he": None}, headers=key())
    assert_problem(r, 422, "validation.failed")


async def test_post_is_idempotent(client: httpx.AsyncClient) -> None:
    k = key()
    body = {"code": "lost", "name_he": "אבד"}
    first = await client.post(URL, json=body, headers=k)
    again = await client.post(URL, json=body, headers=k)
    assert first.status_code == again.status_code == 201
    assert first.json() == again.json()


async def test_delete_reason_in_use_is_409(
    client: httpx.AsyncClient, migrator_engine: AsyncEngine, app_engine: AsyncEngine
) -> None:
    async with app_engine.connect() as conn:
        tid = (await conn.execute(text("SELECT tenant_id_by_slug('pplus')"))).scalar_one()
    async with migrator_engine.begin() as conn:
        await conn.execute(text("SELECT set_config('app.tenant_id', :t, true)"), {"t": str(tid)})
        await conn.execute(
            text(
                "INSERT INTO document (id, tenant_id, kind, status, partner_kind, occurred_at,"
                " source, reason_code, version, created_at, updated_at)"
                " VALUES (gen_random_uuid(), :t, 'adjustment', 'draft', 'none', now(),"
                " 'manual', 'damage', 1, now(), now())"
            ),
            {"t": tid},
        )
    r = await client.delete(f"{URL}/damage")
    assert_problem(r, 409, "adjustment_reason.in_use")
    codes = [x["code"] for x in (await client.get(URL)).json()["items"]]
    assert "damage" in codes


async def test_ensure_defaults_keeps_edits_and_recreates_deleted(
    client: httpx.AsyncClient, uow_factory: UowFactory, app_engine: AsyncEngine
) -> None:
    async with app_engine.connect() as conn:
        tid = (await conn.execute(text("SELECT tenant_id_by_slug('pplus')"))).scalar_one()
    r = await client.patch(
        f"{URL}/damage", json={"name_he": "נזק מעודכן", "is_active": False}, headers=key()
    )
    assert r.status_code == 200
    assert (await client.delete(f"{URL}/samples")).status_code == 204
    async with uow_factory(tid) as uow:
        await AdjustmentReasonService.ensure_defaults(uow, tid)
    async with uow_factory(tid) as uow:
        await AdjustmentReasonService.ensure_defaults(uow, tid)  # idempotent
    items = {x["code"]: x for x in (await client.get(URL)).json()["items"]}
    assert list(items) == [c for c, *_ in DEFAULT_ADJUSTMENT_REASONS]
    assert items["damage"]["name_he"] == "נזק מעודכן" and items["damage"]["is_active"] is False
    assert items["samples"]["is_active"] is True  # re-created from the defaults


async def test_ensure_defaults_on_tenant_without_reasons(
    uow_factory: UowFactory, seeded_tenant: SeededTenant
) -> None:
    tid = seeded_tenant.tenant_id
    async with uow_factory(tid) as uow:
        assert (await AdjustmentReasonService.list(uow)).items == []
        await AdjustmentReasonService.ensure_defaults(uow, tid)
    async with uow_factory(tid) as uow:
        page = await AdjustmentReasonService.list(uow)
        assert [r.code for r in page.items] == [c for c, *_ in DEFAULT_ADJUSTMENT_REASONS]
        other = await AdjustmentReasonService.get_active(uow, "other")
        assert other is not None and other.requires_note is True


async def test_malformed_code_path_is_422(client: httpx.AsyncClient) -> None:
    r = await client.patch(f"{URL}/Bad-Code", json={"sort": 1}, headers=key())
    assert assert_problem(r, 422, "validation.failed")["errors"][0]["loc"] == ["path", "code"]
    assert_problem(await client.delete(f"{URL}/Bad-Code"), 422, "validation.failed")


async def test_reasons_are_isolated_between_tenants(
    client: httpx.AsyncClient, second_tenant_client: httpx.AsyncClient
) -> None:
    r = await client.post(URL, json={"code": "theft", "name_he": "גניבה"}, headers=key())
    assert r.status_code == 201
    other = (await second_tenant_client.get(URL)).json()["items"]
    assert "theft" not in [x["code"] for x in other]
    assert len(other) == len(DEFAULT_CODES)
    assert_problem(
        await second_tenant_client.patch(f"{URL}/theft", json={"sort": 9}, headers=key()),
        404,
        "not_found",
    )
    assert_problem(await second_tenant_client.delete(f"{URL}/theft"), 404, "not_found")
    mine = {x["code"]: x for x in (await client.get(URL)).json()["items"]}
    assert mine["theft"]["sort"] == 0


async def test_get_active_ignores_inactive(
    client: httpx.AsyncClient, uow_factory: UowFactory, app_engine: AsyncEngine
) -> None:
    await client.patch(f"{URL}/samples", json={"is_active": False}, headers=key())
    async with app_engine.connect() as conn:
        tid = (await conn.execute(text("SELECT tenant_id_by_slug('pplus')"))).scalar_one()
    async with uow_factory(tid) as uow:
        assert await AdjustmentReasonService.get_active(uow, "samples") is None
        assert await AdjustmentReasonService.get_active(uow, "damage") is not None
