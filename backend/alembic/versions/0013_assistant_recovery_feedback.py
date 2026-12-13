"""Assistant recovery, cancel and feedback (EX3 hardening, WS3).

Revision ID: 0013
Revises: 0012
Create Date: 2026-12-13

Hand-written.
- `assistant_turn.heartbeat_at`: the producer of a running turn stamps it every few seconds, so a
  crashed producer is noticed in seconds instead of after the whole AI budget.
- `assistant_turn.cancel_requested`: the cancel endpoint sets it; the producer reads it on its beat.
- `assistant_turn.status` and `ai_call.outcome` gain `cancelled` (a turn the user stopped).
- `assistant_message` gets `UNIQUE (tenant_id, id)`: the target of the tenant-composite FK of the
  new `assistant_feedback` table (a thumbs up/down and a short comment per user and answer).
  Like every tenant table it has `tenant_id`, timestamps, the `set_updated_at` trigger,
  RLS ENABLE + FORCE and the `_CURRENT_TENANT` policy.
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0013"
down_revision: str | None = "0012"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_CURRENT_TENANT = "NULLIF(current_setting('app.tenant_id', true), '')::uuid"
_TABLE = "assistant_feedback"


def upgrade() -> None:
    op.add_column("assistant_turn", sa.Column("heartbeat_at", sa.DateTime(timezone=True)))
    op.add_column(
        "assistant_turn",
        sa.Column("cancel_requested", sa.Boolean(), server_default=sa.false(), nullable=False),
    )
    op.drop_constraint("status", "assistant_turn", type_="check")
    op.create_check_constraint(
        "status",
        "assistant_turn",
        "status IN ('running', 'awaiting_approval', 'done', 'failed', 'cancelled')",
    )
    op.drop_constraint("outcome", "ai_call", type_="check")
    op.create_check_constraint(
        "outcome",
        "ai_call",
        "outcome IN ('ok', 'timeout', 'error', 'circuit_open', 'model_unavailable', 'cancelled')",
    )
    op.create_unique_constraint(
        "uq_assistant_message_tenant_id_id", "assistant_message", ["tenant_id", "id"]
    )

    op.create_table(
        _TABLE,
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column(
            "tenant_id",
            sa.Uuid(),
            sa.ForeignKey(
                "tenant.id", name="fk_assistant_feedback_tenant_id_tenant", ondelete="RESTRICT"
            ),
            nullable=False,
        ),
        sa.Column("conversation_id", sa.Uuid(), nullable=False),
        sa.Column("message_id", sa.Uuid(), nullable=False),
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("rating", sa.Text(), nullable=False),
        sa.Column("comment", sa.Text(), nullable=True),
        sa.Column("prompt_version", sa.Text(), nullable=True),
        sa.Column("model", sa.Text(), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.CheckConstraint("rating IN ('up', 'down')", name="rating"),
        sa.CheckConstraint("comment IS NULL OR char_length(comment) <= 500", name="comment"),
        sa.ForeignKeyConstraint(
            ["tenant_id", "message_id"],
            ["assistant_message.tenant_id", "assistant_message.id"],
            name="fk_assistant_feedback_message",
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["tenant_id", "conversation_id"],
            ["assistant_conversation.tenant_id", "assistant_conversation.id"],
            name="fk_assistant_feedback_conversation",
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["tenant_id", "user_id"],
            ["user.tenant_id", "user.id"],
            name="fk_assistant_feedback_user",
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name="pk_assistant_feedback"),
        sa.UniqueConstraint("message_id", "user_id", name="uq_assistant_feedback_message_user"),
    )
    op.create_index(
        "ix_assistant_feedback_tenant_id_conversation_id",
        _TABLE,
        ["tenant_id", "conversation_id"],
    )
    op.create_index("ix_assistant_feedback_tenant_id_user_id", _TABLE, ["tenant_id", "user_id"])
    op.execute(
        f"CREATE TRIGGER trg_{_TABLE}_set_updated_at BEFORE UPDATE ON {_TABLE}"
        " FOR EACH ROW EXECUTE FUNCTION set_updated_at()"
    )
    op.execute(f"ALTER TABLE {_TABLE} ENABLE ROW LEVEL SECURITY")
    op.execute(f"ALTER TABLE {_TABLE} FORCE ROW LEVEL SECURITY")
    op.execute(
        f"CREATE POLICY tenant_isolation ON {_TABLE}"
        f" USING (tenant_id = {_CURRENT_TENANT})"
        f" WITH CHECK (tenant_id = {_CURRENT_TENANT})"
    )


def downgrade() -> None:
    op.drop_table(_TABLE)
    op.drop_constraint("uq_assistant_message_tenant_id_id", "assistant_message", type_="unique")
    # A cancelled turn is a failed one before this revision.
    op.execute("UPDATE ai_call SET outcome = 'error' WHERE outcome = 'cancelled'")
    op.drop_constraint("outcome", "ai_call", type_="check")
    op.create_check_constraint(
        "outcome",
        "ai_call",
        "outcome IN ('ok', 'timeout', 'error', 'circuit_open', 'model_unavailable')",
    )
    op.execute("UPDATE assistant_turn SET status = 'failed' WHERE status = 'cancelled'")
    op.drop_constraint("status", "assistant_turn", type_="check")
    op.create_check_constraint(
        "status",
        "assistant_turn",
        "status IN ('running', 'awaiting_approval', 'done', 'failed')",
    )
    op.drop_column("assistant_turn", "cancel_requested")
    op.drop_column("assistant_turn", "heartbeat_at")
