from __future__ import annotations

from datetime import datetime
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
    Text,
    UniqueConstraint,
    text,
    true,
)
from sqlalchemy.orm import Mapped, mapped_column

from app.modules.partners.schemas import Address, Contact
from app.platform.json_type import PydanticJSON
from app.platform.orm import Base, IdMixin, TimestampMixin

_ADDRESSES = TypeAdapter(list[Address])
_CONTACTS = TypeAdapter(list[Contact])


class Customer(Base, IdMixin, TimestampMixin):
    """Spec §5.3. RLS by tenant_id."""

    __tablename__ = "customer"
    __table_args__ = (
        UniqueConstraint("tenant_id", "id", name="uq_customer_tenant_id_id"),
        CheckConstraint(
            "kind IN ('municipality', 'healthcare', 'landscaping', 'institution', 'other')",
            name="kind",
        ),
        CheckConstraint("tax_id ~ '^[0-9]{9}$'", name="tax_id"),
        CheckConstraint(
            "payment_terms IN ('immediate', 'net30', 'net45', 'net60', 'net90')",
            name="payment_terms",
        ),
        Index(
            "customer_name_trgm",
            "name",
            postgresql_using="gin",
            postgresql_ops={"name": "gin_trgm_ops"},
        ),
    )

    tenant_id: Mapped[UUID] = mapped_column(ForeignKey("tenant.id", ondelete="RESTRICT"))
    name: Mapped[str] = mapped_column(Text)
    kind: Mapped[str] = mapped_column(Text)
    tax_id: Mapped[str | None] = mapped_column(Text)
    payment_terms: Mapped[str | None] = mapped_column(Text)
    addresses: Mapped[list[Address]] = mapped_column(
        PydanticJSON(_ADDRESSES), default=list, server_default=text("'[]'::jsonb")
    )
    contacts: Mapped[list[Contact]] = mapped_column(
        PydanticJSON(_CONTACTS), default=list, server_default=text("'[]'::jsonb")
    )
    default_quote_validity_days: Mapped[int | None] = mapped_column(Integer)
    is_active: Mapped[bool] = mapped_column(Boolean, default=True, server_default=true())
    created_by: Mapped[UUID | None] = mapped_column()


class Supplier(Base, IdMixin, TimestampMixin):
    """Spec §5.3. RLS by tenant_id."""

    __tablename__ = "supplier"
    __table_args__ = (
        UniqueConstraint("tenant_id", "id", name="uq_supplier_tenant_id_id"),
        CheckConstraint("lead_time_days >= 0", name="lead_time_days"),
        Index(
            "supplier_name_trgm",
            "name",
            postgresql_using="gin",
            postgresql_ops={"name": "gin_trgm_ops"},
        ),
    )

    tenant_id: Mapped[UUID] = mapped_column(ForeignKey("tenant.id", ondelete="RESTRICT"))
    name: Mapped[str] = mapped_column(Text)
    lead_time_days: Mapped[int] = mapped_column(Integer, default=0, server_default=text("0"))
    contacts: Mapped[list[Contact]] = mapped_column(
        PydanticJSON(_CONTACTS), default=list, server_default=text("'[]'::jsonb")
    )
    is_active: Mapped[bool] = mapped_column(Boolean, default=True, server_default=true())
    created_by: Mapped[UUID | None] = mapped_column()


class PartnerNote(Base, IdMixin, TimestampMixin):
    """Backlog D2 (migration 0008): a free-text note on exactly one customer or supplier,
    with its author; soft-deleted. Goes with its partner."""

    __tablename__ = "partner_note"
    __table_args__ = (
        CheckConstraint("(customer_id IS NULL) <> (supplier_id IS NULL)", name="one_partner"),
        CheckConstraint("char_length(body) BETWEEN 1 AND 2000", name="body"),
        ForeignKeyConstraint(
            ["tenant_id", "customer_id"],
            ["customer.tenant_id", "customer.id"],
            name="fk_partner_note_customer",
            ondelete="CASCADE",
        ),
        ForeignKeyConstraint(
            ["tenant_id", "supplier_id"],
            ["supplier.tenant_id", "supplier.id"],
            name="fk_partner_note_supplier",
            ondelete="CASCADE",
        ),
        ForeignKeyConstraint(
            ["tenant_id", "author_user_id"],
            ["user.tenant_id", "user.id"],
            name="fk_partner_note_author",
            ondelete="RESTRICT",
        ),
        Index(
            "ix_partner_note_tenant_id_customer_id",
            "tenant_id",
            "customer_id",
            postgresql_where=text("customer_id IS NOT NULL"),
        ),
        Index(
            "ix_partner_note_tenant_id_supplier_id",
            "tenant_id",
            "supplier_id",
            postgresql_where=text("supplier_id IS NOT NULL"),
        ),
    )

    tenant_id: Mapped[UUID] = mapped_column(ForeignKey("tenant.id", ondelete="RESTRICT"))
    customer_id: Mapped[UUID | None] = mapped_column()
    supplier_id: Mapped[UUID | None] = mapped_column()
    body: Mapped[str] = mapped_column(Text)
    author_user_id: Mapped[UUID] = mapped_column()
    deleted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
