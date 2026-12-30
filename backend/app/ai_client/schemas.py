"""Mirror of the ai-service models (`ai-service/app/schemas.py`); keep in sync.

`tests/unit/test_ai_contract.py` compares the JSON schemas with the ai-service OpenAPI snapshot
and the three message builders with the ai-service fixtures. The backend never depends on
pydantic-ai, so the builders emit plain JSON dicts.
"""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Annotated, Any, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field

from app.platform.messages import (
    ASSISTANT_CANCELLED_TEXT,
    ASSISTANT_DENIED_TEXT,
    ASSISTANT_SEAL_TEXT,
    ASSISTANT_SUPERSEDED_TEXT,
    ASSISTANT_UNKNOWN_TEXT,
)

SUPERSEDED_TEXT = ASSISTANT_SUPERSEDED_TEXT
UNKNOWN_TEXT = ASSISTANT_UNKNOWN_TEXT
SEAL_TEXT = ASSISTANT_SEAL_TEXT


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
    # An irreversible action (post, cancel, reverse, deactivate): shown as a danger card.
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


AiEvent = Annotated[
    ToolStart | ToolEnd | TextDelta | Queued | ApprovalRequired | Done | ErrorEvent,
    Field(discriminator="type"),
]


def _ts(at: datetime) -> str:
    if at.tzinfo is None:
        msg = "timestamp must be timezone-aware"
        raise ValueError(msg)
    return at.astimezone(UTC).isoformat().removesuffix("+00:00") + "Z"


def _tool_return(tool_name: str, tool_call_id: str, content: str, at: datetime) -> dict[str, Any]:
    return {
        "conversation_id": None,
        "instructions": None,
        "kind": "request",
        "metadata": None,
        "parts": [
            {
                "answered_by": None,
                "content": content,
                "metadata": None,
                "outcome": "success",
                "part_kind": "tool-return",
                "retry": None,
                "timestamp": _ts(at),
                "tool_call_id": tool_call_id,
                "tool_kind": None,
                "tool_name": tool_name,
                "ui_visibility": None,
            }
        ],
        "run_id": None,
        "state": "complete",
        "timestamp": None,
    }


def superseded_return(tool_name: str, tool_call_id: str, at: datetime) -> dict[str, Any]:
    """A request holding the tool return that replaces a cancelled (superseded) approval."""
    return _tool_return(tool_name, tool_call_id, SUPERSEDED_TEXT, at)


def unknown_return(tool_name: str, tool_call_id: str, at: datetime) -> dict[str, Any]:
    """The tool return of an approved write whose outcome is unknown (it may have run)."""
    return _tool_return(tool_name, tool_call_id, UNKNOWN_TEXT, at)


def denied_return(tool_name: str, tool_call_id: str, at: datetime) -> dict[str, Any]:
    """The tool return of a write the user denied, stored when the run that explains it failed."""
    return _tool_return(tool_name, tool_call_id, ASSISTANT_DENIED_TEXT, at)


def settled_return(
    tool_name: str, tool_call_id: str, result: ToolResult, at: datetime
) -> dict[str, Any]:
    """The tool return of an approved write whose result is known but whose turn failed."""
    return _tool_return(
        tool_name, tool_call_id, result.model_dump_json(exclude={"tool_call_id"}), at
    )


def user_prompt(text: str, at: datetime) -> dict[str, Any]:
    """A request holding one user prompt."""
    return {
        "conversation_id": None,
        "instructions": None,
        "kind": "request",
        "metadata": None,
        "parts": [{"content": text, "part_kind": "user-prompt", "timestamp": _ts(at)}],
        "run_id": None,
        "state": "complete",
        "timestamp": None,
    }


def seal_reply(at: datetime, text: str = SEAL_TEXT) -> dict[str, Any]:
    """A response sealing a failed turn so the stored history stays valid model input."""
    return {
        "canonical_system": None,
        "conversation_id": None,
        "duration": None,
        "failed_attempts": None,
        "finish_reason": None,
        "history_digest": None,
        "kind": "response",
        "metadata": None,
        "model_id": None,
        "model_name": None,
        "parts": [
            {
                "citations": None,
                "content": text,
                "id": None,
                "part_kind": "text",
                "provider_details": None,
                "provider_name": None,
            }
        ],
        "pricing_provider": None,
        "provider_details": None,
        "provider_name": None,
        "provider_response_id": None,
        "provider_url": None,
        "request_timestamp": None,
        "run_id": None,
        "state": "complete",
        "timestamp": _ts(at),
        "usage": {
            "audio_seconds": 0.0,
            "cache_audio_read_tokens": 0,
            "cache_read_tokens": 0,
            "cache_write_1h_tokens": 0,
            "cache_write_tokens": 0,
            "cost": None,
            "details": {},
            "input_audio_tokens": 0,
            "input_tokens": 0,
            "output_audio_tokens": 0,
            "output_reasoning_tokens": 0,
            "output_tokens": 0,
        },
        "workspace_ref": None,
    }


def cancelled_reply(at: datetime) -> dict[str, Any]:
    """The seal of a turn the user stopped: the model reads that it was cancelled, not failed."""
    return seal_reply(at, ASSISTANT_CANCELLED_TEXT)
