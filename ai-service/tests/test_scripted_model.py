"""The AI_MODE=test scripted model: scripts, real ids, and the full approval round trip."""

from __future__ import annotations

import json
import time
from typing import Any
from uuid import UUID

from fastmcp import FastMCP
from pydantic_ai import Agent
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

from app.main import create_app
from app.runner import resume_turn, run_turn
from app.schemas import (
    ApprovalRequired,
    ChatRequest,
    Decision,
    Done,
    ResumeRequest,
)
from app.scripted_model import REASON_CODE, SEARCH_QUERY, build_scripted_model, respond
from tests.stubs import make_services, make_settings, mcp_transport, preview_transport

SKU = "BAG-1"
ITEM_ID = "0190a1b2-0000-7000-8000-0000000000b1"
INFO = AgentInfo(
    function_tools=[],
    allow_text_output=True,
    output_tools=[],
    model_settings=None,
    model_request_parameters=None,  # type: ignore[arg-type]
    instructions=None,
)


def _msgs(*messages: ModelMessage) -> list[ModelMessage]:
    return list(messages)


def _prompt(text: str) -> ModelRequest:
    return ModelRequest(parts=[UserPromptPart(text)])


def _search_result(items: list[dict[str, Any]]) -> ModelRequest:
    content = json.dumps({"items": items, "has_more": False})
    return ModelRequest(parts=[ToolReturnPart("search_items", content, tool_call_id="c0")])


def test_unknown_prompts_get_a_canned_text_answer() -> None:
    reply = respond([_prompt("שלום")], INFO)
    assert [type(p) for p in reply.parts] == [TextPart]


def test_how_many_searches_then_answers() -> None:
    first = respond([_prompt("כמה שקיות יש?")], INFO)
    (call,) = first.parts
    assert isinstance(call, ToolCallPart)
    assert (call.tool_name, call.args) == ("search_items", {"query": SEARCH_QUERY})
    found = [{"id": ITEM_ID, "sku": SKU, "name_he": "שקית", "on_hand": "7"}]
    msgs = _msgs(_prompt("כמה שקיות יש?"), first, _search_result(found))
    (answer,) = respond(msgs, INFO).parts
    assert isinstance(answer, TextPart)
    assert "7" in answer.content


def test_add_picks_the_first_real_item_and_a_valid_reason() -> None:
    other = "0190a1b2-0000-7000-8000-0000000000b2"
    found = [
        {"id": ITEM_ID, "sku": SKU, "name_he": "א"},
        {"id": other, "sku": "SKU-2", "name_he": "ב"},
    ]
    msgs = _msgs(_prompt("הוסף 1"), ModelResponse(parts=[]), _search_result(found))
    (call,) = respond(msgs, INFO).parts
    assert isinstance(call, ToolCallPart)
    assert call.tool_name == "adjust_stock"
    assert call.args == {
        "item_sku": SKU,
        "action": "add",
        "quantity": "1",
        "reason_code": REASON_CODE,
    }


def test_add_with_no_search_results_says_so_instead_of_writing() -> None:
    msgs = _msgs(_prompt("הוסף 1"), ModelResponse(parts=[]), _search_result([]))
    (reply,) = respond(msgs, INFO).parts
    assert isinstance(reply, TextPart)


def _write_return(content: Any) -> ModelRequest:
    return ModelRequest(parts=[ToolReturnPart("adjust_stock", content, tool_call_id="c1")])


def _after_write(content: Any) -> str:
    found = [{"id": ITEM_ID, "sku": SKU, "name_he": "א"}]
    msgs = _msgs(_prompt("הוסף 1"), _search_result(found), _write_return(content))
    (reply,) = respond(msgs, INFO).parts
    assert isinstance(reply, TextPart)
    return reply.content


def test_success_is_claimed_only_after_a_write_that_ran() -> None:
    assert _after_write({"ok": True, "invalidates": []}).startswith("בוצע")


def test_a_denied_or_failed_write_is_not_reported_as_done() -> None:
    assert not _after_write("המשתמש דחה את הפעולה").startswith("בוצע")
    assert not _after_write({"ok": False, "error": {"code": "x"}}).startswith("בוצע")


def test_adjustment_reasons_script_calls_the_tool_then_lists_the_names() -> None:
    first = respond([_prompt("אילו סיבות התאמה יש לי?")], INFO)
    (call,) = first.parts
    assert isinstance(call, ToolCallPart)
    assert call.tool_name == "list_adjustment_reasons"
    content = json.dumps({"reasons": [{"code": "damage", "name_he": "נזק"}]}, ensure_ascii=False)
    ret = ModelRequest(parts=[ToolReturnPart("list_adjustment_reasons", content, tool_call_id="r")])
    (answer,) = respond([_prompt("אילו סיבות התאמה יש לי?"), first, ret], INFO).parts
    assert isinstance(answer, TextPart)
    assert "נזק" in answer.content


