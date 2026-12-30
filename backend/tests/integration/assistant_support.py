"""Test doubles and helpers for the assistant turns (EX3 Tasks 13-14): a scripted ai-service
client, builders for its events and stored messages, the history invariant and a live server
(real sockets: httpx's ASGI transport buffers a response until the app has finished)."""

from __future__ import annotations

import asyncio
from collections.abc import AsyncGenerator, AsyncIterator, Callable
from contextlib import asynccontextmanager
from datetime import UTC, datetime
from typing import Any

import httpx
import uvicorn
from fastapi import FastAPI

from app.ai_client.schemas import (
    AiEvent,
    ApprovalRequired,
    CallMeta,
    ChatRequest,
    Done,
    PendingOut,
    Preview,
    PreviewLine,
    ResumeRequest,
    ToolEnd,
    ToolResult,
    ToolStart,
    user_prompt,
)
from tests.conftest import key
from tests.helpers import parse_sse

AT = datetime(2026, 11, 8, 8, 0, 0, tzinfo=UTC)
META = CallMeta(
    agent="assistant",
    prompt_version="assistant.v1",
    model="qwen3:8b",
    input_tokens=11,
    output_tokens=7,
    latency_ms=42,
)
SSE_HEADERS = {"Accept": "text/event-stream"}

Script = Callable[[ChatRequest], AsyncGenerator[AiEvent]]
ResumeScript = Callable[[ResumeRequest], AsyncGenerator[AiEvent]]


class FakeAi:
    """Stands in for `AiServiceClient`: `script(request)` yields the events of each chat."""

    def __init__(self, script: Script, resume_script: ResumeScript | None = None) -> None:
        self.script = script
        self.resume_script = resume_script
        self.chats: list[ChatRequest] = []
        self.resumes: list[ResumeRequest] = []
        self.closed = False
        self.resume_called = asyncio.Event()

    async def chat(self, req: ChatRequest) -> AsyncGenerator[AiEvent]:
        self.chats.append(req)
        async for event in self.script(req):
            yield event

    async def resume(self, req: ResumeRequest) -> AsyncGenerator[AiEvent]:
        self.resumes.append(req)
        self.resume_called.set()
        script = self.resume_script or default_resume
        async for event in script(req):
            yield event

    async def aclose(self) -> None:
        self.closed = True


def tool_returns(ids: list[str], at: datetime = AT) -> dict[str, Any]:
    """A request answering the paused tool calls `ids`."""
    return {
        "kind": "request",
        "parts": [
            {
                "part_kind": "tool-return",
                "tool_name": "adjust_stock",
                "tool_call_id": i,
                "content": "{}",
            }
            for i in ids
        ],
        "timestamp": at.isoformat(),
    }


def resume_done(
    req: ResumeRequest,
    *,
    ok: dict[str, bool] | None = None,
    text: str = "בוצע",
    invalidates: list[str] | None = None,
) -> Done:
    """The answer of a resume: every decision answered, one result per approved call."""
    ok = ok or {}
    return Done(
        new_messages=[tool_returns([d.tool_call_id for d in req.decisions]), text_response(text)],
        text=text,
        invalidates=["items"] if invalidates is None else invalidates,
        results=[
            ToolResult(
                tool_call_id=d.tool_call_id,
                ok=ok.get(d.tool_call_id, True),
                error_code=None if ok.get(d.tool_call_id, True) else "stock.negative",
            )
            for d in req.decisions
            if d.approved
        ],
        meta=META,
    )


async def default_resume(req: ResumeRequest) -> AsyncGenerator[AiEvent]:
    yield resume_done(req)


def resume_raising(exc: Exception | None) -> ResumeScript:
    """A resume script that fails with `exc` before yielding anything."""

    async def script(req: ResumeRequest) -> AsyncGenerator[AiEvent]:
        if exc is not None:
            raise exc
        yield resume_done(req)

    return script


def raising(exc: Exception | None) -> Script:
    """A script whose chat fails with `exc` before yielding anything."""

    async def script(req: ChatRequest) -> AsyncGenerator[AiEvent]:
        if exc is not None:
            raise exc
        yield done(req)

    return script


def app_of(client: httpx.AsyncClient) -> FastAPI:
    transport = client._transport
    assert isinstance(transport, httpx.ASGITransport)
    app = transport.app
    assert isinstance(app, FastAPI)
    return app


def install(client: httpx.AsyncClient, script: Script) -> FakeAi:
    fake = FakeAi(script)
    app_of(client).state.ai_client = fake
    return fake


