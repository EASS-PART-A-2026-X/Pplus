"""Request, event and message models shared with the backend (mirrored in its `ai_client`)."""

from __future__ import annotations

from datetime import datetime
from typing import Annotated, Any, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field
from pydantic_ai.messages import (
    ModelMessage,
    ModelMessagesTypeAdapter,
    ModelRequest,
    ModelResponse,
    TextPart,
    ToolReturnPart,
    UserPromptPart,
)

SUPERSEDED_TEXT = "הפעולה בוטלה: נשלחה הודעה חדשה"
UNKNOWN_TEXT = "הסטטוס לא ידוע: ייתכן שהפעולה בוצעה. בדקו בכלי קריאה לפני שחוזרים עליה."
SEAL_TEXT = "לא הצלחתי לענות הפעם."


class Strict(BaseModel):
    model_config = ConfigDict(extra="forbid")


class PageContext(Strict):
    route: Annotated[str, Field(max_length=200)]
    entity: Literal["item", "document", "customer", "supplier"] | None = None
    entity_id: UUID | None = None


class ChatRequest(Strict):
    history: list[dict[str, Any]]
    message: Annotated[str, Field(min_length=1, max_length=4000)]
    page: PageContext | None = None
    token: str


class Decision(Strict):
    tool_call_id: str
    approved: bool
    conversation_id: UUID
    bound_versions: dict[str, int]


class ResumeRequest(Strict):
    history: list[dict[str, Any]]
    decisions: list[Decision]
    token: str


class ToolResult(Strict):
    tool_call_id: str
    ok: bool
    error_code: str | None = None
    document_number: str | None = None


class PreviewLine(Strict):
    label_he: str
    before: str | None = None
    after: str | None = None


class Preview(Strict):
    title_he: str
    title_en: str
    lines: list[PreviewLine]
    bound_versions: dict[str, int]
    invalidates: list[str]
    confirm_label_he: str
    # An irreversible action (post, cancel, reverse, deactivate): the card is styled as danger.
    danger: bool = False


class PendingOut(Strict):
    tool_call_id: str
    tool: str
    args: dict[str, Any]
    preview: Preview


class CallMeta(Strict):
    agent: Literal["assistant"]
    prompt_version: str
    model: str
    input_tokens: int
    output_tokens: int
    latency_ms: int
    # The digest of the weights that answered (first 12 hex characters); None when unknown.
    model_digest: str | None = None


class ToolStart(Strict):
    type: Literal["tool_start"] = "tool_start"
    tool: str
    label_he: str


class ToolEnd(Strict):
    type: Literal["tool_end"] = "tool_end"
    tool: str
    ok: bool


class TextDelta(Strict):
    """A piece of the model's user-visible answer, sent while it is generated (never persisted)."""

    type: Literal["text_delta"] = "text_delta"
    text: str


class Queued(Strict):
    """The turn waits for a free model slot; `position` is 1 for the next one to run."""

    type: Literal["queued"] = "queued"
    position: Annotated[int, Field(ge=1)]


class ApprovalRequired(Strict):
    type: Literal["approval_required"] = "approval_required"
    new_messages: list[dict[str, Any]]
    actions: list[PendingOut]
    meta: CallMeta
    # Writes executed earlier in this same run (a resume that proposes more writes).
    results: list[ToolResult] = []
    # Their invalidation tags: the browser refreshes those screens even though new cards follow.
    invalidates: list[str] = []


class Done(Strict):
    type: Literal["done"] = "done"
    new_messages: list[dict[str, Any]]
    text: str
    invalidates: list[str]
    results: list[ToolResult]
    meta: CallMeta


class ErrorEvent(Strict):
    type: Literal["error"] = "error"
    code: Literal[
        "assistant.model_unavailable",
        "assistant.turn_limit",
        "assistant.unavailable",
        "assistant.busy",
        "assistant.model_mismatch",
    ]
    meta: CallMeta | None = None
    # Writes executed before the failure: the backend settles those approved actions from them.
    results: list[ToolResult] = []
    # False when the service refused the turn before it started (no model call, no tool call, no
    # write ran): the backend then gives a decision's cards back for a new decision.
    started: bool = True


def _dump(message: ModelMessage) -> dict[str, Any]:
    dumped: dict[str, Any] = ModelMessagesTypeAdapter.dump_python([message], mode="json")[0]
    return dumped


def _tool_return(
    tool_name: str, tool_call_id: str, content: str, at: datetime | None
) -> dict[str, Any]:
    part = ToolReturnPart(tool_name=tool_name, content=content, tool_call_id=tool_call_id)
    if at is not None:
        part.timestamp = at
    return _dump(ModelRequest(parts=[part]))


def superseded_return(
    tool_name: str, tool_call_id: str, at: datetime | None = None
) -> dict[str, Any]:
    """A request holding the tool return that replaces a cancelled (superseded) approval."""
    return _tool_return(tool_name, tool_call_id, SUPERSEDED_TEXT, at)


def unknown_return(tool_name: str, tool_call_id: str, at: datetime | None = None) -> dict[str, Any]:
    """The tool return of an approved write whose outcome is unknown (it may have run)."""
    return _tool_return(tool_name, tool_call_id, UNKNOWN_TEXT, at)


def settled_return(
    tool_name: str, tool_call_id: str, result: ToolResult, at: datetime | None = None
) -> dict[str, Any]:
    """The tool return of an approved write whose result is known but whose turn failed."""
    content = result.model_dump_json(exclude={"tool_call_id"})
    return _tool_return(tool_name, tool_call_id, content, at)


def user_prompt(text: str, at: datetime) -> dict[str, Any]:
    """A request holding one user prompt."""
    return _dump(ModelRequest(parts=[UserPromptPart(content=text, timestamp=at)]))


def seal_reply(at: datetime) -> dict[str, Any]:
    """A response sealing a failed turn so the stored history stays valid model input."""
    return _dump(ModelResponse(parts=[TextPart(SEAL_TEXT)], timestamp=at))
