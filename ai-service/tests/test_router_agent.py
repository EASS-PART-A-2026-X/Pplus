"""The router inside the agent: the tool list the model sees, sticky groups, resumed approvals,
the `load_tools` fallback and the metrics."""

from __future__ import annotations

import json
from typing import Any
from uuid import uuid4

import pytest
from fastmcp import FastMCP
from pydantic_ai import Agent, DeferredToolRequests, DeferredToolResults
from pydantic_ai.exceptions import UsageLimitExceeded
from pydantic_ai.messages import (
    ModelMessage,
    ModelRequest,
    ModelResponse,
    TextPart,
    ToolCallPart,
    UserPromptPart,
)
from pydantic_ai.models.function import AgentInfo, FunctionModel
from pydantic_ai.models.test import TestModel

from app import metrics
from app import router as rt
from app.agent import RunDeps, _add_load_tools
from app.context import ExecHeaders
from app.schemas import PageContext
from app.scripted_model import function_model
from tests.stubs import make_settings
from tests.test_agent import deps, run, stub_http

READ = {"readOnlyHint": True}
WRITE = {"readOnlyHint": False}


def grouped_server() -> FastMCP:
    server = FastMCP("grouped")

    def add(name: str, group: str | None, annotations: dict[str, Any]) -> None:
        meta = {"label_he": name, **({"group": group} if group else {})}

        async def tool(q: str = "") -> str:
            return f"{name}:{q}"

        tool.__name__ = name
        tool.__doc__ = f"Tool {name}. " + "Long text. " * 40
        server.tool(name=name, annotations=annotations, meta=meta)(tool)

    add("search_items", "core", READ)
    add("get_stock", None, READ)  # no group: core
    add("adjust_stock", "stock", WRITE)
    add("explain_stock", "stock", READ)
    add("create_item", "items", WRITE)
    add("create_receipt", "receipts", WRITE)
    add("post_document", "doc_admin", WRITE)
    add("create_shipment", "shipments", WRITE)
    add("set_truck_dock", "docks", WRITE)
    add("create_customer", "partners", WRITE)
    add("list_locations", "locations", READ)
    add("list_moves", "reports", READ)
    add(
        "brand_new_report", "reports", READ
    )  # not in the fallback table: meta.group arrives over MCP
    return server


class Recorder:
    """A scripted model that records the tool names offered at each call."""

    def __init__(self, *steps: list[tuple[str, dict[str, Any]]]) -> None:
        self.steps = steps
        self.offered: list[list[str]] = []

    def model(self) -> FunctionModel:
        def fn(messages: list[ModelMessage], info: AgentInfo) -> ModelResponse:
            self.offered.append(sorted(t.name for t in info.function_tools))
            n = 0  # responses since the latest user prompt
            for m in messages:
                if isinstance(m, ModelRequest) and any(
                    isinstance(p, UserPromptPart) for p in m.parts
                ):
                    n = 0
                elif isinstance(m, ModelResponse):
                    n += 1
            if n < len(self.steps):
                return ModelResponse(
                    parts=[
                        ToolCallPart(name, args, tool_call_id=f"c{n}_{i}")
                        for i, (name, args) in enumerate(self.steps[n])
                    ]
                )
            return ModelResponse(parts=[TextPart("done")])

        return function_model(fn)


CORE = {"search_items", "get_stock"}


async def offered_for(prompt: str, page: PageContext | None = None, **settings: Any) -> list[str]:
    rec = Recorder()
    async with stub_http(grouped_server()) as http:
        await run(
            http,
            rec.model(),
            "tok",
            deps(page=page),
            prompt=prompt,
            settings=make_settings(**settings),
        )
    return rec.offered[0]


async def test_only_core_and_the_matching_group_are_offered() -> None:
    names = await offered_for("צור פריט חדש")
    assert CORE | {"create_item"} <= set(names)
    assert not {"create_customer", "list_locations", "list_moves"} & set(names)


