"""Assistant tables and audit provenance (EX3 Task 3).

Revision ID: 0012
Revises: 0011
Create Date: 2026-12-12

Hand-written. Five tenant tables for the AI assistant: `assistant_conversation` (also the
per-conversation lock), `assistant_message` (opaque model messages, ordered by `seq`),
`assistant_turn` (one row per request; `(conversation_id, client_key)` is the idempotency
key), `assistant_pending_action` (writes waiting for the user's decision) and `ai_call`
(latency/tokens/outcome of each ai-service call, no prompt text). Every one has `tenant_id`,
timestamps, a `set_updated_at` trigger, RLS ENABLE + FORCE and the `_CURRENT_TENANT` policy.

`audit_log` gains nullable `via` ('user' | 'assistant') and `conversation_id` (no FK: the
audit trail outlives a conversation). Existing rows stay NULL (written before the assistant).
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB

revision: str = "0012"
down_revision: str | None = "0011"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

# Constraint names are given without the `ck_<table>_` prefix: the naming convention adds it.
_CURRENT_TENANT = "NULLIF(current_setting('app.tenant_id', true), '')::uuid"
_TABLES = (
    "assistant_conversation",
    "assistant_message",
    "assistant_turn",
    "assistant_pending_action",
    "ai_call",
)


def _base_columns(table: str) -> list[sa.Column[object]]:
    return [
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column(
            "tenant_id",
            sa.Uuid(),
            sa.ForeignKey("tenant.id", name=f"fk_{table}_tenant_id_tenant", ondelete="RESTRICT"),
            nullable=False,
        ),
    ]


def _stamps() -> list[sa.Column[object]]:
    return [
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
    ]


def _conversation_fk(table: str) -> sa.ForeignKeyConstraint:
    """Tenant-composite FK to the conversation: an FK check bypasses RLS, so a single-column
    FK would let tenant B point at (and cascade from) tenant A's conversation."""
    return sa.ForeignKeyConstraint(
        ["tenant_id", "conversation_id"],
        ["assistant_conversation.tenant_id", "assistant_conversation.id"],
        name=f"fk_{table}_conversation",
        ondelete="CASCADE",
    )


