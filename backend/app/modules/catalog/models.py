from __future__ import annotations

from datetime import datetime
from decimal import Decimal
from uuid import UUID

from pydantic import TypeAdapter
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
    func,
    text,
    true,
)
from sqlalchemy.dialects.postgresql import ARRAY
from sqlalchemy.orm import Mapped, mapped_column

from app.modules.catalog.schemas import ItemSpec, PriceTier
from app.platform.json_type import PydanticJSON
from app.platform.orm import Base, IdMixin, TimestampMixin, VersionMixin

_QTY = Numeric(18, 6)


class Category(Base, IdMixin, TimestampMixin):
    """Spec §5.2. RLS by tenant_id."""

    __tablename__ = "category"
    __table_args__ = (
        UniqueConstraint("tenant_id", "slug", name="uq_category_tenant_id_slug"),
        UniqueConstraint("tenant_id", "id", name="uq_category_tenant_id_id"),
    )

    # No separate tenant_id index: the (tenant_id, slug) unique index leads with it.
    tenant_id: Mapped[UUID] = mapped_column(ForeignKey("tenant.id", ondelete="RESTRICT"))
    slug: Mapped[str] = mapped_column(Text)
    name_he: Mapped[str] = mapped_column(Text)
    name_en: Mapped[str | None] = mapped_column(Text)
    sort: Mapped[int] = mapped_column(Integer, default=0, server_default=text("0"))
    photo_file_id: Mapped[UUID | None] = mapped_column()
    created_by: Mapped[UUID | None] = mapped_column()


class Uom(Base, IdMixin, TimestampMixin):
    """Spec §5.2. (tenant_id, code) is the target of the composite FKs."""

    __tablename__ = "uom"
    __table_args__ = (
        UniqueConstraint("tenant_id", "code", name="uq_uom_tenant_id_code"),
        CheckConstraint("code ~ '^[a-z_]{1,16}$'", name="code"),
        CheckConstraint("precision BETWEEN 0 AND 6", name="precision"),
    )

    tenant_id: Mapped[UUID] = mapped_column(ForeignKey("tenant.id", ondelete="RESTRICT"))
    code: Mapped[str] = mapped_column(Text)
    name_he: Mapped[str] = mapped_column(Text)
    name_en: Mapped[str | None] = mapped_column(Text)
    precision: Mapped[int] = mapped_column(SmallInteger, default=0, server_default=text("0"))
    is_weight: Mapped[bool] = mapped_column(Boolean, default=False, server_default=false())


class Item(Base, IdMixin, TimestampMixin, VersionMixin):
    """Spec §5.2. `search_text` is maintained by the `item_search_text` trigger."""

    __tablename__ = "item"
    __table_args__ = (
        ForeignKeyConstraint(
            ["tenant_id", "base_uom_code"],
            ["uom.tenant_id", "uom.code"],
            name="fk_item_base_uom",
            ondelete="RESTRICT",
        ),
        ForeignKeyConstraint(
            ["tenant_id", "display_uom_code"],
            ["uom.tenant_id", "uom.code"],
            name="fk_item_display_uom",
            ondelete="RESTRICT",
        ),
        ForeignKeyConstraint(
            ["tenant_id", "category_id"],
            ["category.tenant_id", "category.id"],
            name="fk_item_category",
            ondelete="RESTRICT",
        ),
        UniqueConstraint("tenant_id", "id", name="uq_item_tenant_id_id"),
        CheckConstraint("reorder_policy IN ('manual', 'computed')", name="reorder_policy"),
        Index("item_sku_ci_uq", "tenant_id", func.lower(text("sku")), unique=True),
        Index(
            "item_barcode_uq",
            "tenant_id",
            "barcode",
            unique=True,
            postgresql_where=text("barcode IS NOT NULL"),
        ),
        Index(
            "item_search_trgm",
            "search_text",
            postgresql_using="gin",
            postgresql_ops={"search_text": "gin_trgm_ops"},
        ),
    )

    tenant_id: Mapped[UUID] = mapped_column(ForeignKey("tenant.id", ondelete="RESTRICT"))
    sku: Mapped[str] = mapped_column(Text)
    name_he: Mapped[str] = mapped_column(Text)
    name_en: Mapped[str | None] = mapped_column(Text)
    category_id: Mapped[UUID] = mapped_column()
    base_uom_code: Mapped[str] = mapped_column(Text)
    display_uom_code: Mapped[str] = mapped_column(Text)
    barcode: Mapped[str | None] = mapped_column(Text)
    spec: Mapped[ItemSpec] = mapped_column(
        PydanticJSON(ItemSpec), default=ItemSpec, server_default=text("'{}'::jsonb")
    )
    reorder_point: Mapped[Decimal] = mapped_column(
        _QTY, default=Decimal(0), server_default=text("0")
    )
    safety_stock: Mapped[Decimal] = mapped_column(
        _QTY, default=Decimal(0), server_default=text("0")
    )
    lead_time_days: Mapped[int] = mapped_column(Integer, default=0, server_default=text("0"))
    reorder_policy: Mapped[str] = mapped_column(
        Text, default="manual", server_default=text("'manual'")
    )
    is_active: Mapped[bool] = mapped_column(Boolean, default=True, server_default=true())
    is_published: Mapped[bool] = mapped_column(Boolean, default=False, server_default=false())
    published_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    price_tiers: Mapped[list[PriceTier]] = mapped_column(
        PydanticJSON(TypeAdapter(list[PriceTier])),
        default=list,
        server_default=text("'[]'::jsonb"),
    )
    sector_tags: Mapped[list[str]] = mapped_column(
        ARRAY(Text), default=list, server_default=text("'{}'")
    )
    tracks_lots: Mapped[bool] = mapped_column(Boolean, default=False, server_default=false())
    search_text: Mapped[str | None] = mapped_column(Text)
    created_by: Mapped[UUID | None] = mapped_column()


class ItemUom(Base, IdMixin, TimestampMixin):
    """Spec §5.2: one row per unit in an item's conversion tree."""

    __tablename__ = "item_uom"
    __table_args__ = (
        ForeignKeyConstraint(
            ["tenant_id", "uom_code"],
            ["uom.tenant_id", "uom.code"],
            name="fk_item_uom_uom",
            ondelete="RESTRICT",
        ),
        ForeignKeyConstraint(
            ["tenant_id", "item_id"],
            ["item.tenant_id", "item.id"],
            name="fk_item_uom_item",
            ondelete="CASCADE",
        ),
        UniqueConstraint("item_id", "uom_code", name="uq_item_uom_item_id_uom_code"),
        CheckConstraint("rounding IN ('nearest', 'up', 'down')", name="rounding"),
        Index(
            "item_uom_one_base",
            "item_id",
            unique=True,
            postgresql_where=text("parent_uom_code IS NULL"),
        ),
    )

    tenant_id: Mapped[UUID] = mapped_column(ForeignKey("tenant.id", ondelete="RESTRICT"))
    item_id: Mapped[UUID] = mapped_column()
    uom_code: Mapped[str] = mapped_column(Text)
    parent_uom_code: Mapped[str | None] = mapped_column(Text)
    factor_to_parent: Mapped[Decimal | None] = mapped_column(_QTY)
    factor_to_base: Mapped[Decimal] = mapped_column(_QTY)
    rounding: Mapped[str] = mapped_column(Text, default="nearest", server_default=text("'nearest'"))
    sort: Mapped[int] = mapped_column(Integer)
