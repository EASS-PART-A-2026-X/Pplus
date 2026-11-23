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
    Text,
    UniqueConstraint,
    false,
    func,
    text,
    true,
)
from sqlalchemy.dialects.postgresql import ENUM, JSONB
from sqlalchemy.orm import Mapped, mapped_column
from sqlalchemy.sql.elements import conv

from app.platform.orm import Base, IdMixin, TimestampMixin, VersionMixin

_QTY = Numeric(18, 6)

# Full list from 03 §4 so later EXs need no enum migration; EX1 uses the first three.
DOCUMENT_KINDS = (
    "receipt",
    "shipment",
    "adjustment",
    "count",
    "purchase_order",
    "sales_order",
    "transfer",
    "quote",
)
DOCUMENT_STATUSES = ("draft", "approved", "posted", "cancelled")

# The types are created and dropped by migration 0006, never by table events.
DocumentKind = ENUM(*DOCUMENT_KINDS, name="document_kind", create_type=False)
DocumentStatus = ENUM(*DOCUMENT_STATUSES, name="document_status", create_type=False)


class DocumentCounter(Base):
    """Spec §5.4: next number per (tenant, kind), locked FOR UPDATE at post time."""

    __tablename__ = "document_counter"

    tenant_id: Mapped[UUID] = mapped_column(
        ForeignKey("tenant.id", ondelete="RESTRICT"), primary_key=True
    )
    kind: Mapped[str] = mapped_column(DocumentKind, primary_key=True)
    next_number: Mapped[int] = mapped_column(Integer, default=1, server_default=text("1"))


class AdjustmentReason(Base, TimestampMixin):
    """Spec §5.4. PK (tenant_id, code); referenced by documents and moves."""

    __tablename__ = "adjustment_reason"
    __table_args__ = (CheckConstraint("code ~ '^[a-z_]{1,32}$'", name="code"),)

    tenant_id: Mapped[UUID] = mapped_column(
        ForeignKey("tenant.id", ondelete="RESTRICT"), primary_key=True
    )
    code: Mapped[str] = mapped_column(Text, primary_key=True)
    name_he: Mapped[str] = mapped_column(Text)
    name_en: Mapped[str | None] = mapped_column(Text)
    requires_note: Mapped[bool] = mapped_column(Boolean, default=False, server_default=false())
    is_active: Mapped[bool] = mapped_column(Boolean, default=True, server_default=true())
    sort: Mapped[int] = mapped_column(Integer)


class Document(Base, IdMixin, TimestampMixin, VersionMixin):
    """Spec §5.4. `partner_id` is polymorphic by kind (checked by the service, no FK)."""

    __tablename__ = "document"
    __table_args__ = (
        UniqueConstraint("tenant_id", "id", name="uq_document_tenant_id_id"),
        UniqueConstraint("tenant_id", "kind", "number", name="uq_document_tenant_id_kind_number"),
        CheckConstraint(
            "partner_kind IN ('supplier', 'customer', 'none')", name="partner_kind_value"
        ),
        CheckConstraint(
            "(kind = 'receipt' AND partner_kind = 'supplier')"
            " OR (kind = 'shipment' AND partner_kind = 'customer')"
            " OR (kind IN ('adjustment', 'transfer') AND partner_kind = 'none')"
            " OR kind NOT IN ('receipt', 'shipment', 'adjustment', 'transfer')",
            name=conv("document_partner_kind_ck"),
        ),
        CheckConstraint(
            "source IN ('manual', 'photo', 'po', 'site', 'reversal', 'seed')", name="source"
        ),
        ForeignKeyConstraint(
            ["tenant_id", "ref_document_id"],
            ["document.tenant_id", "document.id"],
            name="fk_document_ref_document",
            ondelete="RESTRICT",
        ),
        ForeignKeyConstraint(
            ["tenant_id", "reversed_by_document_id"],
            ["document.tenant_id", "document.id"],
            name="fk_document_reversed_by_document",
            ondelete="RESTRICT",
        ),
        ForeignKeyConstraint(
            ["tenant_id", "reason_code"],
            ["adjustment_reason.tenant_id", "adjustment_reason.code"],
            name="fk_document_reason",
            ondelete="RESTRICT",
        ),
        Index(
            "document_receipt_external_ref_uq",
            "tenant_id",
            "partner_id",
            func.lower(text("external_ref")),
            unique=True,
            postgresql_where=text(
                "kind = 'receipt' AND status <> 'cancelled' AND external_ref IS NOT NULL"
            ),
        ),
        Index("ix_document_tenant_id_kind_status", "tenant_id", "kind", "status"),
    )

    tenant_id: Mapped[UUID] = mapped_column(ForeignKey("tenant.id", ondelete="RESTRICT"))
    kind: Mapped[str] = mapped_column(DocumentKind)
    number: Mapped[int | None] = mapped_column(Integer)
    status: Mapped[str] = mapped_column(
        DocumentStatus, default="draft", server_default=text("'draft'")
    )
    partner_kind: Mapped[str] = mapped_column(Text)
    partner_id: Mapped[UUID | None] = mapped_column()
    external_ref: Mapped[str | None] = mapped_column(Text)
    ref_document_id: Mapped[UUID | None] = mapped_column()
    occurred_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    notes: Mapped[str | None] = mapped_column(Text)
    source: Mapped[str] = mapped_column(Text, default="manual", server_default=text("'manual'"))
    ai_draft: Mapped[dict[str, Any] | None] = mapped_column(JSONB)
    reason_code: Mapped[str | None] = mapped_column(Text)
    posted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    posted_by: Mapped[UUID | None] = mapped_column()
    cancelled_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    cancelled_by: Mapped[UUID | None] = mapped_column()
    reversed_by_document_id: Mapped[UUID | None] = mapped_column()
    version: Mapped[int] = mapped_column(Integer, default=1, server_default=text("1"))
    created_by: Mapped[UUID | None] = mapped_column()


