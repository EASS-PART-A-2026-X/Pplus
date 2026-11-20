"""Data access for `warehouse_layout` and `slot_assignment`; RLS scopes every query."""

from __future__ import annotations

from collections.abc import Iterable, Sequence
from typing import TYPE_CHECKING

from sqlalchemy import delete, select

from app.modules.warehouse.models import SlotAssignment, WarehouseLayout

if TYPE_CHECKING:
    from uuid import UUID

    from sqlalchemy.ext.asyncio import AsyncSession


class LayoutRepo:
    @staticmethod
    async def get(
        session: AsyncSession, location_id: UUID, *, for_update: bool = False
    ) -> WarehouseLayout | None:
        stmt = select(WarehouseLayout).where(WarehouseLayout.location_id == location_id)
        if for_update:
            stmt = stmt.with_for_update()
        return await session.scalar(stmt)

    @staticmethod
    async def versions(session: AsyncSession, location_ids: Iterable[UUID]) -> dict[UUID, int]:
        wanted = list(location_ids)
        if not wanted:
            return {}
        rows = await session.execute(
            select(WarehouseLayout.location_id, WarehouseLayout.version).where(
                WarehouseLayout.location_id.in_(wanted)
            )
        )
        return {r[0]: r[1] for r in rows}

    @staticmethod
    async def assignments(
        session: AsyncSession, slot_ids: Sequence[UUID]
    ) -> list[tuple[UUID, UUID]]:
        """`(slot location_id, item_id)` of the slots, by location id."""
        if not slot_ids:
            return []
        rows = await session.execute(
            select(SlotAssignment.location_id, SlotAssignment.item_id)
            .where(SlotAssignment.location_id.in_(slot_ids))
            .order_by(SlotAssignment.location_id)
        )
        return [(r[0], r[1]) for r in rows]

    @staticmethod
    async def delete_assignments(session: AsyncSession, slot_ids: Sequence[UUID]) -> None:
        if slot_ids:
            await session.execute(
                delete(SlotAssignment).where(SlotAssignment.location_id.in_(slot_ids))
            )
