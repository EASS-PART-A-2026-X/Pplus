from __future__ import annotations

from collections.abc import Callable
from uuid import UUID

import pytest
from sqlalchemy import func, select, text
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncEngine

from app.modules.identity.models import User
from app.modules.tenant.models import Tenant
from app.modules.tenant.rules import Rules
from app.modules.tenant.schemas import BusinessHours
from app.platform.db import UnitOfWork
from app.platform.ids import uuid7
from tests.conftest import SeededTenant

UowFactory = Callable[[UUID | None], UnitOfWork]
_SET_TENANT = text("SELECT set_config('app.tenant_id', :tid, true)")
_COUNT_USERS = text('SELECT count(*) FROM "user"')


async def test_query_outside_uow_returns_zero_rows(
    app_engine: AsyncEngine, seeded_tenant: SeededTenant
) -> None:
    async with app_engine.connect() as c:
        assert (await c.execute(_COUNT_USERS)).scalar_one() == 0
        assert (await c.execute(text("SELECT count(*) FROM tenant"))).scalar_one() == 0


async def test_tenant_setting_does_not_leak_across_transactions(
    app_engine: AsyncEngine, seeded_tenant: SeededTenant
) -> None:
    async with app_engine.connect() as c:
        async with c.begin():
            await c.execute(_SET_TENANT, {"tid": str(seeded_tenant.tenant_id)})
            assert (await c.execute(_COUNT_USERS)).scalar_one() == 1
        # Same physical connection, new transaction, no set_config: nothing is visible.
        async with c.begin():
            # The setting reverts to '' (not NULL): the policies' NULLIF is what turns
            # this into "no tenant" instead of an invalid-uuid error.
            setting = text("SELECT current_setting('app.tenant_id', true)")
            assert (await c.execute(setting)).scalar_one() == ""
            assert (await c.execute(_COUNT_USERS)).scalar_one() == 0
            assert (await c.execute(text("SELECT count(*) FROM tenant"))).scalar_one() == 0


async def test_uow_sees_only_its_tenant(
    uow_factory: UowFactory, seeded_tenant: SeededTenant
) -> None:
    async with uow_factory(seeded_tenant.tenant_id) as uow:
        users = (await uow.session.scalars(select(User))).all()
        tenants = (await uow.session.scalars(select(Tenant))).all()
    assert [u.id for u in users] == [seeded_tenant.user_id]
    assert [t.slug for t in tenants] == [seeded_tenant.slug]

    async with uow_factory(uuid7()) as uow:
        assert (await uow.session.scalar(select(func.count()).select_from(User))) == 0


async def test_with_check_rejects_cross_tenant_insert(
    uow_factory: UowFactory, seeded_tenant: SeededTenant
) -> None:
    with pytest.raises(DBAPIError, match="row-level security"):
        async with uow_factory(uuid7()) as uow:
            uow.session.add(
                User(
                    tenant_id=seeded_tenant.tenant_id,
                    email="intruder@example.com",
                    display_name="Intruder",
                    role="admin",
                )
            )
            await uow.session.flush()


async def test_app_role_creates_tenant_after_binding_its_id(uow_factory: UowFactory) -> None:
    tid = uuid7()
    async with uow_factory(tid) as uow:
        uow.session.add(
            Tenant(
                id=tid,
                slug="new-co",
                name_he="New",
                profile="business",
                rules=Rules(),
                business_hours=BusinessHours(),
                terminology={},
            )
        )
        await uow.session.flush()  # no ORM relationship, so flush the parent first
        uow.session.add(
            User(tenant_id=tid, email="Owner@New.Example", display_name="Owner", role="owner")
        )
    async with uow_factory(tid) as uow:
        # The email column is citext, so a differently-cased lookup still matches.
        found = await uow.session.scalar(select(User).where(User.email == "owner@new.example"))
        tenant = await uow.session.get(Tenant, tid)
    assert found is not None
    assert tenant is not None
    assert tenant.capabilities_on == []


async def test_tenant_id_by_slug_resolves_without_tenant_setting(
    app_engine: AsyncEngine, seeded_tenant: SeededTenant
) -> None:
    async with app_engine.connect() as c:
        found = (
            await c.execute(text("SELECT tenant_id_by_slug(:s)"), {"s": seeded_tenant.slug})
        ).scalar_one()
        missing = (await c.execute(text("SELECT tenant_id_by_slug('nope')"))).scalar_one()
    assert found == seeded_tenant.tenant_id
    assert missing is None


async def test_updated_at_trigger_moves_forward(
    migrator_engine: AsyncEngine, seeded_tenant: SeededTenant
) -> None:
    async with migrator_engine.begin() as c:
        await c.execute(_SET_TENANT, {"tid": str(seeded_tenant.tenant_id)})
        await c.execute(
            text(
                "UPDATE tenant SET created_at = now() - interval '1 day',"
                " updated_at = now() - interval '1 day' WHERE id = :id"
            ),
            {"id": seeded_tenant.tenant_id},
        )
    async with migrator_engine.begin() as c:
        await c.execute(_SET_TENANT, {"tid": str(seeded_tenant.tenant_id)})
        await c.execute(
            text("UPDATE tenant SET name_en = 'Acme' WHERE id = :id"),
            {"id": seeded_tenant.tenant_id},
        )
        row = (
            await c.execute(
                text("SELECT created_at, updated_at FROM tenant WHERE id = :id"),
                {"id": seeded_tenant.tenant_id},
            )
        ).one()
    assert row.updated_at > row.created_at
