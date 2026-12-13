"""Assistant tables (EX3 Task 3, migration 0012): conversations, messages, turns, pending
actions and the AI call log. Every table is tenant-scoped (RLS ENABLE + FORCE)."""

from __future__ import annotations

from datetime import datetime
from typing import Any
from uuid import UUID

from sqlalchemy import (
    CheckConstraint,
    DateTime,
    ForeignKey,
    ForeignKeyConstraint,
    Index,
    Integer,
    Text,
    UniqueConstraint,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from app.platform.clock import utcnow
from app.platform.orm import Base, IdMixin, TimestampMixin


class Conversation(Base, IdMixin, TimestampMixin):
    """One chat of one user. Its row is the per-conversation lock (`SELECT ... FOR UPDATE`)."""

    __tablename__ = "assistant_conversation"
    __table_args__ = (
        ForeignKeyConstraint(
            ["tenant_id", "user_id"],
            ["user.tenant_id", "user.id"],
            name="fk_assistant_conversation_user",
            ondelete="CASCADE",
        ),
        UniqueConstraint("tenant_id", "id", name="uq_assistant_conversation_tenant_id_id"),
        Index("ix_assistant_conversation_tenant_id_user_id", "tenant_id", "user_id"),
    )

    tenant_id: Mapped[UUID] = mapped_column(
        ForeignKey(
            "tenant.id", name="fk_assistant_conversation_tenant_id_tenant", ondelete="RESTRICT"
        )
    )
    user_id: Mapped[UUID] = mapped_column()
    title: Mapped[str | None] = mapped_column(Text)
    turn_count: Mapped[int] = mapped_column(Integer, default=0, server_default="0")


class Message(Base, IdMixin, TimestampMixin):
    """One opaque Pydantic AI message of a conversation, ordered by `seq`."""

    __tablename__ = "assistant_message"
    __table_args__ = (
        UniqueConstraint("conversation_id", "seq", name="uq_assistant_message_conversation_seq"),
        ForeignKeyConstraint(
            ["tenant_id", "conversation_id"],
            ["assistant_conversation.tenant_id", "assistant_conversation.id"],
            name="fk_assistant_message_conversation",
            ondelete="CASCADE",
        ),
    )

    tenant_id: Mapped[UUID] = mapped_column(
        ForeignKey("tenant.id", name="fk_assistant_message_tenant_id_tenant", ondelete="RESTRICT"),
        index=True,
    )
    conversation_id: Mapped[UUID] = mapped_column()
    turn: Mapped[int] = mapped_column(Integer)
    seq: Mapped[int] = mapped_column(Integer)
    content: Mapped[dict[str, Any]] = mapped_column(JSONB)


class Turn(Base, IdMixin, TimestampMixin):
    """One row per request (a message or a decision batch); `client_key` makes it idempotent."""

    __tablename__ = "assistant_turn"
    __table_args__ = (
        UniqueConstraint("conversation_id", "client_key", name="uq_assistant_turn_client_key"),
        ForeignKeyConstraint(
            ["tenant_id", "conversation_id"],
            ["assistant_conversation.tenant_id", "assistant_conversation.id"],
            name="fk_assistant_turn_conversation",
            ondelete="CASCADE",
        ),
        CheckConstraint("kind IN ('message', 'decision')", name="kind"),
        CheckConstraint(
            "status IN ('running', 'awaiting_approval', 'done', 'failed')", name="status"
        ),
    )

    tenant_id: Mapped[UUID] = mapped_column(
        ForeignKey("tenant.id", name="fk_assistant_turn_tenant_id_tenant", ondelete="RESTRICT"),
        index=True,
    )
    conversation_id: Mapped[UUID] = mapped_column()
    turn: Mapped[int] = mapped_column(Integer)
    kind: Mapped[str] = mapped_column(Text)
    # The user's message for kind='message'; for kind='decision' turns it holds the
    # decision-set fingerprint instead (the replay/mismatch check), not user text.
    user_text: Mapped[str | None] = mapped_column(Text)
    client_key: Mapped[UUID] = mapped_column()
    status: Mapped[str] = mapped_column(Text)
    final_event: Mapped[dict[str, Any] | None] = mapped_column(JSONB)
    started_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    finished_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class PendingAction(Base, IdMixin, TimestampMixin):
    """A write the model proposed, waiting for (or past) the user's decision."""

    __tablename__ = "assistant_pending_action"
    __table_args__ = (
        UniqueConstraint(
            "conversation_id", "tool_call_id", name="uq_assistant_pending_action_tool_call"
        ),
        CheckConstraint(
            "status IN ('pending', 'executing', 'completed', 'failed', 'denied', 'superseded')",
            name="status",
        ),
        CheckConstraint("decision IS NULL OR decision IN ('approve', 'deny')", name="decision"),
        ForeignKeyConstraint(
            ["tenant_id", "conversation_id"],
            ["assistant_conversation.tenant_id", "assistant_conversation.id"],
            name="fk_assistant_pending_action_conversation",
            ondelete="CASCADE",
        ),
    )

    tenant_id: Mapped[UUID] = mapped_column(
        ForeignKey(
            "tenant.id", name="fk_assistant_pending_action_tenant_id_tenant", ondelete="RESTRICT"
        ),
        index=True,
    )
    conversation_id: Mapped[UUID] = mapped_column()
    turn: Mapped[int] = mapped_column(Integer)
    tool_call_id: Mapped[str] = mapped_column(Text)
    tool: Mapped[str] = mapped_column(Text)
    args: Mapped[dict[str, Any]] = mapped_column(JSONB)
    preview: Mapped[dict[str, Any]] = mapped_column(JSONB)
    bound_versions: Mapped[dict[str, Any]] = mapped_column(JSONB)
    invalidates: Mapped[list[str]] = mapped_column(JSONB)
    status: Mapped[str] = mapped_column(Text)
    decision: Mapped[str | None] = mapped_column(Text)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    executing_until: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    outcome: Mapped[dict[str, Any] | None] = mapped_column(JSONB)
    decision_key: Mapped[UUID | None] = mapped_column()


class AiCall(Base, IdMixin, TimestampMixin):
    """One call to the ai-service: latency, tokens and outcome (no prompt text)."""

    __tablename__ = "ai_call"
    __table_args__ = (
        CheckConstraint(
            "outcome IN ('ok', 'timeout', 'error', 'circuit_open', 'model_unavailable')",
            name="outcome",
        ),
        ForeignKeyConstraint(
            ["tenant_id", "conversation_id"],
            ["assistant_conversation.tenant_id", "assistant_conversation.id"],
            name="fk_ai_call_conversation",
            ondelete="SET NULL (conversation_id)",
        ),
        Index("ix_ai_call_tenant_id_conversation_id", "tenant_id", "conversation_id"),
    )

    tenant_id: Mapped[UUID] = mapped_column(
        ForeignKey("tenant.id", name="fk_ai_call_tenant_id_tenant", ondelete="RESTRICT")
    )
    conversation_id: Mapped[UUID | None] = mapped_column()
    agent: Mapped[str] = mapped_column(Text)
    prompt_version: Mapped[str | None] = mapped_column(Text)
    model: Mapped[str | None] = mapped_column(Text)
    # First 12 hex characters of the digest of the weights that answered (None: unknown).
    model_digest: Mapped[str | None] = mapped_column(Text)
    input_tokens: Mapped[int | None] = mapped_column(Integer)
    output_tokens: Mapped[int | None] = mapped_column(Integer)
    latency_ms: Mapped[int] = mapped_column(Integer)
    outcome: Mapped[str] = mapped_column(Text)
    error_code: Mapped[str | None] = mapped_column(Text)