async def test_no_match_offers_core_and_the_default_groups() -> None:
    names = await offered_for("שלום")
    assert set(names) == CORE | {
        "adjust_stock",
        "explain_stock",
        "create_receipt",
        "create_shipment",
        "load_tools",
    }


async def test_page_context_adds_its_groups() -> None:
    names = await offered_for("שלום", page=PageContext(route="/customers"))
    assert {"create_customer", "create_shipment"} <= set(names)
    assert "create_item" not in names


async def test_routing_off_is_keyword_only_never_everything() -> None:
    """TOOL_ROUTING=false: core + the groups the message names; no page, carry-over or default."""
    names = await offered_for("שלום", tool_routing=False)
    assert set(names) == CORE | {"load_tools"}
    names = await offered_for(
        "צור פריט חדש", tool_routing=False, page=PageContext(route="/customers")
    )
    assert set(names) == CORE | {"create_item", "load_tools"}


async def test_budget_cap_applies_to_what_is_sent() -> None:
    names = await offered_for("שלום", tool_schema_max_tokens=500)
    assert set(names) >= CORE
    assert not {"adjust_stock", "explain_stock", "post_document"} <= set(names)  # some dropped


async def test_group_used_earlier_in_the_conversation_is_offered_again() -> None:
    rec = Recorder([("explain_stock", {})])
    async with stub_http(grouped_server()) as http:
        first = await run(http, rec.model(), "tok", deps(), prompt="למה המלאי נמוך")
        assert "explain_stock" in rec.offered[0]
        rec2 = Recorder()
        await run(
            http,
            rec2.model(),
            "tok",
            deps(),
            prompt="תודה רבה",
            message_history=first.all_messages(),
        )
    assert "explain_stock" in rec2.offered[0]  # sticky, though "תודה רבה" matches nothing
    assert "create_item" not in rec2.offered[0]


async def test_resumed_approval_sees_the_same_tools_as_the_proposing_turn() -> None:
    rec = Recorder([("adjust_stock", {"q": "x"})])
    async with stub_http(grouped_server()) as http:
        first = await run(http, rec.model(), "tok", deps(), prompt="תתאים את המלאי")
        assert isinstance(first.output, DeferredToolRequests)
        proposing = rec.offered[0]
        call_id = first.output.approvals[0].tool_call_id
        ex = {call_id: ExecHeaders(uuid4(), call_id, {})}
        rec2 = Recorder([("adjust_stock", {"q": "x"})])  # the model is not asked again
        second = await run(
            http,
            rec2.model(),
            "tok",
            deps(ex),  # no page, no new message: the resume request carries neither
            message_history=first.all_messages(),
            prompt=None,
            deferred_tool_results=DeferredToolResults(approvals={call_id: True}),
        )
    assert second.output == "done"
    assert rec2.offered[0] == proposing
    assert "adjust_stock" in rec2.offered[0]


async def test_resumed_approval_keeps_the_tool_even_if_the_message_matches_nothing() -> None:
    # The proposing turn reached `adjust_stock` through the default groups (message "שלום").
    rec = Recorder([("adjust_stock", {"q": "x"})])
    async with stub_http(grouped_server()) as http:
        first = await run(http, rec.model(), "tok", deps(), prompt="שלום")
        call_id = first.output.approvals[0].tool_call_id
        rec2 = Recorder()
        await run(
            http,
            rec2.model(),
            "tok",
            deps({call_id: ExecHeaders(uuid4(), call_id, {})}),
            message_history=first.all_messages(),
            prompt=None,
            deferred_tool_results=DeferredToolResults(approvals={call_id: True}),
        )
    assert "adjust_stock" in rec2.offered[0]


