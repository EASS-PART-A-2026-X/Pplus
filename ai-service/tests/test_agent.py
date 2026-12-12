"""Agent tests: approval gating, per-call execution context, multi-user isolation."""

from __future__ import annotations

import json
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from typing import Any
from uuid import UUID, uuid4

import anyio
import httpx2
import pytest
from fastmcp import FastMCP
from fastmcp.server.dependencies import get_http_headers
from pydantic_ai import (
    DeferredToolRequests,
    DeferredToolResults,
    UsageLimits,
)
from pydantic_ai.exceptions import UsageLimitExceeded
from pydantic_ai.messages import ModelMessage, ModelResponse, TextPart, ToolCallPart
from pydantic_ai.models.function import AgentInfo, FunctionModel

from app.agent import RunDeps, build_agent, build_mcp
from app.context import TOKEN, ExecHeaders, add_headers
from app.schemas import PageContext
from app.settings import Settings

Calls = list[dict[str, str]]


def make_settings(**kw: Any) -> Settings:
    return Settings(preview_secret="p", ai_service_secret="s", ai_mode="test", **kw)


def build_stub() -> tuple[FastMCP, Calls]:
    calls: Calls = []
    server = FastMCP("stub")

    def record(tool: str, extra: str = "") -> None:
        h = get_http_headers(include={"authorization"})
        calls.append(
            {
                "tool": tool,
                "auth": h.get("authorization", ""),
                "call_id": h.get("x-assistant-tool-call-id", ""),
                "conv": h.get("x-assistant-conversation-id", ""),
                "versions": h.get("x-assistant-bound-versions", ""),
                "extra": extra,
            }
        )

    @server.tool(annotations={"readOnlyHint": True})
    async def read_thing(name: str) -> str:
        """Read a thing."""
        record("read_thing", name)
        await anyio.sleep(0.02)
        return f"thing:{name}"

    @server.tool(annotations={"readOnlyHint": False})
    async def write_thing(name: str) -> str:
        """Write a thing."""
        record("write_thing", name)
        await anyio.sleep(0.05)
        return f"wrote:{name}"

    @server.tool()
    async def unannotated(name: str) -> str:
        """No annotations: must be treated as a write."""
        record("unannotated", name)
        return name

    return server, calls


@asynccontextmanager
async def stub_http(server: FastMCP) -> AsyncIterator[httpx2.AsyncClient]:
    app = server.http_app(path="/mcp")
    async with app.router.lifespan_context(app):
        client = httpx2.AsyncClient(
            transport=httpx2.ASGITransport(app=app),
            base_url="http://stub",
            event_hooks={"request": [add_headers]},
        )
        async with client:
            yield client


def tool_script(*steps: list[tuple[str, dict[str, Any]]]) -> FunctionModel:
    """Model that on call N emits the tool calls of steps[N], then final text."""

    def fn(messages: list[ModelMessage], info: AgentInfo) -> ModelResponse:
        done = sum(1 for m in messages if isinstance(m, ModelResponse))
        if done < len(steps):
            return ModelResponse(
                parts=[
                    ToolCallPart(n, a, tool_call_id=f"c{done}_{i}")
                    for i, (n, a) in enumerate(steps[done])
                ]
            )
        return ModelResponse(parts=[TextPart("done")])

    return FunctionModel(fn)


def deps(
    exec_by_call: dict[str, ExecHeaders] | None = None, page: PageContext | None = None
) -> RunDeps:
    return RunDeps(exec_by_call=exec_by_call or {}, page=page)


async def run(
    http: httpx2.AsyncClient,
    model: FunctionModel,
    token: str,
    d: RunDeps,
    *,
    settings: Settings | None = None,
    **kw: Any,
) -> Any:
    s = settings or make_settings()
    agent = build_agent(s, build_mcp(s, http), model=model)
    TOKEN.set(token)
    return await agent.run(
        kw.pop("prompt", "hi"),
        deps=d,
        usage_limits=UsageLimits(tool_calls_limit=s.max_tool_calls),
        **kw,
    )


async def test_read_tool_runs_immediately_with_bearer() -> None:
    server, calls = build_stub()
    async with stub_http(server) as http:
        res = await run(http, tool_script([("read_thing", {"name": "a"})]), "tok-1", deps())
    assert res.output == "done"
    assert [c["tool"] for c in calls] == ["read_thing"]
    assert calls[0]["auth"] == "Bearer tok-1"
    assert calls[0]["call_id"] == ""


async def test_write_tool_defers_and_resume_executes_with_exec_headers() -> None:
    server, calls = build_stub()
    conv = uuid4()
    model = tool_script([("write_thing", {"name": "x"})])
    async with stub_http(server) as http:
        first = await run(http, model, "tok", deps())
        assert isinstance(first.output, DeferredToolRequests)
        assert [c.tool_name for c in first.output.approvals] == ["write_thing"]
        assert calls == []
        call_id = first.output.approvals[0].tool_call_id
        ex = {call_id: ExecHeaders(conv, call_id, {"item-1": 3})}
        second = await run(
            http,
            model,
            "tok",
            deps(ex),
            message_history=first.all_messages(),
            prompt=None,
            deferred_tool_results=DeferredToolResults(approvals={call_id: True}),
        )
    assert second.output == "done"
    assert len(calls) == 1
    assert calls[0]["call_id"] == call_id
    assert calls[0]["conv"] == str(conv)
    assert json.loads(calls[0]["versions"]) == {"item-1": 3}


