from __future__ import annotations

import time
import uuid
from typing import TYPE_CHECKING

import structlog
from starlette.datastructures import Headers, MutableHeaders
from starlette.requests import Request

from app.api.errors import unhandled_exception_response
from app.platform.ids import uuid7

if TYPE_CHECKING:
    from starlette.types import ASGIApp, Message, Receive, Scope, Send

log = structlog.get_logger()

REQUEST_ID_HEADER = "X-Request-Id"


def _valid_request_id(value: str | None) -> str | None:
    if value is None:
        return None
    try:
        uuid.UUID(value)
    except ValueError:
        return None
    return value


class RequestIdMiddleware:
    """Honour a valid incoming X-Request-Id (UUID), else generate a UUIDv7; echo on response."""

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        incoming = Headers(scope=scope).get(REQUEST_ID_HEADER)
        request_id = _valid_request_id(incoming) or str(uuid7())
        scope.setdefault("state", {})["request_id"] = request_id

        async def send_with_id(message: Message) -> None:
            if message["type"] == "http.response.start":
                headers = MutableHeaders(scope=message)
                headers[REQUEST_ID_HEADER] = request_id
            await send(message)

        structlog.contextvars.bind_contextvars(request_id=request_id)
        try:
            await self.app(scope, receive, send_with_id)
        finally:
            structlog.contextvars.unbind_contextvars("request_id")


class RequestLoggingMiddleware:
    """One `request.completed` line per request: method, path (no query), status, duration.

    Sits inside RequestIdMiddleware (request_id comes from the log context) and outside
    UnhandledErrorMiddleware, so it sees the final status of 500 responses too.
    tenant_id/user_id are added when authentication has resolved a principal. Headers,
    query strings and bodies are never logged.
    """

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        started = time.perf_counter_ns()
        status = 500

        async def capture_send(message: Message) -> None:
            nonlocal status
            if message["type"] == "http.response.start":
                status = int(message["status"])
            await send(message)

        try:
            await self.app(scope, receive, capture_send)
        finally:
            fields: dict[str, object] = {}
            principal = scope.get("state", {}).get("principal")
            if principal is not None:
                fields["tenant_id"] = str(principal.tenant_id)
                fields["user_id"] = str(principal.user_id)
            log.info(
                "request.completed",
                request_id=scope.get("state", {}).get("request_id"),
                method=scope["method"],
                path=scope["path"],
                status=status,
                duration_ms=(time.perf_counter_ns() - started) // 1_000_000,
                **fields,
            )


class UnhandledErrorMiddleware:
    """Innermost catch-all: turns unexpected exceptions into the problem+json 500.

    Runs inside CORSMiddleware and RequestIdMiddleware, so the 500 response still
    gets CORS and X-Request-Id headers (ServerErrorMiddleware sits outside them).
    """

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        started = False

        async def tracking_send(message: Message) -> None:
            nonlocal started
            if message["type"] == "http.response.start":
                started = True
            await send(message)

        try:
            await self.app(scope, receive, tracking_send)
        except Exception as exc:
            if started:
                raise
            response = await unhandled_exception_response(Request(scope), exc)
            await response(scope, receive, send)
