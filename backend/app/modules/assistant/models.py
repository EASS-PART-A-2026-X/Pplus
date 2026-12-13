"""Assistant tables (EX3 Task 3, migration 0012): conversations, messages, turns, pending
actions and the AI call log. Every table is tenant-scoped (RLS ENABLE + FORCE)."""

from __future__ import annotations

from datetime import datetime
from typing import Any
from uuid import UUID

from sqlalchemy import (
    Boolean,
    CheckConstraint,
    DateTime,
    ForeignKey,
    ForeignKeyConstraint,
    Index,
    Integer,
    Text,
    UniqueConstraint,
    false,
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
        # The target of the tenant-composite FK of `assistant_feedback`.
        UniqueConstraint("tenant_id", "id", name="uq_assistant_message_tenant_id_id"),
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
            "status IN ('running', 'awaiting_approval', 'done', 'failed', 'cancelled')",
            name="status",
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
    # The producer of a `running` turn stamps this every few seconds; silence means it crashed.
    heartbeat_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    # Set by the cancel endpoint; the producer sees it on its next beat (or at once, in-process).
    cancel_requested: Mapped[bool] = mapped_column(Boolean, default=False, server_default=false())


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
            "outcome IN ('ok', 'timeout', 'error', 'circuit_open', 'model_unavailable',"
            " 'cancelled')",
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


class Feedback(Base, IdMixin, TimestampMixin):
    """A user's thumbs up/down (and short comment) on one assistant answer (migration 0013).

    One row per (message, user); `prompt_version` and `model` come from the `ai_call` that
    produced the answer, when it can be found.
    """

    __tablename__ = "assistant_feedback"
    __table_args__ = (
        UniqueConstraint("message_id", "user_id", name="uq_assistant_feedback_message_user"),
        CheckConstraint("rating IN ('up', 'down')", name="rating"),
        CheckConstraint("comment IS NULL OR char_length(comment) <= 500", name="comment"),
        ForeignKeyConstraint(
            ["tenant_id", "message_id"],
            ["assistant_message.tenant_id", "assistant_message.id"],
            name="fk_assistant_feedback_message",
            ondelete="CASCADE",
        ),
        ForeignKeyConstraint(
            ["tenant_id", "conversation_id"],
            ["assistant_conversation.tenant_id", "assistant_conversation.id"],
            name="fk_assistant_feedback_conversation",
            ondelete="CASCADE",
        ),
        ForeignKeyConstraint(
            ["tenant_id", "user_id"],
            ["user.tenant_id", "user.id"],
            name="fk_assistant_feedback_user",
            ondelete="CASCADE",
        ),
        Index("ix_assistant_feedback_tenant_id_conversation_id", "tenant_id", "conversation_id"),
        Index("ix_assistant_feedback_tenant_id_user_id", "tenant_id", "user_id"),
    )

    tenant_id: Mapped[UUID] = mapped_column(
        ForeignKey("tenant.id", name="fk_assistant_feedback_tenant_id_tenant", ondelete="RESTRICT")
    )
    conversation_id: Mapped[UUID] = mapped_column()
    message_id: Mapped[UUID] = mapped_column()
    user_id: Mapped[UUID] = mapped_column()
    rating: Mapped[str] = mapped_column(Text)
    comment: Mapped[str | None] = mapped_column(Text)
    prompt_version: Mapped[str | None] = mapped_column(Text)
    model: Mapped[str | None] = mapped_column(Text)
