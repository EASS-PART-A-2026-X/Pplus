"""Login sessions (B2).

Revision ID: 0015
Revises: 0014
Create Date: 2026-12-17

Hand-written. `user.password_hash` already exists (0003, nullable: seeded and dev users have
none until a password is set), so this adds only the tenant table `session`: one row per
login. The cookie carries the raw token; only its SHA-256 (`token_hash`, unique) is stored.
`expires_at` is the 30-day absolute limit, `idle_expires_at` the sliding 12-hour limit,
`revoked_at` is set by logout. `csrf_token` is the double-submit value of the session.
RLS ENABLE + FORCE with the standard tenant policy; the composite FK to `user` keeps a session
inside its user's tenant. Downgrade drops the table (its policy and trigger go with it).
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0015"
down_revision: str | None = "0014"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_CURRENT_TENANT = "NULLIF(current_setting('app.tenant_id', true), '')::uuid"


def _ts(name: str, *, nullable: bool = False) -> sa.Column[object]:
    return sa.Column(name, sa.DateTime(timezone=True), nullable=nullable)


def upgrade() -> None:
    op.create_table(
        "session",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column(
            "tenant_id",
            sa.Uuid(),
            sa.ForeignKey("tenant.id", name="fk_session_tenant_id_tenant", ondelete="RESTRICT"),
            nullable=False,
        ),
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("token_hash", sa.Text(), nullable=False),
        sa.Column("csrf_token", sa.Text(), nullable=False),
        _ts("last_seen_at"),
        _ts("expires_at"),
        _ts("idle_expires_at"),
        _ts("revoked_at", nullable=True),
        sa.Column("ip_address", sa.Text(), nullable=True),
        sa.Column("user_agent", sa.Text(), nullable=True),
        _ts("created_at"),
        _ts("updated_at"),
        sa.ForeignKeyConstraint(
            ["tenant_id", "user_id"],
            ["user.tenant_id", "user.id"],
            name="fk_session_user",
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name="pk_session"),
        sa.UniqueConstraint("token_hash", name="uq_session_token_hash"),
    )
    op.create_index("ix_session_tenant_id_user_id", "session", ["tenant_id", "user_id"])
    op.execute(
        "CREATE TRIGGER trg_session_set_updated_at BEFORE UPDATE ON session"
        " FOR EACH ROW EXECUTE FUNCTION set_updated_at()"
    )
    op.execute("ALTER TABLE session ENABLE ROW LEVEL SECURITY")
    op.execute("ALTER TABLE session FORCE ROW LEVEL SECURITY")
    op.execute(
        "CREATE POLICY tenant_isolation ON session"
        f" USING (tenant_id = {_CURRENT_TENANT}) WITH CHECK (tenant_id = {_CURRENT_TENANT})"
    )


def downgrade() -> None:
    op.drop_index("ix_session_tenant_id_user_id", table_name="session")
    op.drop_table("session")
