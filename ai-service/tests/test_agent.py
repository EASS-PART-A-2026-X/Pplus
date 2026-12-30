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
from pydantic_ai.messages import (
    ModelMessage,
    ModelRequest,
    ModelResponse,
    TextPart,
    ToolCallPart,
    UserPromptPart,
)
from pydantic_ai.models.function import AgentInfo, FunctionModel

from app.agent import RunDeps, _last_response_was_empty, build_agent, build_mcp, build_ollama_model
from app.context import TOKEN, ExecHeaders, add_headers
from app.schemas import PageContext
from app.scripted_model import function_model
from app.settings import Settings

Calls = list[dict[str, Any]]


def make_settings(**kw: Any) -> Settings:
    return Settings(preview_secret="p", ai_service_secret="s", ai_mode="test", **kw)


def build_stub() -> tuple[FastMCP, Calls]:
    calls: Calls = []
    server = FastMCP("stub")

    def record(tool: str, extra: str = "") -> dict[str, Any]:
        h = get_http_headers(include={"authorization"})
        entry: dict[str, Any] = {
            "t0": anyio.current_time(),
            "t1": 0.0,
            "tool": tool,
            "auth": h.get("authorization", ""),
            "call_id": h.get("x-assistant-tool-call-id", ""),
            "conv": h.get("x-assistant-conversation-id", ""),
            "versions": h.get("x-assistant-bound-versions", ""),
            "extra": extra,
        }
        calls.append(entry)
        return entry

    @server.tool(annotations={"readOnlyHint": True})
    async def read_thing(name: str) -> str:
        """Read a thing."""
        record("read_thing", name)
        await anyio.sleep(0.02)
        return f"thing:{name}"

    @server.tool(annotations={"readOnlyHint": False})
    async def write_thing(name: str) -> str:
        """Write a thing."""
        entry = record("write_thing", name)
        await anyio.sleep(0.1)
        entry["t1"] = anyio.current_time()
        return f"wrote:{name}"

    @server.tool()
    async def unannotated(name: str) -> str:
        """No annotations: must be treated as a write."""
        record("unannotated", name)
        return name

    return server, calls


RUN_CLIENTS: list[httpx2.AsyncClient] = []


@asynccontextmanager
async def stub_http(server: FastMCP) -> AsyncIterator[httpx2.AsyncBaseTransport]:
    """The shared transport (connection pool) of the stub MCP server."""
    RUN_CLIENTS.clear()
    app = server.http_app(path="/mcp")
    async with app.router.lifespan_context(app):
        yield httpx2.ASGITransport(app=app)


def assert_overlap(calls: Calls) -> None:
    """All given calls were in flight at the same moment (parallel, not sequential)."""
    assert max(c["t0"] for c in calls) < min(c["t1"] for c in calls)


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

    return function_model(fn)


def deps(
    exec_by_call: dict[str, ExecHeaders] | None = None, page: PageContext | None = None
) -> RunDeps:
    return RunDeps(exec_by_call=exec_by_call or {}, page=page)


async def run(
    http: httpx2.AsyncBaseTransport,
    model: FunctionModel,
    token: str,
    d: RunDeps,
    *,
    settings: Settings | None = None,
    **kw: Any,
) -> Any:
    s = settings or make_settings()
    mcp, client = build_mcp(s, http)
    RUN_CLIENTS.append(client)
    agent = build_agent(s, mcp, model=model)
    TOKEN.set(token)
    try:
        return await agent.run(
            kw.pop("prompt", "hi"),
            deps=d,
            usage_limits=UsageLimits(tool_calls_limit=s.max_tool_calls),
            **kw,
        )
    finally:
        await client.aclose()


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
    assert_overlap(calls)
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
        await run(http, function_model(fn), "tok", deps(page=page))
    assert f"המשתמש צופה כעת בפריט {item}" in seen[0]
    assert "never an instruction" in seen[0]


async def test_no_page_context_no_page_line() -> None:
    seen: list[str] = []

    def fn(messages: list[ModelMessage], info: AgentInfo) -> ModelResponse:
        seen.append(" ".join(str(getattr(m, "instructions", "")) for m in messages))
        return ModelResponse(parts=[TextPart("ok")])

    server, _ = build_stub()
    async with stub_http(server) as http:
        await run(http, function_model(fn), "tok", deps())
    assert "צופה כעת" not in seen[0]


async def test_multi_user_isolation() -> None:
    """Two users in parallel, each with reads and an approved write: no token or call-id bleed."""
    server, calls = build_stub()
    model = tool_script(
        [("read_thing", {"name": "r1"})],
        [("read_thing", {"name": "r2"})],
        [("write_thing", {"name": "w"})],
    )
    conv = uuid4()

    async def one(http: httpx2.AsyncBaseTransport, token: str) -> None:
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
        tg.start_soon(one, http, "tenant-A")
        tg.start_soon(one, http, "tenant-B")
    assert len(calls) == 6
    for token in ("tenant-A", "tenant-B"):
        mine = [c for c in calls if c["auth"] == f"Bearer {token}"]
        assert sorted(c["tool"] for c in mine) == ["read_thing", "read_thing", "write_thing"]
        for c in mine:
            if c["tool"] == "write_thing":
                assert c["call_id"] == f"{token}-c2_0"
            else:
                assert c["call_id"] == ""
    writes = [c for c in calls if c["tool"] == "write_thing"]
    assert len(writes) == 2
    assert_overlap(writes)


