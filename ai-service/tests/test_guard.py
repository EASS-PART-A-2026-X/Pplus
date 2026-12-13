from __future__ import annotations

from pydantic_ai.messages import ModelMessage, ModelRequest, ToolReturnPart, UserPromptPart

from app.guard import scrub, stray_chars

CTX: list[ModelMessage] = [
    ModelRequest(parts=[UserPromptPart("תמצא את פלסטופק")]),
    ModelRequest(parts=[ToolReturnPart("search", {"name": "عميل"}, tool_call_id="1")]),
]


def test_foreign_script_not_in_context_is_stray() -> None:
    assert stray_chars("מצאתי 플라스토 ו接下", CTX) != ""
    assert stray_chars({"query": "פלסטופק"}, CTX) == ""


def test_script_the_user_or_a_tool_result_used_is_allowed() -> None:
    assert stray_chars("עميل", CTX) == ""  # Arabic letters present in a tool result


def test_scrub_removes_only_the_stray_characters() -> None:
    assert scrub("שלום 接下 עולם", CTX) == "שלום עולם"
    assert scrub("שלום", CTX) == "שלום"
