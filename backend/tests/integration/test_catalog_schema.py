from __future__ import annotations

from collections.abc import Callable
from decimal import Decimal
from uuid import UUID

import pytest
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError, IntegrityError
from sqlalchemy.ext.asyncio import AsyncEngine

from app.platform.db import UnitOfWork
from app.platform.ids import uuid7
from tests.conftest import SeededTenant
from tests.integration.sql_helpers import (
    ensure_category,
    ensure_uom,
    insert_item_uom,
    insert_min_item,
)

CATALOG = ("category", "uom", "item", "item_uom", "item_stat")
UowFactory = Callable[[UUID | None], UnitOfWork]


async def test_catalog_tables_force_rls(migrator_engine: AsyncEngine) -> None:
    async with migrator_engine.connect() as conn:
        rows = (
            await conn.execute(
                text(
                    "SELECT relname, relrowsecurity, relforcerowsecurity FROM pg_class"
                    " WHERE relkind = 'r' AND relname = ANY(:t)"
                ),
                {"t": list(CATALOG)},
            )
        ).all()
        policies = set(
            (
                await conn.execute(
                    text("SELECT tablename FROM pg_policies WHERE policyname = 'tenant_isolation'")
                )
            ).scalars()
        )
    assert len(rows) == 5
    assert all(r.relrowsecurity and r.relforcerowsecurity for r in rows)
    assert set(CATALOG) <= policies


async def test_search_text_maintained_by_trigger(
    uow_factory: UowFactory, seeded_tenant: SeededTenant
) -> None:
    async with uow_factory(seeded_tenant.tenant_id) as uow:
        item_id = await insert_min_item(
            uow,
            sku="BAG-1",
            name_he="שקית 75",
            barcode="7290000000011",
            spec={"search_aliases_he": ["שקית לפח"]},
        )
        sql = text("SELECT search_text FROM item WHERE id = :i")
        txt = (await uow.session.execute(sql, {"i": item_id})).scalar_one()
        assert txt == "שקית 75  BAG-1 7290000000011 שקית לפח"

        await uow.session.execute(
            text("UPDATE item SET name_en = 'Bag', barcode = NULL WHERE id = :i"), {"i": item_id}
        )
        txt = (await uow.session.execute(sql, {"i": item_id})).scalar_one()
        assert txt == "שקית 75 Bag BAG-1  שקית לפח"


async def test_sku_unique_case_insensitive(
    uow_factory: UowFactory, seeded_tenant: SeededTenant
) -> None:
    with pytest.raises(IntegrityError):
        async with uow_factory(seeded_tenant.tenant_id) as uow:
            await insert_min_item(uow, sku="abc-1")
            await insert_min_item(uow, sku="ABC-1")


async def test_barcode_unique_only_when_present(
    uow_factory: UowFactory, seeded_tenant: SeededTenant
) -> None:
    async with uow_factory(seeded_tenant.tenant_id) as uow:
        await insert_min_item(uow, sku="N-1")
        await insert_min_item(uow, sku="N-2")  # two NULL barcodes are fine
    with pytest.raises(IntegrityError):
        async with uow_factory(seeded_tenant.tenant_id) as uow:
            await insert_min_item(uow, sku="B-1", barcode="123")
            await insert_min_item(uow, sku="B-2", barcode="123")


async def test_only_one_base_row_per_item(
    uow_factory: UowFactory, seeded_tenant: SeededTenant
) -> None:
    with pytest.raises(IntegrityError):
        async with uow_factory(seeded_tenant.tenant_id) as uow:
            item_id = await insert_min_item(uow, sku="X-1")  # helper inserts the base row "unit"
            await insert_item_uom(
                uow, item_id, uom_code="roll", parent=None, factor_to_base=Decimal(25)
            )


async def test_child_unit_row_allowed(uow_factory: UowFactory, seeded_tenant: SeededTenant) -> None:
    async with uow_factory(seeded_tenant.tenant_id) as uow:
        item_id = await insert_min_item(uow, sku="X-2")
        await insert_item_uom(
            uow, item_id, uom_code="roll", parent="unit", factor_to_base=Decimal(25), sort=1
        )