def text_response(text: str) -> dict[str, Any]:
    return {
        "kind": "response",
        "parts": [{"part_kind": "text", "content": text}],
        "timestamp": "2026-11-08T08:00:01Z",
    }


def call_response(*calls: tuple[str, str]) -> dict[str, Any]:
    return {
        "kind": "response",
        "parts": [
            {"part_kind": "tool-call", "tool_name": t, "tool_call_id": i, "args": {"a": 1}}
            for t, i in calls
        ],
        "timestamp": "2026-11-08T08:00:01Z",
    }


def done(req: ChatRequest, text: str = "תשובה", invalidates: list[str] | None = None) -> Done:
    return Done(
        new_messages=[user_prompt(req.message, AT), text_response(text)],
        text=text,
        invalidates=invalidates or [],
        results=[],
        meta=META,
    )


def preview(title: str = "אישור") -> Preview:
    return Preview(
        title_he=title,
        title_en="Approve",
        lines=[PreviewLine(label_he="כמות", before="1", after="2")],
        bound_versions={"item": 3},
        invalidates=["items"],
        confirm_label_he="אשר",
    )


def approval(req: ChatRequest, *calls: tuple[str, str]) -> ApprovalRequired:
    return ApprovalRequired(
        new_messages=[user_prompt(req.message, AT), call_response(*calls)],
        actions=[
            PendingOut(tool_call_id=i, tool=t, args={"a": 1}, preview=preview()) for t, i in calls
        ],
        meta=META,
    )


async def reply(req: ChatRequest) -> AsyncGenerator[AiEvent]:
    """The default script: one read tool, then an answer."""
    yield ToolStart(tool="search_items", label_he="מחפש פריט")
    yield ToolEnd(tool="search_items", ok=True)
    yield done(req)


async def new_conversation(client: httpx.AsyncClient) -> str:
    r = await client.post("/api/v1/assistant/conversations", headers=key())
    assert r.status_code == 201, r.text
    return str(r.json()["id"])


async def send(
    client: httpx.AsyncClient,
    conversation_id: str,
    text: str = "כמה יש במלאי?",
    *,
    headers: dict[str, str] | None = None,
) -> httpx.Response:
    return await client.post(
        f"/api/v1/assistant/conversations/{conversation_id}/messages",
        json={"text": text},
        headers=headers if headers is not None else {**key(), **SSE_HEADERS},
    )


def sse(response: httpx.Response) -> list[dict[str, Any]]:
    assert response.status_code == 200, response.text
    return parse_sse(response.text)


def names(response: httpx.Response) -> list[str]:
    return [e["event"] for e in sse(response)]


def assert_valid_history(history: list[dict[str, Any]]) -> None:
    """The history invariant: every tool call answered, no two consecutive user prompts."""
    open_calls: set[str] = set()
    last_was_prompt = False
    for message in history:
        is_prompt = False
        for part in message["parts"]:
            kind = part["part_kind"]
            if kind == "tool-call":
                open_calls.add(part["tool_call_id"])
            elif kind == "tool-return":
                assert part["tool_call_id"] in open_calls, f"return without call: {part}"
                open_calls.discard(part["tool_call_id"])
            elif kind == "user-prompt":
                assert not open_calls, f"prompt while calls are open: {open_calls}"
                assert not last_was_prompt, "two consecutive user prompts"
                is_prompt = True
        last_was_prompt = is_prompt
    assert not open_calls, f"unanswered tool calls: {open_calls}"
    assert not last_was_prompt, "history ends with a user prompt"


@asynccontextmanager
async def live_server(app: FastAPI) -> AsyncIterator[str]:
    """Serve `app` on a free local port; yields its base URL."""
    config = uvicorn.Config(
        app,
        host="127.0.0.1",
        port=0,
        log_level="warning",
        lifespan="off",
        timeout_graceful_shutdown=1,
    )
    server = uvicorn.Server(config)
    task = asyncio.create_task(server.serve())
    while not server.started:
        if task.done():
            task.result()
        await asyncio.sleep(0.01)
    port = server.servers[0].sockets[0].getsockname()[1]
    try:
        yield f"http://127.0.0.1:{port}"
    finally:
        server.should_exit = True
        await task


async def decide(
    client: httpx.AsyncClient,
    conversation_id: str,
    turn: int,
    decisions: dict[str, bool],
    *,
    headers: dict[str, str] | None = None,
) -> httpx.Response:
    return await client.post(
        f"/api/v1/assistant/conversations/{conversation_id}/actions",
        json={
            "turn": turn,
            "decisions": [{"tool_call_id": i, "approved": a} for i, a in decisions.items()],
        },
        headers=headers if headers is not None else {**key(), **SSE_HEADERS},
    )
