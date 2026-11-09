from __future__ import annotations

from collections.abc import Callable
from uuid import UUID

import pytest
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncEngine, create_async_engine

from app.platform.db import UnitOfWork
from app.platform.ids import uuid7
from tests.conftest import PgUrls, SeededTenant, run_alembic

PARTNER_TABLES = ("customer", "supplier", "location")
UowFactory = Callable[[UUID | None], UnitOfWork]

_T = "NULLIF(current_setting('app.tenant_id', true), '')::uuid"
_LOCATION_SQL = (
    "INSERT INTO location (id, tenant_id, parent_id, kind, name, is_default, is_system,"
    " created_at, updated_at) VALUES (:id, " + _T + ", :parent, :kind, 'n', :d, :s, now(), now())"
)
_CUSTOMER_SQL = (
    "INSERT INTO customer (id, tenant_id, name, kind, tax_id, payment_terms, created_at,"
    " updated_at) VALUES (:id, " + _T + ", 'c', :kind, :tax, :terms, now(), now())"
)


async def _location(
    uow: UnitOfWork,
    *,
    kind: str = "internal",
    parent: UUID | None = None,
    is_default: bool = False,
    is_system: bool = False,
) -> UUID:
    new_id = uuid7()
    await uow.session.execute(
        text(_LOCATION_SQL),
        {"id": new_id, "parent": parent, "kind": kind, "d": is_default, "s": is_system},
    )
    return new_id


async def _second_tenant(migrator_engine: AsyncEngine) -> UUID:
    tid = uuid7()
    async with migrator_engine.begin() as conn:
        await conn.execute(text("SELECT set_config('app.tenant_id', :t, true)"), {"t": str(tid)})
        await conn.execute(
            text(
                "INSERT INTO tenant (id, slug, name_he, profile, rules, business_hours,"
                " terminology, created_at, updated_at) VALUES (:id, 'other', 'x', 'basic',"
                " '{}', '{}', '{}', now(), now())"
            ),
            {"id": tid},
        )
    return tid


async def test_partner_and_location_tables_force_rls(migrator_engine: AsyncEngine) -> None:
    async with migrator_engine.connect() as conn:
        rows = (
            await conn.execute(
                text(
                    "SELECT relname, relrowsecurity, relforcerowsecurity FROM pg_class"
                    " WHERE relkind = 'r' AND relname = ANY(:t)"
                ),
                {"t": list(PARTNER_TABLES)},
            )
        ).all()
        policies = set(
            (
                await conn.execute(
                    text("SELECT tablename FROM pg_policies WHERE policyname = 'tenant_isolation'")
                )
            ).scalars()
        )
    assert len(rows) == 3
    assert all(r.relrowsecurity and r.relforcerowsecurity for r in rows)
    assert set(PARTNER_TABLES) <= policies


async def test_0005_backfills_four_locations_for_existing_tenant(fresh_db_url: PgUrls) -> None:
    urls = fresh_db_url
    run_alembic(urls.migrator_url, urls.app_url, "upgrade", "0004")
    tid = uuid7()
    engine = create_async_engine(urls.migrator_url)
    try:
        async with engine.begin() as conn:
            await conn.execute(
                text("SELECT set_config('app.tenant_id', :t, true)"), {"t": str(tid)}
            )
            await conn.execute(
                text(
                    "INSERT INTO tenant (id, slug, name_he, profile, rules, business_hours,"
                    " terminology, created_at, updated_at) VALUES (:id, 'old', 'x', 'basic',"
                    " '{}', '{}', '{}', now(), now())"
                ),
                {"id": tid},
            )
        run_alembic(urls.migrator_url, urls.app_url, "upgrade", "head")
        async with engine.begin() as conn:
            await conn.execute(
                text("SELECT set_config('app.tenant_id', :t, true)"), {"t": str(tid)}
            )
            rows = (
                await conn.execute(
                    text(
                        "SELECT kind, name, is_default, is_system FROM location"
                        " WHERE tenant_id = :t ORDER BY kind"
                    ),
                    {"t": tid},
                )
            ).all()
            forced = (
                await conn.execute(
                    text(
                        "SELECT bool_and(relforcerowsecurity) FROM pg_class"
                        " WHERE relname IN ('tenant', 'location')"
                    )
                )
            ).scalar_one()
    finally:
        await engine.dispose()
    assert [(r.kind, r.is_default, r.is_system) for r in rows] == [
        ("adjustment", False, True),
        ("customer", False, True),
        ("internal", True, False),
        ("supplier", False, True),
    ]
    assert {r.name for r in rows} == {"מחסן ראשי", "ספקים", "לקוחות", "התאמות"}
    assert forced is True  # FORCE restored after the backfill


