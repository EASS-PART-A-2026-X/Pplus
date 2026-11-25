from __future__ import annotations

from uuid import UUID

from pydantic import TypeAdapter
from sqlalchemy import (
    Boolean,
    CheckConstraint,
    ForeignKey,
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
