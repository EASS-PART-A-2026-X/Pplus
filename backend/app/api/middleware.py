from __future__ import annotations

import time
import uuid
from typing import TYPE_CHECKING

import structlog
from starlette.datastructures import Headers, MutableHeaders
from starlette.requests import Request

from app.api.errors import unhandled_exception_response
from app.api.metrics import normalize_route, record_http_request
from app.platform.ids import uuid7
from app.platform.telemetry import (
    TRACEPARENT_HEADER,
    capture_exception,
    reset_traceparent,
    resolve_traceparent,
    set_traceparent,
)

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
    """Honour valid incoming X-Request-Id & W3C traceparent, else generate them; echo both."""

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        req_headers = Headers(scope=scope)
        incoming = req_headers.get(REQUEST_ID_HEADER)
        request_id = _valid_request_id(incoming) or str(uuid7())
        trace = resolve_traceparent(req_headers.get(TRACEPARENT_HEADER))

        state = scope.setdefault("state", {})
        state["request_id"] = request_id
        state["trace_id"] = trace.trace_id
        state["traceparent"] = trace.traceparent

        async def send_with_id(message: Message) -> None:
            if message["type"] == "http.response.start":
                headers = MutableHeaders(scope=message)
                headers[REQUEST_ID_HEADER] = request_id
                headers[TRACEPARENT_HEADER] = trace.traceparent
            await send(message)

        tp_token = set_traceparent(trace.traceparent)
        structlog.contextvars.bind_contextvars(request_id=request_id, trace_id=trace.trace_id)
        try:
            await self.app(scope, receive, send_with_id)
        finally:
            reset_traceparent(tp_token)
            structlog.contextvars.unbind_contextvars("request_id", "trace_id")


class RequestLoggingMiddleware:
    """One `request.completed` line and Prometheus HTTP metrics per request.

    Sits inside RequestIdMiddleware (request_id and trace_id come from the log context) and
    outside UnhandledErrorMiddleware, so it sees the final status of 500 responses too.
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
            duration_ns = time.perf_counter_ns() - started
            record_http_request(
                method=scope["method"],
                route=normalize_route(scope),
                status=status,
                duration_ns=duration_ns,
            )
            state = scope.get("state", {})
            fields: dict[str, object] = {}
            principal = state.get("principal")
            if principal is not None:
                fields["tenant_id"] = str(principal.tenant_id)
                fields["user_id"] = str(principal.user_id)
            log.info(
                "request.completed",
                request_id=state.get("request_id"),
                trace_id=state.get("trace_id"),
                method=scope["method"],
                path=scope["path"],
                status=status,
                duration_ms=duration_ns // 1_000_000,
                **fields,
            )


class UnhandledErrorMiddleware:
    """Innermost catch-all: turns unexpected exceptions into the problem+json 500.

    Runs inside CORSMiddleware and RequestIdMiddleware, so the 500 response still
    gets CORS, X-Request-Id and traceparent headers (ServerErrorMiddleware sits outside them).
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
            state = scope.get("state", {})
            principal = state.get("principal")
            capture_exception(
                exc,
                request_id=str(state["request_id"]) if state.get("request_id") else None,
                tenant_id=str(principal.tenant_id) if principal is not None else None,
                trace_id=str(state["trace_id"]) if state.get("trace_id") else None,
            )
            if started:
                raise
            response = await unhandled_exception_response(Request(scope), exc)
            await response(scope, receive, send)
