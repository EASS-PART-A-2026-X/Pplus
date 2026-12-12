"""The deterministic model used when `AI_MODE=test`: no Ollama, same agent, real tools.

Two scripts, keyed on the user's message (everything else gets a canned answer):

* "כמה" (how many): call `search_items`, then answer with what was found.
* "הוסף" (add): call `search_items`, then `adjust_stock(delta="1")` on the first item the search
  returned (a real id from the tool result) with a reason code the backend accepts, then
  confirm once the approved write has run.

The stack smoke test relies on this to exercise backend <-> ai-service <-> mcp-server end to end.
"""

from __future__ import annotations

import json
from typing import Any

from pydantic_ai.messages import (
    ModelMessage,
    ModelRequest,
    ModelResponse,
    TextPart,
    ToolCallPart,
    ToolReturnPart,
    UserPromptPart,
)
from pydantic_ai.models.function import AgentInfo, FunctionModel

SEARCH_QUERY = "שקית"  # matches the seeded trash-bag items
REASON_CODE = "count_error"  # a seeded adjustment reason
_HOW_MANY = "כמה"
_ADD = "הוסף"


def _last_prompt_and_returns(messages: list[ModelMessage]) -> tuple[str, dict[str, Any]]:
    """The latest user prompt, and the tool results (by tool name) produced since it."""
    prompt = ""
    returns: dict[str, Any] = {}
    for message in messages:
        if not isinstance(message, ModelRequest):
            continue
        for part in message.parts:
            if isinstance(part, UserPromptPart) and isinstance(part.content, str):
                prompt, returns = part.content, {}
            elif isinstance(part, ToolReturnPart):
                returns[part.tool_name] = part.content
    return prompt, returns


def _as_dict(content: Any) -> dict[str, Any]:
    if isinstance(content, str):
        try:
            content = json.loads(content)
        except ValueError:
            return {}
    return content if isinstance(content, dict) else {}


def _first_item(search: Any) -> dict[str, Any] | None:
    items = _as_dict(search).get("items")
    if isinstance(items, list) and items and isinstance(items[0], dict):
        return items[0]
    return None


def _call(name: str, args: dict[str, Any]) -> ModelResponse:
    return ModelResponse(parts=[ToolCallPart(name, args)])


def _text(text: str) -> ModelResponse:
    return ModelResponse(parts=[TextPart(text)])


def respond(messages: list[ModelMessage], _info: AgentInfo) -> ModelResponse:
    prompt, returns = _last_prompt_and_returns(messages)
    wants_add = _ADD in prompt
    if not (wants_add or _HOW_MANY in prompt):
        return _text("זהו מודל בדיקה; נסו לשאול 'כמה' או לבקש 'הוסף'.")
    if "search_items" not in returns:
        return _call("search_items", {"query": SEARCH_QUERY})
    item = _first_item(returns["search_items"])
    if item is None:
        return _text("לא נמצאו פריטים.")
    if not wants_add:
        return _text(f"נמצא {item.get('name_he', '')}: {item.get('on_hand', '0')} יחידות במלאי.")
    if "adjust_stock" not in returns:
        args = {"item_id": item["id"], "delta": "1", "reason_code": REASON_CODE}
        return _call("adjust_stock", args)
    # Only claim success when the write actually ran: a denial (a plain-text tool return) or a
    # failed write ({"ok": false}) must not be reported as done.
    ran = _as_dict(returns["adjust_stock"]).get("ok") is True
    return _text("בוצע: נוספה יחידה אחת למלאי." if ran else "הפעולה לא בוצעה; לא נעשה שינוי במלאי.")


def build_scripted_model() -> FunctionModel:
    return FunctionModel(respond, model_name="scripted-test")
