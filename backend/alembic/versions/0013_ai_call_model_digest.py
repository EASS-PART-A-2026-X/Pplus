"""Record the model digest of each ai-service call (EX3 hardening, WS4).

Revision ID: 0013
Revises: 0012
Create Date: 2026-12-13

Hand-written. `ai_call` already records `prompt_version` and `model`; this adds `model_digest`,
the first 12 hex characters of the digest of the weights that answered (what `ollama list`
shows). Nullable: calls made before this migration, calls that failed before a model was
chosen, and the scripted test model have none. No backfill; RLS and triggers are unchanged
(they are per table, not per column).
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0013"
down_revision: str | None = "0012"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("ai_call", sa.Column("model_digest", sa.Text(), nullable=True))


def downgrade() -> None:
    op.drop_column("ai_call", "model_digest")
