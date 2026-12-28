from __future__ import annotations

from datetime import datetime
from uuid import UUID

from sqlalchemy import (
    BigInteger,
    Boolean,
    CheckConstraint,
    DateTime,
    ForeignKey,
    ForeignKeyConstraint,
    Index,
    SmallInteger,
    Text,
    UniqueConstraint,
    true,
)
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
    # B3. `totp_pending_secret` is set by enrolment and becomes `totp_secret` on confirmation;
    # `totp_last_step` is the 30-second step of the last accepted code (no replay).
    totp_secret: Mapped[str | None] = mapped_column(Text)
    totp_pending_secret: Mapped[str | None] = mapped_column(Text)
    totp_enabled_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    totp_last_step: Mapped[int | None] = mapped_column(BigInteger)


class UserSession(Base, IdMixin, TimestampMixin):
    """A login session (B2). The cookie holds the raw token; only its SHA-256 is stored."""

    __tablename__ = "session"
    __table_args__ = (
        ForeignKeyConstraint(
            ["tenant_id", "user_id"],
            ["user.tenant_id", "user.id"],
            name="fk_session_user",
            ondelete="CASCADE",
        ),
        UniqueConstraint("token_hash", name="uq_session_token_hash"),
        Index("ix_session_tenant_id_user_id", "tenant_id", "user_id"),
    )

    tenant_id: Mapped[UUID] = mapped_column(ForeignKey("tenant.id", ondelete="RESTRICT"))
    user_id: Mapped[UUID]
    token_hash: Mapped[str] = mapped_column(Text)
    csrf_token: Mapped[str] = mapped_column(Text)
    last_seen_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    idle_expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    revoked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    ip_address: Mapped[str | None] = mapped_column(Text)
    user_agent: Mapped[str | None] = mapped_column(Text)
    # B3: NULL while the second factor is still owed; only a few routes accept such a session.
    mfa_verified_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    mfa_failed_attempts: Mapped[int] = mapped_column(SmallInteger, default=0, server_default="0")


class RecoveryCode(Base, IdMixin, TimestampMixin):
    """A single-use recovery code of a user (B3); only its SHA-256 is stored."""

    __tablename__ = "recovery_code"
    __table_args__ = (
        ForeignKeyConstraint(
            ["tenant_id", "user_id"],
            ["user.tenant_id", "user.id"],
            name="fk_recovery_code_user_id_user",
            ondelete="CASCADE",
        ),
        UniqueConstraint("tenant_id", "code_hash", name="uq_recovery_code_tenant_id_code_hash"),
        Index("ix_recovery_code_tenant_id_user_id", "tenant_id", "user_id"),
    )

    tenant_id: Mapped[UUID] = mapped_column(ForeignKey("tenant.id", ondelete="RESTRICT"))
    user_id: Mapped[UUID]
    code_hash: Mapped[str] = mapped_column(Text)
    used_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class Invitation(Base, IdMixin, TimestampMixin):
    """A single-use, 24-hour invitation to join the tenant (B4)."""

    __tablename__ = "invitation"
    __table_args__ = (
        CheckConstraint("role IN ('owner', 'admin')", name="role"),
        ForeignKeyConstraint(
            ["tenant_id", "invited_by"],
            ["user.tenant_id", "user.id"],
            name="fk_invitation_invited_by_user",
            ondelete="RESTRICT",
        ),
        UniqueConstraint("token_hash", name="uq_invitation_token_hash"),
        Index("ix_invitation_tenant_id_email", "tenant_id", "email"),
    )

    tenant_id: Mapped[UUID] = mapped_column(ForeignKey("tenant.id", ondelete="RESTRICT"))
    email: Mapped[str] = mapped_column(CITEXT)
    role: Mapped[str] = mapped_column(Text)
    token_hash: Mapped[str] = mapped_column(Text)
    invited_by: Mapped[UUID]
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    accepted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    revoked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class PasswordReset(Base, IdMixin, TimestampMixin):
    """A single-use, 24-hour password-reset link issued by an admin (B4)."""

    __tablename__ = "password_reset"
    __table_args__ = (
        ForeignKeyConstraint(
            ["tenant_id", "user_id"],
            ["user.tenant_id", "user.id"],
            name="fk_password_reset_user_id_user",
            ondelete="CASCADE",
        ),
        ForeignKeyConstraint(
            ["tenant_id", "created_by"],
            ["user.tenant_id", "user.id"],
            name="fk_password_reset_created_by_user",
            ondelete="RESTRICT",
        ),
        UniqueConstraint("token_hash", name="uq_password_reset_token_hash"),
        Index("ix_password_reset_tenant_id_user_id", "tenant_id", "user_id"),
    )

    tenant_id: Mapped[UUID] = mapped_column(ForeignKey("tenant.id", ondelete="RESTRICT"))
    user_id: Mapped[UUID]
    token_hash: Mapped[str] = mapped_column(Text)
    created_by: Mapped[UUID]
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    used_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
