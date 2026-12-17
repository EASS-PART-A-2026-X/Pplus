"""API models of the assistant: conversations, messages, pending actions and SSE events."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime
from typing import Annotated, Any, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field

from app.ai_client.schemas import ChatRequest, PageContext, PreviewLine, ResumeRequest
from app.modules.identity.schemas import Principal
from app.platform.messages import message
from app.platform.openapi_examples import examples_for


class Out(BaseModel):
    model_config = ConfigDict(extra="forbid", from_attributes=True)


class MessageIn(BaseModel):
    model_config = ConfigDict(extra="forbid", json_schema_extra=examples_for("MessageIn"))

    text: Annotated[str, Field(min_length=1, max_length=4000)]
    page: PageContext | None = None


class DecisionIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    tool_call_id: Annotated[str, Field(min_length=1, max_length=200)]
    approved: bool


class DecisionsIn(BaseModel):
    """The user's approve/deny answers for every open action card of one turn."""

    model_config = ConfigDict(extra="forbid", json_schema_extra=examples_for("DecisionsIn"))

    turn: Annotated[int, Field(ge=1)]
    decisions: Annotated[list[DecisionIn], Field(max_length=50)]


class ConversationOut(Out):
    id: UUID
    title: str | None
    created_at: datetime


class PreviewOut(Out):
    title_he: str
    title_en: str
    lines: list[PreviewLine]
    confirm_label_he: str
    danger: bool = False


class PendingActionOut(Out):
    id: UUID
    turn: int
    tool_call_id: str
    tool: str
    preview: PreviewOut
    invalidates: list[str]
    status: str
    expires_at: datetime
    # Set once a batch has leased the card: lets a client show it as running and, after the
    # lease lapses (`executing_until`), resend the same decisions with a new key.
    decision: Literal["approve", "deny"] | None = None
    executing_until: datetime | None = None
    # A `failed` card: the code and Hebrew text of what went wrong (null when it is not known),
    # and `unknown` when the write may have run (never offered again).
    error_code: str | None = None
    error_message_he: str | None = None
    unknown: bool = False


class FeedbackIn(BaseModel):
    """A thumbs up/down on one assistant answer, with an optional short comment."""

    model_config = ConfigDict(extra="forbid", json_schema_extra=examples_for("FeedbackIn"))

    rating: Literal["up", "down"]
    comment: Annotated[str | None, Field(max_length=500)] = None


class FeedbackOut(Out):
    rating: Literal["up", "down"]
    comment: str | None = None


class ChatMessageOut(Out):
    # The id of the stored message: feedback is addressed to it. Absent for a prompt that is still
    # streaming (not stored yet).
    id: UUID | None = None
    role: Literal["user", "assistant"]
    text: str
    at: datetime
    # The calling user's thumbs on this answer, if any.
    feedback: FeedbackOut | None = None


class CancelOut(Out):
    """`cancelling`: the running turn was told to stop; `idle`: nothing was running."""

    status: Literal["cancelling", "idle"]


class ConversationDetailOut(Out):
    id: UUID
    title: str | None
    messages: list[ChatMessageOut]
    pending: list[PendingActionOut]
    # `test`: the ai-service runs the scripted model, so the admin shows a badge.
    mode: Literal["real", "test"] = "test"


# ---- server-sent events relayed to the browser (the SSE `event:` name is the `type`) ----------


class StreamToolStart(Out):
    type: Literal["tool_start"] = "tool_start"
    tool: str
    label_he: str


class StreamToolEnd(Out):
    type: Literal["tool_end"] = "tool_end"
    tool: str
    ok: bool


class StreamTextDelta(Out):
    type: Literal["text_delta"] = "text_delta"
    text: str


class StreamQueued(Out):
    type: Literal["queued"] = "queued"
    position: int


class StreamCancelled(Out):
    """The user stopped the turn; it was sealed, nothing was proposed."""

    type: Literal["cancelled"] = "cancelled"


class StreamDone(Out):
    type: Literal["done"] = "done"
    text: str
    invalidates: list[str]


class StreamApprovalRequired(Out):
    type: Literal["approval_required"] = "approval_required"
    actions: list[PendingActionOut]
    # Tags of the writes a decision run executed before it asked again.
    invalidates: list[str] = []


class StreamError(Out):
    type: Literal["error"] = "error"
    code: str
    message_he: str
    message_en: str


@dataclass(frozen=True)
class RelayEvent:
    """One SSE event for the browser: its name and its JSON-able payload."""

    event: str
    data: dict[str, Any]


@dataclass(frozen=True)
class Started:
    """A turn that was opened and must now be streamed from the ai-service."""

    turn_id: UUID
    principal: Principal
    conversation_id: UUID
    kind: Literal["message", "decision"]
    request: ChatRequest | ResumeRequest


@dataclass(frozen=True)
class Replay:
    """The idempotency key belongs to a finished turn: send its stored final event again."""

    final_event: dict[str, Any]


TurnStart = Started | Replay


def stream_error(code: str) -> StreamError:
    """The `error` event for `code`, with its Hebrew and English text."""
    message_he, message_en = message(code)
    return StreamError(code=code, message_he=message_he, message_en=message_en)