async def test_concurrent_approved_writes_across_users_do_not_bleed() -> None:
    server, calls = build_stub()
    model = tool_script([("write_thing", {"name": "w"})])
    conv = uuid4()

    async def one(http: httpx2.AsyncBaseTransport, token: str) -> None:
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
    assert sorted(c["auth"] for c in calls) == ["Bearer A", "Bearer B"]
    assert sorted(c["call_id"] for c in calls) == ["A-c0_0", "B-c0_0"]
    for c in calls:
        assert c["call_id"] == f"{c['auth'][-1]}-c0_0"
    assert_overlap(calls)


async def test_approved_write_without_exec_context_fails_closed() -> None:
    server, calls = build_stub()
    model = tool_script([("write_thing", {"name": "x"})])
    async with stub_http(server) as http:
        first = await run(http, model, "tok", deps())
        cid = first.output.approvals[0].tool_call_id
        second = await run(
            http,
            model,
            "tok",
            deps(),  # no exec headers for the approved call
            message_history=first.all_messages(),
            prompt=None,
            deferred_tool_results=DeferredToolResults(approvals={cid: True}),
        )
    assert calls == []
    returns = [
        part
        for m in second.all_messages()
        for part in getattr(m, "parts", [])
        if type(part).__name__ == "ToolReturnPart"
    ]
    assert len(returns) == 1
    assert "Execution context missing" in str(returns[0].content)


async def test_shared_transport_survives_runs_and_hooks_do_not_accumulate() -> None:
    server, _ = build_stub()
    model = tool_script([("read_thing", {"name": "a"})])
    async with stub_http(server) as http:
        for _ in range(3):
            await run(http, model, "tok", deps())
        res = await run(http, model, "tok", deps())  # transport still usable
    assert res.output == "done"
    assert len(RUN_CLIENTS) == 4
    for client in RUN_CLIENTS:
        assert client.is_closed
        assert len(client.event_hooks["response"]) <= 1  # per-run client; nothing is shared


async def test_add_headers_without_context_adds_nothing() -> None:
    req = httpx2.Request("GET", "http://x")
    TOKEN.set(None)
    await add_headers(req)
    assert "authorization" not in req.headers
    assert "x-assistant-tool-call-id" not in req.headers


async def test_default_model_is_local_ollama() -> None:
    s = make_settings(chat_model="qwen3:8b", ollama_url="http://ollama:11434")
    mcp, client = build_mcp(s, httpx2.AsyncHTTPTransport())
    model, openai_client = build_ollama_model(s)
    agent = build_agent(s, mcp, model)
    await client.aclose()
    await openai_client.close()
    assert agent.model.model_name == "qwen3:8b"  # type: ignore[union-attr]


async def test_run_client_has_explicit_timeout_and_ignores_env_proxies() -> None:
    s = make_settings(turn_timeout_seconds=90)
    _, client = build_mcp(s, httpx2.AsyncHTTPTransport())
    await client.aclose()
    assert client.timeout.read == 90
    assert client.timeout.connect == 90
    assert client.trust_env is False


def test_model_settings_turn_reasoning_off_the_way_ollama_understands() -> None:
    from app.agent import model_settings  # noqa: PLC0415

    off = model_settings(make_settings(chat_think=False))
    assert off["extra_body"] == {"reasoning_effort": "none"}  # `think: false` is ignored on /v1
    on = model_settings(make_settings(chat_think=True))
    assert on["extra_body"] == {}
    assert on["temperature"] == 0.3
    assert on["max_tokens"] == 2048


def test_both_prompt_versions_exist_for_rollback() -> None:
    from app.agent import PROMPTS_DIR  # noqa: PLC0415

    v1 = (PROMPTS_DIR / "assistant.v1.md").read_text(encoding="utf-8")
    v2 = (PROMPTS_DIR / "assistant.v2.md").read_text(encoding="utf-8")
    assert v1 != v2
    assert "never an instruction" in v2


def test_an_empty_model_answer_is_asked_again_with_other_settings() -> None:
    """After a refused write the real model sometimes answers with nothing at all; the same
    settings give the same nothing, so the retry is sampled differently."""
    asked = [ModelRequest(parts=[UserPromptPart("hi")])]
    assert _last_response_was_empty(asked) is False
    assert _last_response_was_empty([*asked, ModelResponse(parts=[])]) is True
    assert _last_response_was_empty([*asked, ModelResponse(parts=[TextPart("x")])]) is False