async def test_second_default_location_rejected(
    uow_factory: UowFactory, seeded_tenant: SeededTenant
) -> None:
    with pytest.raises(IntegrityError):
        async with uow_factory(seeded_tenant.tenant_id) as uow:
            await _location(uow, is_default=True)
            await _location(uow, is_default=True)


async def test_default_location_must_be_internal(
    uow_factory: UowFactory, seeded_tenant: SeededTenant
) -> None:
    with pytest.raises(IntegrityError):
        async with uow_factory(seeded_tenant.tenant_id) as uow:
            await _location(uow, kind="supplier", is_default=True)


async def test_one_system_location_per_kind(
    uow_factory: UowFactory, seeded_tenant: SeededTenant
) -> None:
    async with uow_factory(seeded_tenant.tenant_id) as uow:
        await _location(uow, kind="supplier", is_system=True)
        await _location(uow, kind="supplier")  # non-system duplicates are allowed
    with pytest.raises(IntegrityError):
        async with uow_factory(seeded_tenant.tenant_id) as uow:
            await _location(uow, kind="customer", is_system=True)
            await _location(uow, kind="customer", is_system=True)


async def test_location_kind_check(uow_factory: UowFactory, seeded_tenant: SeededTenant) -> None:
    with pytest.raises(IntegrityError):
        async with uow_factory(seeded_tenant.tenant_id) as uow:
            await _location(uow, kind="warehouse")


async def test_location_parent_in_same_tenant_allowed(
    uow_factory: UowFactory, seeded_tenant: SeededTenant
) -> None:
    async with uow_factory(seeded_tenant.tenant_id) as uow:
        parent = await _location(uow)
        await _location(uow, parent=parent)


async def test_location_cannot_reference_other_tenants_parent(
    uow_factory: UowFactory, seeded_tenant: SeededTenant, migrator_engine: AsyncEngine
) -> None:
    other = await _second_tenant(migrator_engine)
    async with uow_factory(other) as uow:
        foreign_parent = await _location(uow)
    with pytest.raises(IntegrityError) as excinfo:
        async with uow_factory(seeded_tenant.tenant_id) as uow:
            await _location(uow, parent=foreign_parent)
    assert getattr(excinfo.value.orig, "sqlstate", None) == "23503"


@pytest.mark.parametrize(
    ("kind", "tax", "terms"),
    [("bogus", None, None), ("other", "12345678", None), ("other", None, "net15")],
)
async def test_customer_checks(
    uow_factory: UowFactory,
    seeded_tenant: SeededTenant,
    kind: str,
    tax: str | None,
    terms: str | None,
) -> None:
    with pytest.raises(IntegrityError):
        async with uow_factory(seeded_tenant.tenant_id) as uow:
            await uow.session.execute(
                text(_CUSTOMER_SQL), {"id": uuid7(), "kind": kind, "tax": tax, "terms": terms}
            )


async def test_customer_valid_and_json_defaults(
    uow_factory: UowFactory, seeded_tenant: SeededTenant
) -> None:
    async with uow_factory(seeded_tenant.tenant_id) as uow:
        cid = uuid7()
        await uow.session.execute(
            text(_CUSTOMER_SQL),
            {"id": cid, "kind": "municipality", "tax": "123456789", "terms": "net30"},
        )
        row = (
            await uow.session.execute(
                text("SELECT addresses, contacts, is_active FROM customer WHERE id = :i"),
                {"i": cid},
            )
        ).one()
    assert row.addresses == [] and row.contacts == [] and row.is_active is True


async def test_supplier_lead_time_check_and_defaults(
    uow_factory: UowFactory, seeded_tenant: SeededTenant
) -> None:
    sql = (
        "INSERT INTO supplier (id, tenant_id, name, lead_time_days, created_at, updated_at)"
        " VALUES (:id, " + _T + ", 's', :lt, now(), now())"
    )
    async with uow_factory(seeded_tenant.tenant_id) as uow:
        await uow.session.execute(text(sql), {"id": uuid7(), "lt": 0})
    with pytest.raises(IntegrityError):
        async with uow_factory(seeded_tenant.tenant_id) as uow:
            await uow.session.execute(text(sql), {"id": uuid7(), "lt": -1})


async def test_partner_rows_invisible_to_other_tenant(
    uow_factory: UowFactory, seeded_tenant: SeededTenant
) -> None:
    async with uow_factory(seeded_tenant.tenant_id) as uow:
        await _location(uow)
        await uow.session.execute(
            text(_CUSTOMER_SQL), {"id": uuid7(), "kind": "other", "tax": None, "terms": None}
        )
    async with uow_factory(uuid7()) as uow:
        for table in PARTNER_TABLES:
            count = (await uow.session.execute(text(f"SELECT count(*) FROM {table}"))).scalar_one()
            assert count == 0, table