async def test_a_budget_that_drops_groups_never_removes_the_tool_awaiting_approval() -> None:
    rec = Recorder([("adjust_stock", {"q": "x"})])
    async with stub_http(grouped_server()) as http:
        first = await run(http, rec.model(), "tok", deps(), prompt="שלום")
        call_id = first.output.approvals[0].tool_call_id
        rec2 = Recorder()
        await run(
            http,
            rec2.model(),
            "tok",
            deps({call_id: ExecHeaders(uuid4(), call_id, {})}),
            settings=make_settings(tool_schema_max_tokens=500),
            message_history=first.all_messages(),
            prompt=None,
            deferred_tool_results=DeferredToolResults(approvals={call_id: True}),
        )
    assert "adjust_stock" in rec2.offered[0]


async def test_load_tools_fallback_adds_the_group_for_the_rest_of_the_turn() -> None:
    rec = Recorder(
        [("load_tools", {"group": "locations"})],
        [("list_locations", {})],
    )
    async with stub_http(grouped_server()) as http:
        res = await run(http, rec.model(), "tok", deps(), prompt="צור פריט חדש")
    assert res.output == "done"
    assert "list_locations" not in rec.offered[0]
    assert "list_locations" in rec.offered[1]
    returned = [
        p.content
        for m in res.all_messages()
        for p in getattr(m, "parts", [])
        if getattr(p, "tool_name", "") == "load_tools" and hasattr(p, "content")
    ]
    assert any("list_locations" in str(c) for c in returned)


async def test_load_tools_counts_against_the_tool_call_cap() -> None:
    rec = Recorder(*([[("load_tools", {"group": "locations"})]] * 4))
    async with stub_http(grouped_server()) as http:
        with pytest.raises(UsageLimitExceeded):
            await run(
                http,
                rec.model(),
                "tok",
                deps(),
                prompt="שלום",
                settings=make_settings(max_tool_calls=2),
            )


async def test_load_tools_unknown_group_is_answered_not_raised() -> None:
    rec = Recorder([("load_tools", {"group": "nonsense"})])
    async with stub_http(grouped_server()) as http:
        res = await run(http, rec.model(), "tok", deps(), prompt="שלום")
    text = json.dumps([str(p) for m in res.all_messages() for p in getattr(m, "parts", [])])
    assert "Unknown group" in text
    assert "locations" in text


async def test_load_tools_is_hidden_once_every_group_is_loaded() -> None:
    rec = Recorder([("search_items", {})], [("search_items", {})])
    # Every group is loaded by the page + keywords: nothing is left to load on the second step.
    message = "צור פריט חדש התאמה קבלה אשר משלוח לקוח מיקום דוח מזח"
    async with stub_http(grouped_server()) as http:
        await run(http, rec.model(), "tok", deps(), prompt=message)
    assert "load_tools" in rec.offered[0]  # unknown before the first listing
    assert "load_tools" not in rec.offered[1]


async def test_schema_size_metric_and_group_counters_are_recorded() -> None:
    before = metrics.TOOL_SCHEMA_TOKENS._sum.get()
    rec = Recorder([("search_items", {})])
    async with stub_http(grouped_server()) as http:
        await run(http, rec.model(), "tok", deps(), prompt="צור פריט חדש")
    assert metrics.TOOL_SCHEMA_TOKENS._sum.get() > before
    text = metrics.render().decode()
    assert 'pplus_ai_tool_group_loads_total{group="items",source="keyword"}' in text
    assert "pplus_ai_tool_schema_tokens_bucket" in text


async def test_load_tools_refuses_honestly_when_the_group_cannot_fit() -> None:
    # Long docs: core alone is about 2 x 120 tokens; the cap leaves no room for `setup`.
    rec = Recorder([("load_tools", {"group": "locations"})], [("list_locations", {})])
    async with stub_http(grouped_server()) as http:
        res = await run(
            http,
            rec.model(),
            "tok",
            deps(),
            prompt="שלום",
            settings=make_settings(tool_schema_max_tokens=500),
        )
    text = " ".join(str(p) for m in res.all_messages() for p in getattr(m, "parts", []))
    assert "Cannot load" in text
    assert "Loaded setup" not in text
    assert "list_locations" not in rec.offered[1]


