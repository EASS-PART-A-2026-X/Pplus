"""Per-(tenant, kind) document numbering (spec 5.4)."""

from __future__ import annotations

import asyncio
from collections.abc import Callable
from uuid import UUID

import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from app.modules.documents.numbering import allocate
from app.platform.db import UnitOfWork
from tests.conftest import SeededTenant

UowFactory = Callable[[UUID | None], UnitOfWork]


async def test_allocate_is_sequential_per_kind(
    uow_factory: UowFactory, seeded_tenant: SeededTenant
) -> None:
    async with uow_factory(seeded_tenant.tenant_id) as uow:
        got = [await allocate(uow, k) for k in ("receipt", "receipt", "adjustment", "receipt")]
    assert got == [1, 2, 1, 3]


async def test_allocation_persists_across_transactions(
    uow_factory: UowFactory, seeded_tenant: SeededTenant
) -> None:
    async with uow_factory(seeded_tenant.tenant_id) as uow:
        assert await allocate(uow, "shipment") == 1
    async with uow_factory(seeded_tenant.tenant_id) as uow:
        assert await allocate(uow, "shipment") == 2


async def test_rolled_back_allocation_is_not_consumed(
    uow_factory: UowFactory, seeded_tenant: SeededTenant
) -> None:
    uow = uow_factory(seeded_tenant.tenant_id)
    with pytest.raises(ZeroDivisionError):
        async with uow:
            assert await allocate(uow, "receipt") == 1
            _ = 1 / 0
    async with uow_factory(seeded_tenant.tenant_id) as uow2:
        assert await allocate(uow2, "receipt") == 1


async def test_allocate_without_tenant_raises(uow_factory: UowFactory) -> None:
    async with uow_factory(None) as uow:
        with pytest.raises(RuntimeError):
            await allocate(uow, "receipt")


async def test_counters_are_independent_across_tenants(
    uow_factory: UowFactory, seeded_tenant: SeededTenant, app_engine: AsyncEngine
) -> None:
    async with app_engine.connect() as conn:
        pplus = (await conn.execute(text("SELECT tenant_id_by_slug('pplus')"))).scalar_one()
    async with uow_factory(seeded_tenant.tenant_id) as uow:
        assert [await allocate(uow, "receipt") for _ in range(2)] == [1, 2]
    async with uow_factory(pplus) as uow:
        assert await allocate(uow, "receipt") == 1


async def _blocked_then_released(
    uow_factory: UowFactory, tenant_id: UUID, kind: str, *, first_a: int, preexisting: bool
) -> None:
    if preexisting:
        async with uow_factory(tenant_id) as setup:
            assert await allocate(setup, kind) == 1

    async def _b() -> int:
        async with uow_factory(tenant_id) as uow_b:
            return await allocate(uow_b, kind)

    async with uow_factory(tenant_id) as uow_a:
        assert await allocate(uow_a, kind) == first_a
        task = asyncio.create_task(_b())
        done, _ = await asyncio.wait({task}, timeout=1.0)
        assert not done, "B must block while A holds the counter row"
    assert await asyncio.wait_for(task, timeout=15) == first_a + 1
    async with uow_factory(tenant_id) as uow:
        assert await allocate(uow, kind) == first_a + 2


async def test_concurrent_allocate_blocks_on_existing_counter(
    uow_factory: UowFactory, seeded_tenant: SeededTenant
) -> None:
    await _blocked_then_released(
        uow_factory, seeded_tenant.tenant_id, "receipt", first_a=2, preexisting=True
    )


async def test_concurrent_first_ever_allocate_blocks_and_does_not_duplicate(
    uow_factory: UowFactory, seeded_tenant: SeededTenant
) -> None:
    await _blocked_then_released(
        uow_factory, seeded_tenant.tenant_id, "shipment", first_a=1, preexisting=False
    )
