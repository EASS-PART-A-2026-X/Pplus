from __future__ import annotations

from datetime import datetime
from decimal import Decimal
from typing import Any
from uuid import UUID

from sqlalchemy import (
    Boolean,
    CheckConstraint,
    DateTime,
    ForeignKey,
    ForeignKeyConstraint,
    Index,
    Integer,
    Numeric,
    SmallInteger,
    Text,
    UniqueConstraint,
    false,
    text,
    true,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from app.platform.clock import utcnow
from app.platform.orm import Base, IdMixin, TimestampMixin

_QTY = Numeric(18, 6)
# `stock_balance.lot_id` for stock without a lot (spec §5.5).
NO_LOT = UUID(int=0)


class ItemStat(Base):
    """Spec §5.5 (created by 0004, D9). Only the ledger service writes it."""

    __tablename__ = "item_stat"
    __table_args__ = (
        ForeignKeyConstraint(
            ["tenant_id", "item_id"],
            ["item.tenant_id", "item.id"],
            name="fk_item_stat_item",
            ondelete="CASCADE",
        ),
    )

    tenant_id: Mapped[UUID] = mapped_column(
        ForeignKey("tenant.id", ondelete="RESTRICT"), primary_key=True
    )
    item_id: Mapped[UUID] = mapped_column(primary_key=True)
    on_hand: Mapped[Decimal] = mapped_column(_QTY, default=Decimal(0), server_default=text("0"))
    reserved: Mapped[Decimal] = mapped_column(_QTY, default=Decimal(0), server_default=text("0"))
    available: Mapped[Decimal] = mapped_column(_QTY, default=Decimal(0), server_default=text("0"))
    low_since: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    last_move_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, onupdate=utcnow
    )


class Location(Base, IdMixin, TimestampMixin):
    """Spec §5.5. Default and system locations are created per tenant (backfill in 0005)."""

    __tablename__ = "location"
    __table_args__ = (
        ForeignKeyConstraint(
            ["tenant_id", "parent_id"],
            ["location.tenant_id", "location.id"],
            name="fk_location_parent",
            ondelete="RESTRICT",
        ),
        UniqueConstraint("tenant_id", "id", name="uq_location_tenant_id_id"),
        CheckConstraint(
            "kind IN ('internal', 'supplier', 'customer', 'loss', 'adjustment', 'transit')",
            name="kind",
        ),
        CheckConstraint("NOT is_default OR kind = 'internal'", name="default_kind"),
        CheckConstraint("is_active = (retired_at IS NULL)", name="retired"),
        CheckConstraint("is_active OR NOT (is_default OR is_system)", name="protected_active"),
        CheckConstraint(
            "(rack_id IS NULL AND level IS NULL AND bay IS NULL)"
            " OR (rack_id IS NOT NULL AND level >= 1 AND bay >= 1"
            " AND kind = 'internal' AND parent_id IS NOT NULL)",
            name="slot",
        ),
        Index(
            "location_slot_uq",
            "tenant_id",
            "parent_id",
            "rack_id",
            "level",
            "bay",
            unique=True,
            postgresql_where=text("rack_id IS NOT NULL"),
        ),
        Index("ix_location_tenant_id_parent_id", "tenant_id", "parent_id"),
        Index(
            "location_one_default",
            "tenant_id",
            unique=True,
            postgresql_where=text("is_default"),
        ),
        Index(
            "location_system_kind",
            "tenant_id",
            "kind",
            unique=True,
            postgresql_where=text("is_system"),
        ),
    )

    tenant_id: Mapped[UUID] = mapped_column(ForeignKey("tenant.id", ondelete="RESTRICT"))
    parent_id: Mapped[UUID | None] = mapped_column()
    kind: Mapped[str] = mapped_column(Text)
    name: Mapped[str] = mapped_column(Text)
    is_default: Mapped[bool] = mapped_column(Boolean, default=False, server_default=false())
    is_system: Mapped[bool] = mapped_column(Boolean, default=False, server_default=false())
    # Backlog W2 (0007): retired, never deleted; a slot carries its rack address.
    code: Mapped[str | None] = mapped_column(Text)
    is_active: Mapped[bool] = mapped_column(Boolean, default=True, server_default=true())
    retired_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    rack_id: Mapped[str | None] = mapped_column(Text)
    level: Mapped[int | None] = mapped_column(SmallInteger)
    bay: Mapped[int | None] = mapped_column(SmallInteger)


