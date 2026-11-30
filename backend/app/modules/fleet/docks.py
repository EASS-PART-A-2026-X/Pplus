from __future__ import annotations

from uuid import UUID

from sqlalchemy import ForeignKey, ForeignKeyConstraint, Index, Text, UniqueConstraint, text
from sqlalchemy.orm import Mapped, mapped_column

from app.platform.orm import Base, IdMixin, TimestampMixin


class DockAssignment(Base, IdMixin, TimestampMixin):
    """Backlog L1 (migration 0009): the warehouse and dock one truck of a shipment draft
    loads at. `dock_id` is the dock's id in the warehouse's plan; NULL = staging lane. A dock
    holds one truck per warehouse (partial unique index). Rows go with their document or
    vehicle. RLS by tenant_id."""

    __tablename__ = "dock_assignment"
    __table_args__ = (
        ForeignKeyConstraint(
            ["tenant_id", "document_id"],
            ["document.tenant_id", "document.id"],
            name="fk_dock_assignment_document",
            ondelete="CASCADE",
        ),
        ForeignKeyConstraint(
            ["tenant_id", "vehicle_id"],
            ["vehicle.tenant_id", "vehicle.id"],
            name="fk_dock_assignment_vehicle",
            ondelete="CASCADE",
        ),
        ForeignKeyConstraint(
            ["tenant_id", "location_id"],
            ["location.tenant_id", "location.id"],
            name="fk_dock_assignment_location",
            ondelete="RESTRICT",
        ),
        UniqueConstraint("tenant_id", "document_id", "vehicle_id", name="uq_dock_assignment_truck"),
        Index(
            "uq_dock_assignment_dock",
            "tenant_id",
            "location_id",
            "dock_id",
            unique=True,
            postgresql_where=text("dock_id IS NOT NULL"),
        ),
        Index("ix_dock_assignment_location", "tenant_id", "location_id"),
    )

    tenant_id: Mapped[UUID] = mapped_column(ForeignKey("tenant.id", ondelete="RESTRICT"))
    document_id: Mapped[UUID] = mapped_column()
    vehicle_id: Mapped[UUID] = mapped_column()
    location_id: Mapped[UUID] = mapped_column()
    dock_id: Mapped[str | None] = mapped_column(Text)
