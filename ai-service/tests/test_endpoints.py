"""HTTP/SSE endpoint tests and runtime-environment guarantees."""

from __future__ import annotations

import json
import os
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from typing import Any
from uuid import uuid4

import httpx
import pydantic_ai
import pytest
from fastapi import FastAPI
from openai import AsyncOpenAI
from pydantic_ai import _version_check

from app.main import create_app
from tests.stubs import build_server, make_settings, mcp_transport, preview_transport, scripted

HEADERS = {"X-Service-Secret": "s3cret"}


@asynccontextmanager
async def client(app: FastAPI) -> AsyncIterator[httpx.AsyncClient]:
    async with (
        app.router.lifespan_context(app),
        httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://ai") as c,
    ):
        yield c


def parse_sse(text: str) -> list[tuple[str, dict[str, Any]]]:
    out: list[tuple[str, dict[str, Any]]] = []
    for block in text.replace("\r\n", "\n").strip().split("\n\n"):
        event, data = "", ""
        for line in block.split("\n"):
            if line.startswith("event:"):
                event = line[6:].strip()
            elif line.startswith("data:"):
                data += line[5:].strip()
        if event:
            out.append((event, json.loads(data)))
    return out


async def test_chat_streams_named_sse_events() -> None:
    server, _ = build_server()
    model = scripted([("search_items", {"query": "q"})], "מצאתי")
    async with mcp_transport(server) as t:
        app = create_app(
            make_settings(),
            mcp_transport=t,
            preview_transport=preview_transport(),
            model=model,
        )
        async with client(app) as c:
            r = await c.post(
                "/v1/chat",
                json={"history": [], "message": "היי", "token": "tok"},
                headers=HEADERS,
            )
    assert r.status_code == 200
    assert r.headers["content-type"].startswith("text/event-stream")
    events = parse_sse(r.text)
    assert {e for e, _ in events} >= {"text_delta"}
    events = [(e, d) for e, d in events if e != "text_delta"]
    assert [e for e, _ in events] == ["tool_start", "tool_end", "done"]
    assert all(d["type"] == e for e, d in events)
    assert events[-1][1]["text"] == "מצאתי"


async def test_chat_then_resume_over_http() -> None:
    server, calls = build_server()
    model = scripted([("adjust_stock", {"item": "i1", "qty": "5"})], "בוצע")
    conv = str(uuid4())
    async with mcp_transport(server) as t:
        app = create_app(
            make_settings(),
            mcp_transport=t,
            preview_transport=preview_transport(),
            model=model,
        )
        async with client(app) as c:
            first = parse_sse(
                (
                    await c.post(
                        "/v1/chat",
                        json={"history": [], "message": "התאמה", "token": "tok"},
                        headers=HEADERS,
                    )
                ).text
            )
            assert [e for e, _ in first] == ["approval_required"]
            paused = first[0][1]
            cid = paused["actions"][0]["tool_call_id"]
            second = parse_sse(
                (
                    await c.post(
                        "/v1/chat/resume",
                        json={
                            "history": paused["new_messages"],
                            "token": "tok",
                            "decisions": [
                                {
                                    "tool_call_id": cid,
                                    "approved": True,
                                    "conversation_id": conv,
                                    "bound_versions": {"item-1": 3},
                                }
                            ],
                        },
                        headers=HEADERS,
                    )
                ).text
            )
    assert [e for e, _ in second if e != "text_delta"] == ["tool_start", "tool_end", "done"]
    assert second[-1][1]["invalidates"] == ["stock", "items"]
    assert [c["tool"] for c in calls] == ["adjust_stock"]


@pytest.mark.parametrize("path", ["/v1/chat", "/v1/chat/resume"])
async def test_unreadable_history_is_422_before_the_stream_starts(path: str) -> None:
    body: dict[str, Any] = {"history": [{"kind": "nonsense"}], "token": "tok"}
    if path == "/v1/chat":
        body["message"] = "היי"
    else:
        body["decisions"] = []
    app = create_app(make_settings(), model=scripted("x"))
    async with client(app) as c:
        r = await c.post(path, json=body, headers=HEADERS)
    assert r.status_code == 422
    assert not r.headers["content-type"].startswith("text/event-stream")


async def test_auth_still_enforced() -> None:
    app = create_app(make_settings(), preview_transport=preview_transport())
    async with client(app) as c:
        r = await c.post("/v1/chat", json={"history": [], "message": "x", "token": "t"})
    assert r.status_code == 401


async def test_route_longer_than_200_is_rejected() -> None:
    app = create_app(make_settings(), preview_transport=preview_transport())
    body = {"history": [], "message": "x", "token": "t", "page": {"route": "/" + "a" * 200}}
    async with client(app) as c:
        r = await c.post("/v1/chat", json=body, headers=HEADERS)
    assert r.status_code == 422
    body["page"] = {"route": "/" + "a" * 199}
    async with client(app) as c:
        ok = await c.post("/v1/chat", json=body, headers=HEADERS)
    assert ok.status_code != 422


def test_no_outbound_version_check_or_banner() -> None:
    create_app(make_settings())
    assert os.environ["PYDANTIC_AI_NO_VERSION_CHECK"] == "1"
    assert os.environ["PYDANTIC_AI_NO_BANNER"] == "1"
    assert _version_check.version_check_enabled() is False
    assert pydantic_ai.BANNER_ENABLED is False


async def test_lifespan_closes_owned_clients() -> None:
    app = create_app(make_settings())
    services = app.state.services
    async with client(app):
        assert not services.preview_client.is_closed
    assert services.preview_client.is_closed


async def test_ollama_client_is_built_once_reused_and_closed_by_lifespan(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    created: list[Any] = []
    real = AsyncOpenAI

    def counting(*args: Any, **kwargs: Any) -> Any:
        c = real(*args, **kwargs)
        created.append(c)
        return c

    monkeypatch.setattr("app.agent.AsyncOpenAI", counting)
    server, _ = build_server()
    s = make_settings(ai_mode="real", ollama_url="http://127.0.0.1:9")
    async with mcp_transport(server) as t:
        app = create_app(s, mcp_transport=t, preview_transport=preview_transport())
        async with client(app) as c:
            for _ in range(2):  # two runs against a refused Ollama
                r = await c.post(
                    "/v1/chat",
                    json={"history": [], "message": "x", "token": "t"},
                    headers=HEADERS,
                )
                assert "assistant.model_unavailable" in r.text
            assert len(created) == 1
            assert not created[0].is_closed()
        assert created[0].is_closed()