class StockMove(Base, IdMixin):
    """Spec §5.5. Append-only: trigger `stock_move_immutable` + no UPDATE/DELETE grant."""

    __tablename__ = "stock_move"
    __table_args__ = (
        UniqueConstraint("tenant_id", "id", name="uq_stock_move_tenant_id_id"),
        UniqueConstraint("idempotency_key", name="uq_stock_move_idempotency_key"),
        CheckConstraint("qty_base > 0", name="qty_base"),
        CheckConstraint("location_to_id <> location_from_id", name="distinct_locations"),
        ForeignKeyConstraint(
            ["tenant_id", "item_id"],
            ["item.tenant_id", "item.id"],
            name="fk_stock_move_item",
            ondelete="RESTRICT",
        ),
        ForeignKeyConstraint(
            ["tenant_id", "uom_code"],
            ["uom.tenant_id", "uom.code"],
            name="fk_stock_move_uom",
            ondelete="RESTRICT",
        ),
        ForeignKeyConstraint(
            ["tenant_id", "location_from_id"],
            ["location.tenant_id", "location.id"],
            name="fk_stock_move_location_from",
            ondelete="RESTRICT",
        ),
        ForeignKeyConstraint(
            ["tenant_id", "location_to_id"],
            ["location.tenant_id", "location.id"],
            name="fk_stock_move_location_to",
            ondelete="RESTRICT",
        ),
        ForeignKeyConstraint(
            ["tenant_id", "reason_code"],
            ["adjustment_reason.tenant_id", "adjustment_reason.code"],
            name="fk_stock_move_reason",
            ondelete="RESTRICT",
        ),
        ForeignKeyConstraint(
            ["tenant_id", "document_id"],
            ["document.tenant_id", "document.id"],
            name="fk_stock_move_document",
            ondelete="RESTRICT",
        ),
        ForeignKeyConstraint(
            ["tenant_id", "line_id"],
            ["document_line.tenant_id", "document_line.id"],
            name="fk_stock_move_line",
            ondelete="RESTRICT",
        ),
        ForeignKeyConstraint(
            ["tenant_id", "user_id"],
            ["user.tenant_id", "user.id"],
            name="fk_stock_move_user",
            ondelete="RESTRICT",
        ),
        ForeignKeyConstraint(
            ["tenant_id", "reverses_move_id"],
            ["stock_move.tenant_id", "stock_move.id"],
            name="fk_stock_move_reverses_move",
            ondelete="RESTRICT",
        ),
        Index(
            "stock_move_reverses_move_id_uq",
            "reverses_move_id",
            unique=True,
            postgresql_where=text("reverses_move_id IS NOT NULL"),
        ),
        Index("ix_stock_move_tenant_id_document_id", "tenant_id", "document_id"),
        Index(
            "ix_stock_move_tenant_id_location_from_id_id",
            "tenant_id",
            "location_from_id",
            text("id DESC"),
        ),
        Index(
            "ix_stock_move_tenant_id_location_to_id_id",
            "tenant_id",
            "location_to_id",
            text("id DESC"),
        ),
        Index("ix_stock_move_tenant_id_user_id_id", "tenant_id", "user_id", text("id DESC")),
    )

    tenant_id: Mapped[UUID] = mapped_column(ForeignKey("tenant.id", ondelete="RESTRICT"))
    item_id: Mapped[UUID] = mapped_column()
    qty_base: Mapped[Decimal] = mapped_column(_QTY)
    uom_code: Mapped[str] = mapped_column(Text)
    uom_factor_snapshot: Mapped[Decimal] = mapped_column(_QTY)
    qty_display: Mapped[Decimal] = mapped_column(_QTY)
    location_from_id: Mapped[UUID] = mapped_column()
    location_to_id: Mapped[UUID] = mapped_column()
    lot_id: Mapped[UUID | None] = mapped_column()
    reason_code: Mapped[str | None] = mapped_column(Text)
    document_id: Mapped[UUID] = mapped_column()
    line_id: Mapped[UUID] = mapped_column()
    user_id: Mapped[UUID] = mapped_column()
    occurred_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    idempotency_key: Mapped[str] = mapped_column(Text)
    reverses_move_id: Mapped[UUID | None] = mapped_column()
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)


Index(
    "ix_stock_move_tenant_id_item_id_id",
    StockMove.tenant_id,
    StockMove.item_id,
    StockMove.id.desc(),
)


class StockBalance(Base):
    """Spec §5.5. `lot_id` uses the all-zero sentinel so the PK is total."""

    __tablename__ = "stock_balance"
    __table_args__ = (
        ForeignKeyConstraint(
            ["tenant_id", "item_id"],
            ["item.tenant_id", "item.id"],
            name="fk_stock_balance_item",
            ondelete="RESTRICT",
        ),
        ForeignKeyConstraint(
            ["tenant_id", "location_id"],
            ["location.tenant_id", "location.id"],
            name="fk_stock_balance_location",
            ondelete="RESTRICT",
        ),
        Index("ix_stock_balance_tenant_id_location_id", "tenant_id", "location_id"),
    )

    tenant_id: Mapped[UUID] = mapped_column(
        ForeignKey("tenant.id", ondelete="RESTRICT"), primary_key=True
    )
    item_id: Mapped[UUID] = mapped_column(primary_key=True)
    location_id: Mapped[UUID] = mapped_column(primary_key=True)
    lot_id: Mapped[UUID] = mapped_column(
        primary_key=True,
        default=NO_LOT,
        server_default=text("'00000000-0000-0000-0000-000000000000'::uuid"),
    )
    on_hand: Mapped[Decimal] = mapped_column(_QTY, default=Decimal(0), server_default=text("0"))
    version: Mapped[int] = mapped_column(Integer, default=0, server_default=text("0"))
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, onupdate=utcnow
    )


class BalanceCheck(Base, IdMixin):
    """Spec §5.5: one rebuild/compare run; `drift` lists the mismatching balances."""

    __tablename__ = "balance_check"
    __table_args__ = (
        CheckConstraint("triggered_by IN ('manual', 'scheduled')", name="triggered_by"),
    )

    tenant_id: Mapped[UUID] = mapped_column(ForeignKey("tenant.id", ondelete="RESTRICT"))
    run_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    drift: Mapped[list[dict[str, Any]]] = mapped_column(JSONB)
    drift_count: Mapped[int] = mapped_column(Integer)
    triggered_by: Mapped[str | None] = mapped_column(Text)