def test_today_summary_script() -> None:
    first = respond([_prompt("תן לי סיכום של היום")], INFO)
    (call,) = first.parts
    assert isinstance(call, ToolCallPart)
    assert call.tool_name == "today_summary"
    ret = ModelRequest(
        parts=[ToolReturnPart("today_summary", {"low_stock_count": 2}, tool_call_id="s")]
    )
    (answer,) = respond([_prompt("תן לי סיכום של היום"), first, ret], INFO).parts
    assert isinstance(answer, TextPart)
    assert "2" in answer.content


def test_a_new_prompt_forgets_earlier_tool_results() -> None:
    old = _msgs(
        _prompt("הוסף 1"), ModelResponse(parts=[]), _search_result([{"id": ITEM_ID, "sku": SKU}])
    )
    (call,) = respond([*old, _prompt("כמה?")], INFO).parts
    assert isinstance(call, ToolCallPart)
    assert call.tool_name == "search_items"


def _stub_backend_tools() -> FastMCP:
    server = FastMCP("stub")

    @server.tool(annotations={"readOnlyHint": True}, meta={"label_he": "חיפוש פריטים"})
    async def search_items(query: str) -> dict[str, Any]:
        """Search."""
        return {
            "items": [{"id": ITEM_ID, "sku": SKU, "name_he": query, "on_hand": "3"}],
            "has_more": False,
        }

    @server.tool(annotations={"readOnlyHint": False}, meta={"label_he": "התאמת מלאי"})
    async def adjust_stock(
        item_sku: str, action: str, quantity: str, reason_code: str
    ) -> dict[str, Any]:
        """Adjust."""
        assert (item_sku, action, quantity, reason_code) == (SKU, "add", "1", REASON_CODE)
        return {"ok": True, "document_number": "ADJ-1", "invalidates": ["stock"]}

    return server


async def test_add_round_trip_through_the_agent_with_approval() -> None:
    async with mcp_transport(_stub_backend_tools()) as t:
        services = make_services(t, build_scripted_model(), preview=preview_transport())
        events = [
            e
            async for e in run_turn(ChatRequest(history=[], message="הוסף 1", token="t"), services)
        ]
        paused = events[-1]
        assert isinstance(paused, ApprovalRequired)
        (action,) = paused.actions
        assert action.tool == "adjust_stock"
        assert action.args == {
            "item_sku": SKU,
            "action": "add",
            "quantity": "1",
            "reason_code": REASON_CODE,
        }
        resume = ResumeRequest(
            history=paused.new_messages,
            token="t",
            decisions=[
                Decision(
                    tool_call_id=action.tool_call_id,
                    approved=True,
                    conversation_id=UUID("0190a1b2-0000-7000-8000-0000000000aa"),
                    bound_versions={},
                )
            ],
        )
        final = [e async for e in resume_turn(resume, services)][-1]
    assert isinstance(final, Done)
    assert final.invalidates == ["stock"]


def test_test_mode_app_uses_the_scripted_model_without_ollama() -> None:
    app = create_app(make_settings(ai_mode="test"))
    assert app.state.services.model.model_name == "scripted-test"


async def test_scripted_model_streams_its_answer_in_pieces() -> None:
    model = build_scripted_model()
    assert isinstance(model, FunctionModel)
    assert model.stream_function is not None
    chunks = [c async for c in model.stream_function([_prompt("שלום")], INFO)]
    assert len(chunks) > 1
    assert all(isinstance(c, str) for c in chunks)
    part = respond([_prompt("שלום")], INFO).parts[0]
    assert isinstance(part, TextPart)
    assert "".join(c for c in chunks if isinstance(c, str)) == part.content


async def test_scripted_delay_pauses_every_model_response() -> None:
    agent = Agent(build_scripted_model(delay_ms=120))
    started = time.monotonic()
    result = await agent.run("שלום")
    assert time.monotonic() - started >= 0.11
    assert result.output


def test_the_scripted_write_matches_the_shared_contract_fixture() -> None:
    """The same file is run through the real mcp-server preview in mcp-server's tests."""
    import json  # noqa: PLC0415
    from pathlib import Path  # noqa: PLC0415

    fx = json.loads(
        (Path(__file__).parent / "fixtures" / "scripted_write_args.json").read_text(
            encoding="utf-8"
        )
    )
    messages: list[ModelMessage] = [
        ModelRequest(parts=[UserPromptPart("הוסף 1")]),
        ModelResponse(parts=[ToolCallPart("search_items", {"query": "שקית"}, tool_call_id="s")]),
        ModelRequest(parts=[ToolReturnPart("search_items", fx["search_result"], tool_call_id="s")]),
    ]
    reply = respond(messages, None)  # type: ignore[arg-type]
    call = reply.parts[0]
    assert isinstance(call, ToolCallPart)
    assert call.tool_name == fx["tool"]
    assert call.args_as_dict() == fx["args"]
