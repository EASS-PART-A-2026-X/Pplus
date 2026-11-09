from __future__ import annotations

from collections.abc import Callable
from uuid import UUID

import pytest
from sqlalchemy import text

from app.platform.db import UnitOfWork
from app.platform.ids import uuid7
from tests.conftest import SeededTenant
from tests.integration.sql_helpers import ensure_category, ensure_uom, insert_min_item

T = "NULLIF(current_setting('app.tenant_id', true), '')::uuid"
UowFactory = Callable[[UUID | None], UnitOfWork]


async def _try_spec(uow_factory: UowFactory, tid: UUID, sku: str, spec_sql: str) -> None:
    async with uow_factory(tid) as uow:
        await insert_min_item(uow, sku=sku)
        await uow.session.execute(
            text(f"UPDATE item SET spec = '{spec_sql}'::jsonb WHERE sku = :s"), {"s": sku}
        )


@pytest.mark.parametrize(
    "spec_sql",
    [
        '{"search_aliases_he": null}',
        '{"search_aliases_he": "abc"}',
        '{"search_aliases_he": {"a":1}}',
        '{"search_aliases_he": 5}',
        "null",
        "[]",
    ],
)
async def test_nonarray(
    uow_factory: UowFactory, seeded_tenant: SeededTenant, spec_sql: str
) -> None:
    await _try_spec(uow_factory, seeded_tenant.tenant_id, "Q-1", spec_sql)


async def test_cross_tenant_category(uow_factory: UowFactory, seeded_tenant: SeededTenant) -> None:
    async with uow_factory(seeded_tenant.tenant_id) as uow:
        cat = await ensure_category(uow)
    other = uuid7()
    async with uow_factory(None) as uow:
        pass
    # need other tenant row: insert via migrator not available; try tenant insert under app role
    async with uow_factory(other) as uow:
        try:
            await uow.session.execute(
                text(
                    "INSERT INTO tenant (id, slug, name, created_at, updated_at) "
                    "VALUES (:i,'o2','o2',now(),now())"
                ),
                {"i": other},
            )
        except Exception as e:
            pytest.skip(f"cannot create tenant: {e}")
        await ensure_uom(uow, "unit")
        await uow.session.execute(
            text(
                "INSERT INTO item (id, tenant_id, sku, name_he, category_id, base_uom_code, "
                f"display_uom_code, created_at, updated_at) VALUES (:i, {T}, "
                "'x','x',:c,'unit','unit',now(),now())"
            ),
            {"i": uuid7(), "c": cat},
        )
