from __future__ import annotations

from uuid import UUID

from sqlalchemy import Boolean, CheckConstraint, ForeignKey, Text, UniqueConstraint, true
from sqlalchemy.dialects.postgresql import CITEXT
from sqlalchemy.orm import Mapped, mapped_column

from app.platform.orm import Base, IdMixin, TimestampMixin


class User(Base, IdMixin, TimestampMixin):
    """Spec §5.1. Email is unique per tenant, case-insensitive (citext)."""

    __tablename__ = "user"
    __table_args__ = (
        UniqueConstraint("tenant_id", "email", name="uq_user_tenant_id_email"),
        UniqueConstraint("tenant_id", "id", name="uq_user_tenant_id_id"),
        CheckConstraint("role IN ('owner', 'admin')", name="role"),
    )

    # No separate tenant_id index: the (tenant_id, email) unique index leads with it.
    tenant_id: Mapped[UUID] = mapped_column(ForeignKey("tenant.id", ondelete="RESTRICT"))
    email: Mapped[str] = mapped_column(CITEXT)
    display_name: Mapped[str] = mapped_column(Text)
    role: Mapped[str] = mapped_column(Text)
    is_active: Mapped[bool] = mapped_column(Boolean, default=True, server_default=true())
    password_hash: Mapped[str | None] = mapped_column(Text)