async def test_uom_code_and_precision_checks(
    uow_factory: UowFactory, seeded_tenant: SeededTenant
) -> None:
    for code in ("Bad", "has space", "x" * 17, ""):
        with pytest.raises(IntegrityError):
            async with uow_factory(seeded_tenant.tenant_id) as uow:
                await ensure_uom(uow, code)
    with pytest.raises(IntegrityError):
        async with uow_factory(seeded_tenant.tenant_id) as uow:
            await uow.session.execute(
                text(
                    "INSERT INTO uom (id, tenant_id, code, name_he, precision, created_at,"
                    " updated_at) VALUES (:id, NULLIF(current_setting('app.tenant_id', true),"
                    " '')::uuid, 'ok', 'ok', 7, now(), now())"
                ),
                {"id": uuid7()},
            )


async def test_item_requires_existing_uom_and_category_restrict(
    uow_factory: UowFactory, seeded_tenant: SeededTenant
) -> None:
    with pytest.raises(IntegrityError):  # base_uom_code has no uom row
        async with uow_factory(seeded_tenant.tenant_id) as uow:
            category_id = await ensure_category(uow)
            await uow.session.execute(
                text(
                    "INSERT INTO item (id, tenant_id, sku, name_he, category_id, base_uom_code,"
                    " display_uom_code, created_at, updated_at) VALUES (:id,"
                    " NULLIF(current_setting('app.tenant_id', true), '')::uuid, 's', 'n', :c,"
                    " 'nope', 'nope', now(), now())"
                ),
                {"id": uuid7(), "c": category_id},
            )
    async with uow_factory(seeded_tenant.tenant_id) as uow:
        await insert_min_item(uow, sku="R-1")
    with pytest.raises(IntegrityError):  # category still referenced
        async with uow_factory(seeded_tenant.tenant_id) as uow:
            await uow.session.execute(text("DELETE FROM category"))


async def test_catalog_rows_invisible_to_other_tenant(
    uow_factory: UowFactory, seeded_tenant: SeededTenant
) -> None:
    async with uow_factory(seeded_tenant.tenant_id) as uow:
        await insert_min_item(uow, sku="V-1")
    async with uow_factory(uuid7()) as uow:
        for table in ("category", "uom", "item", "item_uom", "item_stat"):
            count = (await uow.session.execute(text(f"SELECT count(*) FROM {table}"))).scalar_one()
            assert count == 0, table
    async with uow_factory(None) as uow:
        count = (await uow.session.execute(text("SELECT count(*) FROM item"))).scalar_one()
        assert count == 0


async def test_with_check_rejects_cross_tenant_item_stat(
    uow_factory: UowFactory, seeded_tenant: SeededTenant
) -> None:
    async with uow_factory(seeded_tenant.tenant_id) as uow:
        item_id = await insert_min_item(uow, sku="S-1")
    with pytest.raises(DBAPIError, match="row-level security"):
        async with uow_factory(uuid7()) as uow:
            await uow.session.execute(
                text(
                    "INSERT INTO item_stat (tenant_id, item_id, updated_at) VALUES (:t, :i, now())"
                ),
                {"t": seeded_tenant.tenant_id, "i": item_id},
            )


async def test_updated_at_trigger_wins(
    uow_factory: UowFactory, seeded_tenant: SeededTenant
) -> None:
    async with uow_factory(seeded_tenant.tenant_id) as uow:
        item_id = await insert_min_item(uow, sku="T-1")
        await uow.session.execute(
            text("UPDATE item SET updated_at = '2000-01-01', name_he = 'x' WHERE id = :i"),
            {"i": item_id},
        )
        year = (
            await uow.session.execute(
                text("SELECT extract(year FROM updated_at) FROM item WHERE id = :i"), {"i": item_id}
            )
        ).scalar_one()
    assert year >= 2026


_T = "NULLIF(current_setting('app.tenant_id', true), '')::uuid"
_ITEM_SQL = (
    "INSERT INTO item (id, tenant_id, sku, name_he, category_id, base_uom_code,"
    " display_uom_code, created_at, updated_at) VALUES (:id, " + _T + ", 's', 'n',"
    " :c, :u, :u, now(), now())"
)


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