def _create_tables() -> None:
    op.create_table(
        "assistant_conversation",
        *_base_columns("assistant_conversation"),
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("title", sa.Text(), nullable=True),
        sa.Column("turn_count", sa.Integer(), server_default="0", nullable=False),
        *_stamps(),
        sa.ForeignKeyConstraint(
            ["tenant_id", "user_id"],
            ["user.tenant_id", "user.id"],
            name="fk_assistant_conversation_user",
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name="pk_assistant_conversation"),
        sa.UniqueConstraint("tenant_id", "id", name="uq_assistant_conversation_tenant_id_id"),
    )
    op.create_index(
        "ix_assistant_conversation_tenant_id_user_id",
        "assistant_conversation",
        ["tenant_id", "user_id"],
    )

    op.create_table(
        "assistant_message",
        *_base_columns("assistant_message"),
        sa.Column("conversation_id", sa.Uuid(), nullable=False),
        sa.Column("turn", sa.Integer(), nullable=False),
        sa.Column("seq", sa.Integer(), nullable=False),
        sa.Column("content", JSONB(), nullable=False),
        *_stamps(),
        _conversation_fk("assistant_message"),
        sa.PrimaryKeyConstraint("id", name="pk_assistant_message"),
        sa.UniqueConstraint("conversation_id", "seq", name="uq_assistant_message_conversation_seq"),
    )

    op.create_table(
        "assistant_turn",
        *_base_columns("assistant_turn"),
        sa.Column("conversation_id", sa.Uuid(), nullable=False),
        sa.Column("turn", sa.Integer(), nullable=False),
        sa.Column("kind", sa.Text(), nullable=False),
        sa.Column("user_text", sa.Text(), nullable=True),
        sa.Column("client_key", sa.Uuid(), nullable=False),
        sa.Column("status", sa.Text(), nullable=False),
        sa.Column("final_event", JSONB(), nullable=True),
        sa.Column("started_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("finished_at", sa.DateTime(timezone=True), nullable=True),
        *_stamps(),
        sa.CheckConstraint("kind IN ('message', 'decision')", name="kind"),
        sa.CheckConstraint(
            "status IN ('running', 'awaiting_approval', 'done', 'failed')",
            name="status",
        ),
        _conversation_fk("assistant_turn"),
        sa.PrimaryKeyConstraint("id", name="pk_assistant_turn"),
        sa.UniqueConstraint("conversation_id", "client_key", name="uq_assistant_turn_client_key"),
    )

    op.create_table(
        "assistant_pending_action",
        *_base_columns("assistant_pending_action"),
        sa.Column("conversation_id", sa.Uuid(), nullable=False),
        sa.Column("turn", sa.Integer(), nullable=False),
        sa.Column("tool_call_id", sa.Text(), nullable=False),
        sa.Column("tool", sa.Text(), nullable=False),
        sa.Column("args", JSONB(), nullable=False),
        sa.Column("preview", JSONB(), nullable=False),
        sa.Column("bound_versions", JSONB(), nullable=False),
        sa.Column("invalidates", JSONB(), nullable=False),
        sa.Column("status", sa.Text(), nullable=False),
        sa.Column("decision", sa.Text(), nullable=True),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("executing_until", sa.DateTime(timezone=True), nullable=True),
        sa.Column("outcome", JSONB(), nullable=True),
        sa.Column("decision_key", sa.Uuid(), nullable=True),
        *_stamps(),
        sa.CheckConstraint(
            "status IN ('pending', 'executing', 'completed', 'failed', 'denied', 'superseded')",
            name="status",
        ),
        sa.CheckConstraint(
            "decision IS NULL OR decision IN ('approve', 'deny')",
            name="decision",
        ),
        _conversation_fk("assistant_pending_action"),
        sa.PrimaryKeyConstraint("id", name="pk_assistant_pending_action"),
        sa.UniqueConstraint(
            "conversation_id", "tool_call_id", name="uq_assistant_pending_action_tool_call"
        ),
    )

    op.create_table(
        "ai_call",
        *_base_columns("ai_call"),
        sa.Column("conversation_id", sa.Uuid(), nullable=True),
        sa.Column("agent", sa.Text(), nullable=False),
        sa.Column("prompt_version", sa.Text(), nullable=True),
        sa.Column("model", sa.Text(), nullable=True),
        sa.Column("input_tokens", sa.Integer(), nullable=True),
        sa.Column("output_tokens", sa.Integer(), nullable=True),
        sa.Column("latency_ms", sa.Integer(), nullable=False),
        sa.Column("outcome", sa.Text(), nullable=False),
        sa.Column("error_code", sa.Text(), nullable=True),
        *_stamps(),
        sa.CheckConstraint(
            "outcome IN ('ok', 'timeout', 'error', 'circuit_open', 'model_unavailable')",
            name="outcome",
        ),
        sa.PrimaryKeyConstraint("id", name="pk_ai_call"),
    )
    # PG15+: SET NULL only the nullable column, never tenant_id (alembic cannot express it).
    op.execute(
        "ALTER TABLE ai_call ADD CONSTRAINT fk_ai_call_conversation"
        " FOREIGN KEY (tenant_id, conversation_id)"
        " REFERENCES assistant_conversation (tenant_id, id) ON DELETE SET NULL (conversation_id)"
    )
    op.create_index(
        "ix_ai_call_tenant_id_conversation_id", "ai_call", ["tenant_id", "conversation_id"]
    )

    for table in _TABLES[1:4]:
        op.create_index(f"ix_{table}_tenant_id", table, ["tenant_id"])


def _secure_tables() -> None:
    for table in _TABLES:
        op.execute(
            f"CREATE TRIGGER trg_{table}_set_updated_at BEFORE UPDATE ON {table}"
            " FOR EACH ROW EXECUTE FUNCTION set_updated_at()"
        )
        op.execute(f"ALTER TABLE {table} ENABLE ROW LEVEL SECURITY")
        op.execute(f"ALTER TABLE {table} FORCE ROW LEVEL SECURITY")
        op.execute(
            f"CREATE POLICY tenant_isolation ON {table}"
            f" USING (tenant_id = {_CURRENT_TENANT})"
            f" WITH CHECK (tenant_id = {_CURRENT_TENANT})"
        )


def upgrade() -> None:
    _create_tables()
    _secure_tables()
    op.add_column("audit_log", sa.Column("via", sa.Text(), nullable=True))
    op.add_column("audit_log", sa.Column("conversation_id", sa.Uuid(), nullable=True))
    op.create_check_constraint("via", "audit_log", "via IN ('user', 'assistant')")


def downgrade() -> None:
    # Dropping a table takes its policy, trigger and indexes with it; children first.
    op.drop_constraint("via", "audit_log", type_="check")
    op.drop_column("audit_log", "conversation_id")
    op.drop_column("audit_log", "via")
    for table in reversed(_TABLES):
        op.drop_table(table)
