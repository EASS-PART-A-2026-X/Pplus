from __future__ import annotations

import json
from datetime import UTC, datetime
from pathlib import Path
from typing import Any
from uuid import uuid4

import pytest
from pydantic import ValidationError
from pydantic_ai.messages import ModelMessagesTypeAdapter

from app.schemas import (
    ApprovalRequired,
    CallMeta,
    ChatRequest,
    Done,
    ErrorEvent,
    PageContext,
    PendingOut,
    Preview,
    PreviewLine,
    ToolEnd,
    ToolResult,
    ToolStart,
    seal_reply,
    settled_return,
    superseded_return,
    unknown_return,
    user_prompt,
)

FIXTURES = Path(__file__).parent / "fixtures"
AT = datetime(2026, 12, 11, 10, 0, 0, tzinfo=UTC)

BUILT: dict[str, dict[str, Any]] = {
    "superseded_return": superseded_return("adjust_stock", "call_1", AT),
    "unknown_return": unknown_return("adjust_stock", "call_1", AT),
    "settled_return": settled_return(
        "adjust_stock",
        "call_1",
        ToolResult(tool_call_id="call_1", ok=True, document_number="D-1"),
        AT,
    ),
    "user_prompt": user_prompt("שלום", AT),
    "seal_reply": seal_reply(AT),
}


@pytest.mark.parametrize("name", list(BUILT))
def test_fixture_matches_builder_and_validates(name: str) -> None:
    fixture = json.loads((FIXTURES / f"{name}.json").read_text(encoding="utf-8"))
    assert BUILT[name] == fixture
    ModelMessagesTypeAdapter.validate_python([fixture])


def test_chat_request_limits() -> None:
    with pytest.raises(ValidationError):
        ChatRequest(history=[], message="", token="t", page=None)
    with pytest.raises(ValidationError):
        ChatRequest(history=[], message="x" * 4001, token="t", page=None)
    with pytest.raises(ValidationError):
        ChatRequest.model_validate({"history": [], "message": "a", "token": "t", "supersede": 1})
    page = PageContext(route="/x", entity="item", entity_id=uuid4())
    r = ChatRequest(history=[], message="a", token="t", page=page)
    assert r.page is not None


def test_events_have_type_tags() -> None:
    meta = CallMeta(
        agent="assistant",
        prompt_version="assistant.v1",
        model="m",
        input_tokens=1,
        output_tokens=2,
        latency_ms=3,
    )
    pv = Preview(
        title_he="ת",
        title_en="t",
        lines=[PreviewLine(label_he="כמות", before="1", after="2")],
        bound_versions={"a": 1},
        invalidates=["items"],
        confirm_label_he="אשר",
    )
    pend = PendingOut(tool_call_id="c", tool="adjust_stock", args={"q": "1"}, preview=pv)
    assert ToolStart(tool="t", label_he="ל").type == "tool_start"
    assert ToolEnd(tool="t", ok=True).type == "tool_end"
    assert ApprovalRequired(new_messages=[], actions=[pend], meta=meta).type == "approval_required"
    res = ToolResult(tool_call_id="c", ok=False, error_code="x", document_number=None)
    assert Done(new_messages=[], text="", invalidates=[], results=[res], meta=meta).type == "done"
    assert ErrorEvent(code="assistant.unavailable", meta=None).type == "error"