async def test_item_cannot_reference_other_tenants_category(
    uow_factory: UowFactory, seeded_tenant: SeededTenant, migrator_engine: AsyncEngine
) -> None:
    other = await _second_tenant(migrator_engine)
    async with uow_factory(other) as uow:
        foreign_category = await ensure_category(uow)
    with pytest.raises(IntegrityError):
        async with uow_factory(seeded_tenant.tenant_id) as uow:
            await ensure_uom(uow, "unit")
            await uow.session.execute(
                text(_ITEM_SQL), {"id": uuid7(), "c": foreign_category, "u": "unit"}
            )


async def test_item_cannot_reference_other_tenants_uom(
    uow_factory: UowFactory, seeded_tenant: SeededTenant, migrator_engine: AsyncEngine
) -> None:
    other = await _second_tenant(migrator_engine)
    async with uow_factory(other) as uow:
        await ensure_uom(uow, "only_other")
    with pytest.raises(IntegrityError):
        async with uow_factory(seeded_tenant.tenant_id) as uow:
            category_id = await ensure_category(uow)
            await uow.session.execute(
                text(_ITEM_SQL), {"id": uuid7(), "c": category_id, "u": "only_other"}
            )


async def test_item_uom_and_stat_cannot_reference_other_tenants_item(
    uow_factory: UowFactory, seeded_tenant: SeededTenant, migrator_engine: AsyncEngine
) -> None:
    other = await _second_tenant(migrator_engine)
    async with uow_factory(other) as uow:
        foreign_item = await insert_min_item(uow, sku="F-1")
    with pytest.raises(IntegrityError):
        async with uow_factory(seeded_tenant.tenant_id) as uow:
            await insert_item_uom(
                uow, foreign_item, uom_code="roll", parent="unit", factor_to_base=Decimal(2)
            )
    with pytest.raises(IntegrityError):
        async with uow_factory(seeded_tenant.tenant_id) as uow:
            await uow.session.execute(
                text(
                    "INSERT INTO item_stat (tenant_id, item_id, updated_at)"
                    " VALUES (" + _T + ", :i, now())"
                ),
                {"i": foreign_item},
            )


async def test_audit_log_cannot_reference_other_tenants_user(
    uow_factory: UowFactory, seeded_tenant: SeededTenant, migrator_engine: AsyncEngine
) -> None:
    other = await _second_tenant(migrator_engine)
    async with migrator_engine.begin() as conn:
        await conn.execute(text("SELECT set_config('app.tenant_id', :t, true)"), {"t": str(other)})
        foreign_user = uuid7()
        await conn.execute(
            text(
                'INSERT INTO "user" (id, tenant_id, email, display_name, role, created_at,'
                " updated_at) VALUES (:id, :t, 'o@o.example', 'o', 'admin', now(), now())"
            ),
            {"id": foreign_user, "t": other},
        )
    with pytest.raises(IntegrityError):
        async with uow_factory(seeded_tenant.tenant_id) as uow:
            await uow.session.execute(
                text(
                    "INSERT INTO audit_log (id, tenant_id, entity, entity_id, action, diff,"
                    " user_id, at) VALUES (:id, " + _T + ", 'item', :e, 'create', '{}'::jsonb,"
                    " :u, now())"
                ),
                {"id": uuid7(), "e": uuid7(), "u": foreign_user},
            )


@pytest.mark.parametrize("aliases", ["null", '"abc"', "{}", "5"])
async def test_search_text_ignores_non_array_aliases(
    uow_factory: UowFactory, seeded_tenant: SeededTenant, aliases: str
) -> None:
    async with uow_factory(seeded_tenant.tenant_id) as uow:
        item_id = await insert_min_item(uow, sku="A-1", name_he="x")
        await uow.session.execute(
            text("UPDATE item SET spec = CAST(:s AS jsonb) WHERE id = :i"),
            {"s": '{"search_aliases_he": ' + aliases + "}", "i": item_id},
        )
        txt = (
            await uow.session.execute(
                text("SELECT search_text FROM item WHERE id = :i"), {"i": item_id}
            )
        ).scalar_one()
    assert txt == "x  A-1  "
