from __future__ import annotations

from uuid import UUID

from sqlalchemy import (
    CheckConstraint,
    ForeignKey,
    ForeignKeyConstraint,
    Index,
    Integer,
    UniqueConstraint,
    text,
)
from sqlalchemy.orm import Mapped, mapped_column

from app.modules.warehouse.schemas import WarehouseFloor
from app.platform.json_type import PydanticJSON
from app.platform.orm import Base, IdMixin, TimestampMixin


class WarehouseLayout(Base, IdMixin, TimestampMixin):
    """Backlog W1 (migration 0007): one floor plan per warehouse (an internal root location),
    guarded by `version`. `assign` is not here: it lives in `slot_assignment`."""

    __tablename__ = "warehouse_layout"
    __table_args__ = (
        CheckConstraint("version >= 1", name="version"),
        ForeignKeyConstraint(
            ["tenant_id", "location_id"],
            ["location.tenant_id", "location.id"],
            name="fk_warehouse_layout_location",
            ondelete="RESTRICT",
        ),
        UniqueConstraint(
            "tenant_id", "location_id", name="uq_warehouse_layout_tenant_id_location_id"
        ),
    )

    tenant_id: Mapped[UUID] = mapped_column(ForeignKey("tenant.id", ondelete="RESTRICT"))
    location_id: Mapped[UUID] = mapped_column()
    plan: Mapped[WarehouseFloor] = mapped_column(PydanticJSON(WarehouseFloor))
    version: Mapped[int] = mapped_column(Integer, default=1, server_default=text("1"))
    created_by: Mapped[UUID | None] = mapped_column()
    updated_by: Mapped[UUID | None] = mapped_column()


class SlotAssignment(Base, IdMixin, TimestampMixin):
    """Backlog W7 (migration 0007): the item a slot is planned / reserved for (one per slot);
    dropped with its item."""

    __tablename__ = "slot_assignment"
    __table_args__ = (
        ForeignKeyConstraint(
            ["tenant_id", "location_id"],
            ["location.tenant_id", "location.id"],
            name="fk_slot_assignment_location",
            ondelete="RESTRICT",
        ),
        ForeignKeyConstraint(
            ["tenant_id", "item_id"],
            ["item.tenant_id", "item.id"],
            name="fk_slot_assignment_item",
            ondelete="CASCADE",
        ),
        UniqueConstraint(
            "tenant_id", "location_id", name="uq_slot_assignment_tenant_id_location_id"
        ),
        Index("ix_slot_assignment_tenant_id_item_id", "tenant_id", "item_id"),
    )

    tenant_id: Mapped[UUID] = mapped_column(ForeignKey("tenant.id", ondelete="RESTRICT"))
    location_id: Mapped[UUID] = mapped_column()
    item_id: Mapped[UUID] = mapped_column()
    created_by: Mapped[UUID | None] = mapped_column()
