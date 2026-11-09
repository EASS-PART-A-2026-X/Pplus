"""Default locations per tenant and `GET /locations` (spec 5.5, 6.6; plan D20, D22)."""

from __future__ import annotations

from collections.abc import Callable
from uuid import UUID

import httpx
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from app.modules.ledger.service import LocationService
from app.modules.tenant.service import TenantService
from app.platform.db import UnitOfWork
from app.platform.messages import DEFAULT_LOCATIONS
from app.seed.loader import DATA_DIR, load_with_engine, read_tenant_file

UowFactory = Callable[[UUID | None], UnitOfWork]


async def test_get_locations_lists_default_and_system(client: httpx.AsyncClient) -> None:
    page = (await client.get("/api/v1/locations")).json()
    assert page["next_cursor"] is None
    assert [(i["kind"], i["name"], i["is_default"], i["is_system"]) for i in page["items"]] == [
        ("internal", "מחסן ראשי", True, False),
        ("adjustment", "התאמות", False, True),
        ("customer", "לקוחות", False, True),
        ("supplier", "ספקים", False, True),
    ]
    assert all(i["parent_id"] is None for i in page["items"])


async def test_locations_are_tenant_scoped(
    client: httpx.AsyncClient, second_tenant_client: httpx.AsyncClient
) -> None:
    mine = {i["id"] for i in (await client.get("/api/v1/locations")).json()["items"]}
    theirs = {
        i["id"] for i in (await second_tenant_client.get("/api/v1/locations")).json()["items"]
    }
    assert len(mine) == len(theirs) == 4
    assert mine.isdisjoint(theirs)


async def test_every_tenant_has_exactly_one_default_internal_location(
    client: httpx.AsyncClient,
    second_tenant_client: httpx.AsyncClient,
    migrator_engine: AsyncEngine,
) -> None:
    async with migrator_engine.begin() as conn:
        rows = (
            await conn.execute(
                text(
                    "SELECT t.id, count(l.id) AS n FROM tenant t LEFT JOIN location l "
                    "ON l.tenant_id = t.id AND l.is_default AND l.kind = 'internal' "
                    "GROUP BY t.id"
                )
            )
        ).all()
    assert len(rows) == 2
    assert all(r.n == 1 for r in rows)


async def test_ensure_defaults_is_idempotent(
    app_engine: AsyncEngine, migrator_engine: AsyncEngine, uow_factory: UowFactory
) -> None:
    await load_with_engine(app_engine, DATA_DIR, only={"tenant"})
    await load_with_engine(app_engine, DATA_DIR, only={"tenant"})
    async with migrator_engine.begin() as conn:
        n = (await conn.execute(text("SELECT count(*) FROM location"))).scalar_one()
    assert n == len(DEFAULT_LOCATIONS) == 4

    spec = read_tenant_file(DATA_DIR).tenant
    async with uow_factory(None) as uow:
        tenant_id = await TenantService.id_by_slug(uow, spec.slug)
    assert tenant_id is not None
    async with uow_factory(tenant_id) as uow:
        await LocationService.ensure_defaults(uow, tenant_id)
        assert len((await LocationService.list(uow)).items) == 4


async def test_index_resolves_well_known_locations(
    app_engine: AsyncEngine, uow_factory: UowFactory
) -> None:
    await load_with_engine(app_engine, DATA_DIR, only={"tenant"})
    spec = read_tenant_file(DATA_DIR).tenant
    async with uow_factory(None) as uow:
        tenant_id = await TenantService.id_by_slug(uow, spec.slug)
    async with uow_factory(tenant_id) as uow:
        index = await LocationService.index(uow)
    assert index.kind_of[index.default_internal] == "internal"
    assert index.kind_of[index.supplier] == "supplier"
    assert index.kind_of[index.customer] == "customer"
    assert index.kind_of[index.adjustment] == "adjustment"
    assert len(index.kind_of) == 4
