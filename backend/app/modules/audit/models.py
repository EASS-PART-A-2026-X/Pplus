from __future__ import annotations

from datetime import datetime
from typing import Any
from uuid import UUID

from sqlalchemy import CheckConstraint, DateTime, ForeignKey, ForeignKeyConstraint, Index, Text
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from app.platform.clock import utcnow
from app.platform.orm import Base, IdMixin


class AuditLog(Base, IdMixin):
    """Spec §5.6. `diff` is `{field: {from, to}}`; written in the same transaction."""

    __tablename__ = "audit_log"
    __table_args__ = (
        CheckConstraint("via IN ('user', 'assistant')", name="via"),
        ForeignKeyConstraint(
            ["tenant_id", "user_id"],
            ["user.tenant_id", "user.id"],
            name="fk_audit_log_user",
            ondelete="RESTRICT",
        ),
    )

    # Indexed through the composite lookup index below.
    tenant_id: Mapped[UUID] = mapped_column(ForeignKey("tenant.id", ondelete="RESTRICT"))
    entity: Mapped[str] = mapped_column(Text)
    entity_id: Mapped[UUID] = mapped_column()
    action: Mapped[str] = mapped_column(Text)
    diff: Mapped[dict[str, Any]] = mapped_column(JSONB)
    user_id: Mapped[UUID | None] = mapped_column()
    request_id: Mapped[str | None] = mapped_column(Text)
    via: Mapped[str | None] = mapped_column(Text)
    conversation_id: Mapped[UUID | None] = mapped_column()
    at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)


Index(
    "ix_audit_log_tenant_id_entity_entity_id_at",
    AuditLog.tenant_id,
    AuditLog.entity,
    AuditLog.entity_id,
    AuditLog.at.desc(),
)
