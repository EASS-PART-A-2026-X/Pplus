"""The deterministic model used when `AI_MODE=test`: no Ollama, same agent, real tools.

Two scripts, keyed on the user's message (everything else gets a canned answer):

* "כמה" (how many): call `search_items`, then answer with what was found.
* "סיבות התאמה" (adjustment reasons) and "סיכום של היום" (today's summary): one read-only tool
  call, then an answer built from its result (the eval harness's deterministic pass path).
* "הוסף" (add): call `search_items`, then `adjust_stock(item_sku=<sku>, action=add, quantity=1)`
  on the first item the search returned (a real sku from the tool result) with a reason code
  the backend accepts, then confirm once the approved write has run.

The stack smoke test relies on this to exercise backend <-> ai-service <-> mcp-server end to end.
"""

from __future__ import annotations

import asyncio
import inspect
import json
import re
from collections.abc import AsyncIterator, Awaitable, Callable
from typing import Any

from pydantic_ai.messages import (
    ModelMessage,
    ModelRequest,
    ModelResponse,
    TextPart,
    ThinkingPart,
    ToolCallPart,
    ToolReturnPart,
    UserPromptPart,
)
from pydantic_ai.models.function import (
    AgentInfo,
    DeltaThinkingCalls,
    DeltaThinkingPart,
    DeltaToolCall,
    DeltaToolCalls,
    FunctionModel,
)

SEARCH_QUERY = "שקית"  # matches the seeded trash-bag items
REASON_CODE = "count_error"  # a seeded adjustment reason
_HOW_MANY = "כמה"
_ADD = "הוסף"
_REASONS = "סיבות התאמה"
_SUMMARY = "סיכום של היום"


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
    """A tool result as a dict; the read tools wrap theirs as ``{"data": {...}, "notice": ...}``."""
    if isinstance(content, str):
        try:
            content = json.loads(content)
        except ValueError:
            return {}
    if isinstance(content, dict) and isinstance(content.get("data"), dict):
        return content["data"]  # type: ignore[no-any-return]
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


def _read_only(prompt: str, returns: dict[str, Any]) -> ModelResponse | None:
    """The two read-only scripts (no search, no write); None when the prompt is not one of them."""
    if _REASONS in prompt:
        if "list_adjustment_reasons" not in returns:
            return _call("list_adjustment_reasons", {})
        reasons = _as_dict(returns["list_adjustment_reasons"]).get("reasons", [])
        names = ", ".join(str(r.get("name_he", "")) for r in reasons if isinstance(r, dict))
        return _text(f"סיבות ההתאמה: {names}.")
    if _SUMMARY in prompt:
        if "today_summary" not in returns:
            return _call("today_summary", {})
        low = _as_dict(returns["today_summary"]).get("low_stock_count", 0)
        return _text(f"סיכום להיום: {low} פריטים מתחת לנקודת ההזמנה.")
    return None


def respond(messages: list[ModelMessage], _info: AgentInfo) -> ModelResponse:
    prompt, returns = _last_prompt_and_returns(messages)
    read_only = _read_only(prompt, returns)
    if read_only is not None:
        return read_only
    if _ADD in prompt or _HOW_MANY in prompt:
        return _search_flow(prompt, returns)
    return _text("זהו מודל בדיקה; נסו לשאול 'כמה' או לבקש 'הוסף'.")


def _search_flow(prompt: str, returns: dict[str, Any]) -> ModelResponse:
    wants_add = _ADD in prompt
    if "search_items" not in returns:
        return _call("search_items", {"query": SEARCH_QUERY})
    item = _first_item(returns["search_items"])
    if item is None:
        return _text("לא נמצאו פריטים.")
    if not wants_add:
        return _text(f"נמצא {item.get('name_he', '')}: {item.get('on_hand', '0')} יחידות במלאי.")
    if "adjust_stock" not in returns:
        args = {
            "item_sku": item["sku"],
            "action": "add",
            "quantity": "1",
            "reason_code": REASON_CODE,
        }
        return _call("adjust_stock", args)
    # Only claim success when the write actually ran: a denial (a plain-text tool return) or a
    # failed write ({"ok": false}) must not be reported as done.
    ran = _as_dict(returns["adjust_stock"]).get("ok") is True
    return _text("בוצע: נוספה יחידה אחת למלאי." if ran else "הפעולה לא בוצעה; לא נעשה שינוי במלאי.")


_CHUNK = re.compile(r"\S+\s*|\s+")

StreamChunk = str | DeltaToolCalls | DeltaThinkingCalls
ResponseFn = Callable[[list[ModelMessage], AgentInfo], ModelResponse | Awaitable[ModelResponse]]


def stream_from(
    fn: ResponseFn,
) -> Callable[
    [list[ModelMessage], AgentInfo], AsyncIterator[str | DeltaToolCalls | DeltaThinkingCalls]
]:
    """A streaming function replaying what a non-streaming one answers: text word by word.

    Lets the same deterministic script serve `request` and `request_stream`, so the runner's
    live text relay is exercised without a real model.
    """

    async def stream(messages: list[ModelMessage], info: AgentInfo) -> AsyncIterator[StreamChunk]:
        reply = fn(messages, info)
        if inspect.isawaitable(reply):
            reply = await reply
        for i, part in enumerate(reply.parts):
            if isinstance(part, TextPart):
                for chunk in _CHUNK.findall(part.content):
                    yield chunk
            elif isinstance(part, ThinkingPart):
                yield {i: DeltaThinkingPart(content=part.content)}
            elif isinstance(part, ToolCallPart):
                yield {
                    i: DeltaToolCall(
                        name=part.tool_name,
                        json_args=part.args_as_json_str(),
                        tool_call_id=part.tool_call_id,
                    )
                }

    return stream


def function_model(fn: ResponseFn, *, model_name: str | None = None) -> FunctionModel:
    """A `FunctionModel` that answers `fn` both whole and streamed."""
    return FunctionModel(fn, stream_function=stream_from(fn), model_name=model_name)


def build_scripted_model(delay_ms: int = 0) -> FunctionModel:
    """The test-mode model; `delay_ms` pauses before every response (load tests)."""
    if delay_ms <= 0:
        return function_model(respond, model_name="scripted-test")

    async def delayed(messages: list[ModelMessage], info: AgentInfo) -> ModelResponse:
        await asyncio.sleep(delay_ms / 1000)
        return respond(messages, info)

    return function_model(delayed, model_name="scripted-test")
