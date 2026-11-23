"""Data access for `dock_assignment`; RLS scopes every query to the bound tenant.

`document` and `customer` belong to other modules, whose models this module may not import:
the few columns read here go through plain SQL (as `VehicleRepo.in_use` does).
"""

from __future__ import annotations

from typing import TYPE_CHECKING, NamedTuple

from sqlalchemy import delete, select, text

from app.modules.fleet.docks import DockAssignment

if TYPE_CHECKING:
    from datetime import datetime
    from uuid import UUID

    from sqlalchemy.ext.asyncio import AsyncSession


class DocState(NamedTuple):
    kind: str
    status: str


class OpenTruck(NamedTuple):
    """An assignment joined with its (draft or approved) shipment."""

    document_id: UUID
    number: int | None
    partner_name: str | None
    occurred_at: datetime
    vehicle_id: UUID
    location_id: UUID
    dock_id: str | None


class DockRepo:
    @staticmethod
    async def document_state(session: AsyncSession, document_id: UUID) -> DocState | None:
        """Kind and status, read `FOR SHARE` so a concurrent post commits before we look."""
        row = (
            await session.execute(
                text("SELECT kind, status FROM document WHERE id = :id FOR SHARE"),
                {"id": document_id},
            )
        ).one_or_none()
        return None if row is None else DocState(row[0], row[1])

    @staticmethod
    async def get(
        session: AsyncSession, document_id: UUID, vehicle_id: UUID
    ) -> DockAssignment | None:
        return await session.scalar(
            select(DockAssignment).where(
                DockAssignment.document_id == document_id, DockAssignment.vehicle_id == vehicle_id
            )
        )

    @staticmethod
    async def occupied(session: AsyncSession, location_id: UUID) -> dict[str, tuple[UUID, UUID]]:
        """`{dock_id: (document_id, vehicle_id)}` of the warehouse's taken docks."""
        rows = await session.execute(
            select(DockAssignment.dock_id, DockAssignment.document_id, DockAssignment.vehicle_id)
            .where(DockAssignment.location_id == location_id, DockAssignment.dock_id.is_not(None))
            .order_by(DockAssignment.dock_id)
        )
        return {str(r[0]): (r[1], r[2]) for r in rows}

    @staticmethod
    async def open_trucks(session: AsyncSession, location_id: UUID) -> list[OpenTruck]:
        rows = await session.execute(
            text(
                "SELECT a.document_id, d.number, c.name, d.occurred_at, a.vehicle_id,"
                " a.location_id, a.dock_id"
                " FROM dock_assignment a"
                " JOIN document d ON d.tenant_id = a.tenant_id AND d.id = a.document_id"
                " LEFT JOIN customer c ON c.tenant_id = d.tenant_id AND c.id = d.partner_id"
                " WHERE a.location_id = :loc AND d.kind = 'shipment'"
                " AND d.status IN ('draft', 'approved')"
                " ORDER BY a.dock_id NULLS LAST, a.created_at, a.id"
            ),
            {"loc": location_id},
        )
        return [OpenTruck(*r) for r in rows]

    @staticmethod
    async def delete_for_document(session: AsyncSession, document_id: UUID) -> None:
        await session.execute(
            delete(DockAssignment).where(DockAssignment.document_id == document_id)
        )

    @staticmethod
    async def delete_one(session: AsyncSession, document_id: UUID, vehicle_id: UUID) -> None:
        await session.execute(
            delete(DockAssignment).where(
                DockAssignment.document_id == document_id, DockAssignment.vehicle_id == vehicle_id
            )
        )
