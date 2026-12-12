"""SseAwareGZipMiddleware leaves requests that accept an event stream uncompressed."""

from __future__ import annotations

import httpx
import pytest
from starlette.middleware.gzip import GZipMiddleware
from starlette.requests import Request
from starlette.responses import PlainTextResponse
from starlette.types import Receive, Scope, Send

from app.api.compression import SseAwareGZipMiddleware


async def _big(scope: Scope, receive: Receive, send: Send) -> None:
    # A type GZipMiddleware compresses (it already skips text/event-stream by itself), so the
    # bypass is proven by the request's Accept header alone.
    request = Request(scope, receive)
    await PlainTextResponse("x" * 5000)(request.scope, receive, send)


async def _get(middleware: type[GZipMiddleware], accept: str | None) -> httpx.Response:
    headers = {"Accept-Encoding": "gzip"}
    if accept is not None:
        headers["Accept"] = accept
    transport = httpx.ASGITransport(app=middleware(_big, minimum_size=1024))
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
        return await client.get("/", headers=headers)


@pytest.mark.parametrize("accept", [None, "application/json", "*/*"])
async def test_other_requests_are_compressed(accept: str | None) -> None:
    r = await _get(SseAwareGZipMiddleware, accept)
    assert r.headers["content-encoding"] == "gzip"
    assert r.text == "x" * 5000


@pytest.mark.parametrize("accept", ["text/event-stream", "text/html, text/event-stream;q=0.9"])
async def test_event_stream_requests_bypass_gzip(accept: str) -> None:
    assert (await _get(GZipMiddleware, accept)).headers["content-encoding"] == "gzip"
    r = await _get(SseAwareGZipMiddleware, accept)
    assert "content-encoding" not in r.headers
    assert r.text == "x" * 5000


async def test_non_http_scopes_pass_through() -> None:
    seen: list[str] = []

    async def app(scope: Scope, receive: Receive, send: Send) -> None:
        seen.append(scope["type"])

    async def receive() -> dict[str, str]:
        return {}

    async def send(message: dict[str, str]) -> None:
        pass

    await SseAwareGZipMiddleware(app)({"type": "lifespan"}, receive, send)  # type: ignore[arg-type]
    assert seen == ["lifespan"]
