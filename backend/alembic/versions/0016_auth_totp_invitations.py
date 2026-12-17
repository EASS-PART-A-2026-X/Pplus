"""TOTP, recovery codes, invitations and password-reset links (B3, B4).

Revision ID: 0016
Revises: 0015
Create Date: 2026-12-17

Hand-written. `user` gains the TOTP state (0003 had none): `totp_secret` (the active base32
secret), `totp_pending_secret` (set by enrolment, promoted by confirmation), `totp_enabled_at`
and `totp_last_step` (the 30-second step of the last accepted code, so a code cannot be
replayed). `session` gains `mfa_verified_at` (NULL = pending second factor; every session that
already exists is back-filled as verified) and `mfa_failed_attempts` (the session is revoked
after five wrong codes). New tenant tables, each with RLS ENABLE + FORCE, the standard tenant
policy, `updated_at` trigger and composite FKs to `user` that keep a row inside its tenant:
`recovery_code`, `invitation` and `password_reset`. Only SHA-256 hashes of codes and tokens
are stored. Downgrade drops the tables and the columns.
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0016"
down_revision: str | None = "0015"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_CURRENT_TENANT = "NULLIF(current_setting('app.tenant_id', true), '')::uuid"
_TABLES = ("recovery_code", "invitation", "password_reset")


def _ts(name: str, *, nullable: bool = False) -> sa.Column[object]:
    return sa.Column(name, sa.DateTime(timezone=True), nullable=nullable)


def _tenant_col(table: str) -> sa.Column[object]:
    return sa.Column(
        "tenant_id",
        sa.Uuid(),
        sa.ForeignKey("tenant.id", name=f"fk_{table}_tenant_id_tenant", ondelete="RESTRICT"),
        nullable=False,
    )


def _user_fk(table: str, column: str, *, ondelete: str) -> sa.ForeignKeyConstraint:
    return sa.ForeignKeyConstraint(
        ["tenant_id", column],
        ["user.tenant_id", "user.id"],
        name=f"fk_{table}_{column}_user",
        ondelete=ondelete,
    )


def _secure(table: str) -> None:
    op.execute(
        f"CREATE TRIGGER trg_{table}_set_updated_at BEFORE UPDATE ON {table}"
        " FOR EACH ROW EXECUTE FUNCTION set_updated_at()"
    )
    op.execute(f"ALTER TABLE {table} ENABLE ROW LEVEL SECURITY")
    op.execute(f"ALTER TABLE {table} FORCE ROW LEVEL SECURITY")
    op.execute(
        f"CREATE POLICY tenant_isolation ON {table}"
        f" USING (tenant_id = {_CURRENT_TENANT}) WITH CHECK (tenant_id = {_CURRENT_TENANT})"
    )


def upgrade() -> None:
    op.add_column("user", sa.Column("totp_secret", sa.Text(), nullable=True))
    op.add_column("user", sa.Column("totp_pending_secret", sa.Text(), nullable=True))
    op.add_column("user", _ts("totp_enabled_at", nullable=True))
    op.add_column("user", sa.Column("totp_last_step", sa.BigInteger(), nullable=True))

    op.add_column("session", _ts("mfa_verified_at", nullable=True))
    op.add_column(
        "session",
        sa.Column("mfa_failed_attempts", sa.SmallInteger(), server_default="0", nullable=False),
    )
    # Sessions that exist now passed everything they had to pass (no TOTP existed).
    op.execute("UPDATE session SET mfa_verified_at = created_at")

    op.create_table(
        "recovery_code",
        sa.Column("id", sa.Uuid(), nullable=False),
        _tenant_col("recovery_code"),
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("code_hash", sa.Text(), nullable=False),
        _ts("used_at", nullable=True),
        _ts("created_at"),
        _ts("updated_at"),
        _user_fk("recovery_code", "user_id", ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id", name="pk_recovery_code"),
        sa.UniqueConstraint("tenant_id", "code_hash", name="uq_recovery_code_tenant_id_code_hash"),
    )
    op.create_index("ix_recovery_code_tenant_id_user_id", "recovery_code", ["tenant_id", "user_id"])

    op.create_table(
        "invitation",
        sa.Column("id", sa.Uuid(), nullable=False),
        _tenant_col("invitation"),
        sa.Column("email", postgresql.CITEXT(), nullable=False),
        sa.Column("role", sa.Text(), nullable=False),
        sa.Column("token_hash", sa.Text(), nullable=False),
        sa.Column("invited_by", sa.Uuid(), nullable=False),
        _ts("expires_at"),
        _ts("accepted_at", nullable=True),
        _ts("revoked_at", nullable=True),
        _ts("created_at"),
        _ts("updated_at"),
        sa.CheckConstraint("role IN ('owner', 'admin')", name="ck_invitation_role"),
        _user_fk("invitation", "invited_by", ondelete="RESTRICT"),
        sa.PrimaryKeyConstraint("id", name="pk_invitation"),
        sa.UniqueConstraint("token_hash", name="uq_invitation_token_hash"),
    )
    op.create_index("ix_invitation_tenant_id_email", "invitation", ["tenant_id", "email"])

    op.create_table(
        "password_reset",
        sa.Column("id", sa.Uuid(), nullable=False),
        _tenant_col("password_reset"),
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("token_hash", sa.Text(), nullable=False),
        sa.Column("created_by", sa.Uuid(), nullable=False),
        _ts("expires_at"),
        _ts("used_at", nullable=True),
        _ts("created_at"),
        _ts("updated_at"),
        _user_fk("password_reset", "user_id", ondelete="CASCADE"),
        _user_fk("password_reset", "created_by", ondelete="RESTRICT"),
        sa.PrimaryKeyConstraint("id", name="pk_password_reset"),
        sa.UniqueConstraint("token_hash", name="uq_password_reset_token_hash"),
    )
    op.create_index(
        "ix_password_reset_tenant_id_user_id", "password_reset", ["tenant_id", "user_id"]
    )

    for table in _TABLES:
        _secure(table)


def downgrade() -> None:
    op.drop_index("ix_password_reset_tenant_id_user_id", table_name="password_reset")
    op.drop_table("password_reset")
    op.drop_index("ix_invitation_tenant_id_email", table_name="invitation")
    op.drop_table("invitation")
    op.drop_index("ix_recovery_code_tenant_id_user_id", table_name="recovery_code")
    op.drop_table("recovery_code")
    op.drop_column("session", "mfa_failed_attempts")
    op.drop_column("session", "mfa_verified_at")
    op.drop_column("user", "totp_last_step")
    op.drop_column("user", "totp_enabled_at")
    op.drop_column("user", "totp_pending_secret")
    op.drop_column("user", "totp_secret")