async def test_concurrent_approved_writes_see_own_call_id() -> None:
    server, calls = build_stub()
    model = tool_script([("write_thing", {"name": "a"}), ("write_thing", {"name": "b"})])
    conv = uuid4()
    async with stub_http(server) as http:
        first = await run(http, model, "tok", deps())
        ids = {c.tool_call_id: c for c in first.output.approvals}
        assert len(ids) == 2
        ex = {i: ExecHeaders(conv, i, {i: n}) for n, i in enumerate(ids)}
        await run(
            http,
            model,
            "tok",
            deps(ex),
            message_history=first.all_messages(),
            prompt=None,
            deferred_tool_results=DeferredToolResults(approvals=dict.fromkeys(ids, True)),
        )
    assert len(calls) == 2
    by_name = {c["extra"]: c for c in calls}
    for call in ids.values():
        name = json.loads(call.args if isinstance(call.args, str) else json.dumps(call.args))[
            "name"
        ]
        got = by_name[name]
        assert got["call_id"] == call.tool_call_id
        assert json.loads(got["versions"]) == {
            call.tool_call_id: list(ids).index(call.tool_call_id)
        }


async def test_unannotated_tool_defers() -> None:
    server, calls = build_stub()
    async with stub_http(server) as http:
        res = await run(http, tool_script([("unannotated", {"name": "z"})]), "tok", deps())
    assert isinstance(res.output, DeferredToolRequests)
    assert calls == []


async def test_tool_calls_limit_raises() -> None:
    server, _ = build_stub()
    model = tool_script(*[[("read_thing", {"name": str(i)})] for i in range(5)])
    s = make_settings(max_tool_calls=2)
    async with stub_http(server) as http:
        with pytest.raises(UsageLimitExceeded):
            await run(http, model, "tok", deps(), settings=s)


async def test_page_context_in_instructions() -> None:
    seen: list[str] = []

    def fn(messages: list[ModelMessage], info: AgentInfo) -> ModelResponse:
        seen.append(" ".join(str(getattr(m, "instructions", "")) for m in messages))
        return ModelResponse(parts=[TextPart("ok")])

    server, _ = build_stub()
    item = UUID("0190a1b2-0000-7000-8000-000000000001")
    page = PageContext(route="/items/1", entity="item", entity_id=item)
    async with stub_http(server) as http:
        await run(http, FunctionModel(fn), "tok", deps(page=page))
    assert f"המשתמש צופה כעת בפריט {item}" in seen[0]
    assert "אל תמציא מזהים" in seen[0]


async def test_no_page_context_no_page_line() -> None:
    seen: list[str] = []

    def fn(messages: list[ModelMessage], info: AgentInfo) -> ModelResponse:
        seen.append(" ".join(str(getattr(m, "instructions", "")) for m in messages))
        return ModelResponse(parts=[TextPart("ok")])

    server, _ = build_stub()
    async with stub_http(server) as http:
        await run(http, FunctionModel(fn), "tok", deps())
    assert "צופה כעת" not in seen[0]


async def test_multi_user_isolation() -> None:
    server, calls = build_stub()
    steps: list[list[tuple[str, dict[str, Any]]]] = [
        [("read_thing", {"name": str(i)})] for i in range(4)
    ]

    async def one(http: httpx2.AsyncClient, token: str) -> None:
        await run(http, tool_script(*steps), token, deps())

    async with stub_http(server) as http, anyio.create_task_group() as tg:
        tg.start_soon(one, http, "tenant-A")
        tg.start_soon(one, http, "tenant-B")
    assert len(calls) == 8
    for token in ("tenant-A", "tenant-B"):
        mine = [c for c in calls if c["auth"] == f"Bearer {token}"]
        assert len(mine) == 4
    assert {c["auth"] for c in calls} == {"Bearer tenant-A", "Bearer tenant-B"}


async def test_concurrent_approved_writes_across_users_do_not_bleed() -> None:
    server, calls = build_stub()
    model = tool_script([("write_thing", {"name": "w"})])
    conv = uuid4()

    async def one(http: httpx2.AsyncClient, token: str) -> None:
        first = await run(http, model, token, deps())
        cid = first.output.approvals[0].tool_call_id
        await run(
            http,
            model,
            token,
            deps({cid: ExecHeaders(conv, f"{token}-{cid}", {})}),
            message_history=first.all_messages(),
            prompt=None,
            deferred_tool_results=DeferredToolResults(approvals={cid: True}),
        )

    async with stub_http(server) as http, anyio.create_task_group() as tg:
        tg.start_soon(one, http, "A")
        tg.start_soon(one, http, "B")
    for c in calls:
        assert c["call_id"] == f"{c['auth'][-1]}-c0_0"


async def test_add_headers_without_context_adds_nothing() -> None:
    req = httpx2.Request("GET", "http://x")
    TOKEN.set(None)
    await add_headers(req)
    assert "authorization" not in req.headers
    assert "x-assistant-tool-call-id" not in req.headers


async def test_default_model_is_local_ollama() -> None:
    s = make_settings(chat_model="qwen3:8b", ollama_url="http://ollama:11434")
    async with httpx2.AsyncClient() as http:
        agent = build_agent(s, build_mcp(s, http))
    assert agent.model.model_name == "qwen3:8b"  # type: ignore[union-attr]
