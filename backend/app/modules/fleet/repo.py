from __future__ import annotations

from collections.abc import Iterable
from uuid import UUID

from sqlalchemy import ColumnElement, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.modules.fleet.models import Vehicle
from app.modules.fleet.schemas import VehicleFilters


class VehicleRepo:
    """Data access for `vehicle`; RLS scopes every query to the bound tenant."""

    @staticmethod
    async def list_page(
        session: AsyncSession, filters: VehicleFilters, after: UUID | None, limit: int
    ) -> list[Vehicle]:
        where: list[ColumnElement[bool]] = []
        if filters.is_active is not None:
            where.append(Vehicle.is_active.is_(filters.is_active))
        if after is not None:
            where.append(Vehicle.id > after)
        stmt = select(Vehicle).where(*where).order_by(Vehicle.id).limit(limit + 1)
        return list(await session.scalars(stmt))

    @staticmethod
    async def get(session: AsyncSession, vehicle_id: UUID) -> Vehicle | None:
        return await session.get(Vehicle, vehicle_id)

    @staticmethod
    async def by_ids(session: AsyncSession, vehicle_ids: Iterable[UUID]) -> list[Vehicle]:
        wanted = set(vehicle_ids)
        if not wanted:
            return []
        return list(await session.scalars(select(Vehicle).where(Vehicle.id.in_(wanted))))

    @staticmethod
    async def active_ids(session: AsyncSession, limit: int) -> list[UUID]:
        stmt = select(Vehicle.id).where(Vehicle.is_active.is_(True)).limit(limit)
        return list(await session.scalars(stmt))

    @staticmethod
    async def in_use(session: AsyncSession, vehicle_id: UUID) -> bool:
        """True when any document line names the vehicle (RLS scopes it to the tenant)."""
        found = await session.scalar(
            text("SELECT EXISTS (SELECT 1 FROM document_line WHERE vehicle_id = :id)"),
            {"id": vehicle_id},
        )
        return bool(found)
