"""`stock_move` is append-only for moves written by a real posting (spec 8.3 test 12).

Task 4.1 proves the same on hand-inserted rows; here the move comes from `POST .../post`.
The app role has no UPDATE/DELETE grant (42501); the table owner hits the trigger (P0001).
"""

from __future__ import annotations

from collections.abc import Callable
from decimal import Decimal
from uuid import UUID

import httpx
import pytest
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncEngine

from app.platform.db import UnitOfWork
from tests.factories import make_item, stock_in
from tests.helpers import fetch

UowFactory = Callable[[UUID | None], UnitOfWork]


def _sqlstate(exc: DBAPIError) -> str | None:
    orig = exc.orig
    return getattr(orig, "sqlstate", None) or getattr(orig, "pgcode", None)


async def _tenant_id(app_engine: AsyncEngine) -> UUID:
    async with app_engine.connect() as conn:
        found = (await conn.execute(text("SELECT tenant_id_by_slug('pplus')"))).scalar_one()
    assert isinstance(found, UUID)
    return found


@pytest.mark.parametrize("sql", ["UPDATE stock_move SET qty_base = 2", "DELETE FROM stock_move"])
async def test_posted_stock_move_update_and_delete_fail(
    client: httpx.AsyncClient,
    uow_factory: UowFactory,
    app_engine: AsyncEngine,
    migrator_engine: AsyncEngine,
    sql: str,
) -> None:  # spec test 12
    item = await make_item(client, display="unit", units=None)
    await stock_in(client, item.id, "1", "unit")
    tenant_id = await _tenant_id(app_engine)

    with pytest.raises(DBAPIError) as app_err:  # app role: no grant
        async with uow_factory(tenant_id) as uow:
            await uow.session.execute(text(sql))
    assert _sqlstate(app_err.value) == "42501"  # insufficient_privilege

    with pytest.raises(DBAPIError) as owner_err:  # owner: the append-only trigger
        async with migrator_engine.begin() as conn:
            await conn.execute(
                text("SELECT set_config('app.tenant_id', :t, true)"), {"t": str(tenant_id)}
            )
            await conn.execute(text(sql))
    assert _sqlstate(owner_err.value) == "P0001"
    assert "append-only" in str(owner_err.value)

    rows = await fetch(
        migrator_engine, "SELECT qty_base FROM stock_move WHERE item_id = :i", i=item.id
    )
    assert [r["qty_base"] for r in rows] == [Decimal("1")]
