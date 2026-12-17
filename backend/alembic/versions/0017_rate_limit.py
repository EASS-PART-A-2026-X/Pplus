"""Postgres token-bucket rate limiter (design 03-backend §9).

Revision ID: 0017
Revises: 0016
Create Date: 2026-12-17

Hand-written. `rate_limit_bucket` is an infrastructure table, not a tenant table: login and
the future public endpoints are rate-limited before any tenant or user is known, so it has no
`tenant_id` and no RLS (like `tenant`, it carries no tenant data: only an opaque key such as
`auth.login:203.0.113.7`). One row per key: `tokens` left at `refilled_at`; `expires_at` is
when the bucket would be full again, after which the row is dead weight and `purge_expired`
may delete it. `pplus_app` may read and write it. Downgrade drops the table.
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0017"
down_revision: str | None = "0016"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "rate_limit_bucket",
        sa.Column("bucket_key", sa.Text(), nullable=False),
        sa.Column("tokens", sa.Numeric(12, 4), nullable=False),
        sa.Column("refilled_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.PrimaryKeyConstraint("bucket_key", name="pk_rate_limit_bucket"),
    )
    op.create_index("ix_rate_limit_bucket_expires_at", "rate_limit_bucket", ["expires_at"])
    op.execute("GRANT SELECT, INSERT, UPDATE, DELETE ON rate_limit_bucket TO pplus_app")


def downgrade() -> None:
    op.drop_index("ix_rate_limit_bucket_expires_at", table_name="rate_limit_bucket")
    op.drop_table("rate_limit_bucket")