class DocumentLine(Base, IdMixin, TimestampMixin):
    """Spec §5.4. `uom_factor_snapshot` / `qty_base` are NULL in draft and set at post."""

    __tablename__ = "document_line"
    __table_args__ = (
        UniqueConstraint("tenant_id", "id", name="uq_document_line_tenant_id_id"),
        UniqueConstraint("document_id", "line_no", name="uq_document_line_document_id_line_no"),
        CheckConstraint("qty <> 0", name="qty"),
        ForeignKeyConstraint(
            ["tenant_id", "document_id"],
            ["document.tenant_id", "document.id"],
            name="fk_document_line_document",
            ondelete="CASCADE",
        ),
        ForeignKeyConstraint(
            ["tenant_id", "item_id"],
            ["item.tenant_id", "item.id"],
            name="fk_document_line_item",
            ondelete="RESTRICT",
        ),
        ForeignKeyConstraint(
            ["tenant_id", "uom_code"],
            ["uom.tenant_id", "uom.code"],
            name="fk_document_line_uom",
            ondelete="RESTRICT",
        ),
        ForeignKeyConstraint(
            ["tenant_id", "location_from_id"],
            ["location.tenant_id", "location.id"],
            name="fk_document_line_location_from",
            ondelete="RESTRICT",
        ),
        ForeignKeyConstraint(
            ["tenant_id", "location_to_id"],
            ["location.tenant_id", "location.id"],
            name="fk_document_line_location_to",
            ondelete="RESTRICT",
        ),
        ForeignKeyConstraint(
            ["tenant_id", "vehicle_id"],
            ["vehicle.tenant_id", "vehicle.id"],
            name="fk_document_line_vehicle",
            ondelete="RESTRICT",
        ),
        Index(
            "ix_document_line_tenant_id_vehicle_id",
            "tenant_id",
            "vehicle_id",
            postgresql_where=text("vehicle_id IS NOT NULL"),
        ),
    )

    tenant_id: Mapped[UUID] = mapped_column(ForeignKey("tenant.id", ondelete="RESTRICT"))
    document_id: Mapped[UUID] = mapped_column()
    line_no: Mapped[int] = mapped_column(Integer)
    item_id: Mapped[UUID] = mapped_column()
    qty: Mapped[Decimal] = mapped_column(_QTY)
    uom_code: Mapped[str] = mapped_column(Text)
    uom_factor_snapshot: Mapped[Decimal | None] = mapped_column(_QTY)
    qty_base: Mapped[Decimal | None] = mapped_column(_QTY)
    expected_qty_base: Mapped[Decimal | None] = mapped_column(_QTY)
    weight_kg: Mapped[Decimal | None] = mapped_column(_QTY)
    location_from_id: Mapped[UUID | None] = mapped_column()
    location_to_id: Mapped[UUID | None] = mapped_column()
    # The truck a shipment line travels on (backlog F2); NULL on every other kind.
    vehicle_id: Mapped[UUID | None] = mapped_column()
    lot_id: Mapped[UUID | None] = mapped_column()
    note: Mapped[str | None] = mapped_column(Text)
    ai_confidence: Mapped[Decimal | None] = mapped_column(Numeric(5, 4))