async def test_a_loaded_group_survives_a_full_sticky_history_under_the_cap() -> None:
    history_run = Recorder([("explain_stock", {}), ("list_moves", {})])
    async with stub_http(grouped_server()) as http:
        first = await run(
            http, history_run.model(), "tok", deps(), prompt="למה המלאי נמוך? והצג תנועות"
        )
        rec = Recorder([("load_tools", {"group": "locations"})], [("list_locations", {})])
        # The cap fits core + about three groups of the stub (each tool is ~120 tokens).
        await run(
            http,
            rec.model(),
            "tok",
            deps(),
            prompt="תודה",
            message_history=first.all_messages(),
            settings=make_settings(tool_schema_max_tokens=1060),
        )
    assert "list_locations" not in rec.offered[0]
    assert "list_locations" in rec.offered[1]  # loaded, and kept while others were dropped


async def test_a_declared_group_arrives_over_mcp_for_a_tool_the_router_never_heard_of() -> None:
    plain = await offered_for("שלום")
    assert "brand_new_report" not in plain  # not core: its group is `reports`
    report = await offered_for("תן לי דוח")
    assert "brand_new_report" in report


async def test_the_approved_call_actually_runs_after_a_resume() -> None:
    rec = Recorder([("adjust_stock", {"q": "x"})])
    async with stub_http(grouped_server()) as http:
        first = await run(http, rec.model(), "tok", deps(), prompt="שלום")
        call_id = first.output.approvals[0].tool_call_id
        second = await run(
            http,
            Recorder().model(),
            "tok",
            deps({call_id: ExecHeaders(uuid4(), call_id, {})}),
            message_history=first.all_messages(),
            prompt=None,
            deferred_tool_results=DeferredToolResults(approvals={call_id: True}),
        )
    returns = [
        p.content
        for m in second.all_messages()
        for p in getattr(m, "parts", [])
        if getattr(p, "tool_name", "") == "adjust_stock" and hasattr(p, "content")
    ]
    assert any("adjust_stock:x" in str(c) for c in returns)


async def test_the_load_tools_reserve_covers_its_real_schema_with_a_margin() -> None:
    agent: Agent[RunDeps, str] = Agent(TestModel(), deps_type=RunDeps)
    _add_load_tools(agent)
    (tool,) = agent._function_toolset.tools.values()
    measured = rt.estimate_tokens([tool.tool_def])
    assert measured < rt.LOAD_TOOLS_RESERVE <= measured * 1.3


async def test_a_resume_keeps_its_stamped_groups_and_adds_what_the_message_asks_for() -> None:
    """Real run (cov-39..42): the draft shipment was proposed without the docks group (the budget
    left it out); after the approval the model needs `set_truck_dock`, which the message names."""
    rec = Recorder([("create_shipment", {"q": "x"})])
    async with stub_http(grouped_server()) as http:
        first = await run(
            http, rec.model(), "tok", deps(), prompt="תפתח משלוח ואחר כך תעמיד משאית במזח"
        )
        assert isinstance(first.output, DeferredToolRequests)
        history = first.all_messages()
        for message in history:  # the proposing step had been offered shipments only
            if isinstance(message, ModelResponse) and message.metadata is None:
                message.metadata = {"tool_groups": ["shipments"], "tool_groups_carried": []}
        call_id = first.output.approvals[0].tool_call_id
        rec2 = Recorder()
        resumed = deps({call_id: ExecHeaders(uuid4(), call_id, {})})
        resumed.route.resume = True
        await run(
            http,
            rec2.model(),
            "tok",
            resumed,
            message_history=history,
            prompt=None,
            deferred_tool_results=DeferredToolResults(approvals={call_id: True}),
        )
    assert {"create_shipment", "set_truck_dock"} <= set(rec2.offered[0])
