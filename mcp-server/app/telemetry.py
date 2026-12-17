"""Opt-in Sentry error tracking and W3C Trace Context (`traceparent`) propagation for mcp-server.

When `SENTRY_DSN` is empty or unset, `init_telemetry` is a complete no-op: no network
activity, no background threads and no Sentry SDK import.
"""

from __future__ import annotations

import os
import re
import secrets
from contextvars import ContextVar, Token
from dataclasses import dataclass
from typing import TYPE_CHECKING, Any, Final

import structlog
from starlette.datastructures import Headers, MutableHeaders

if TYPE_CHECKING:
    from starlette.types import ASGIApp, Message, Receive, Scope, Send

    from app.settings import Settings

TRACEPARENT_HEADER: Final = "traceparent"
_TRACEPARENT_RE: Final = re.compile(r"^00-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})$")
_ZERO_TRACE_ID: Final = "0" * 32
_ZERO_SPAN_ID: Final = "0" * 16
_REDACTED: Final = "[Filtered]"

_SENSITIVE_EXACT: Final[frozenset[str]] = frozenset(
    {
        "authorization",
        "cookie",
        "set-cookie",
        "x-csrf-token",
        "x-service-secret",
        "x-preview-secret",
        "password",
        "totp_secret",
        "token",
        "secret",
        "api_key",
        "apikey",
        "x-api-key",
    }
)
_SENSITIVE_SUFFIXES: Final[tuple[str, ...]] = (
    "_token",
    "-token",
    "_secret",
    "-secret",
    "_password",
    "-password",
)

CURRENT_TRACEPARENT: ContextVar[str | None] = ContextVar("pplus_mcp_traceparent", default=None)

_sentry_enabled = False


@dataclass(frozen=True)
class TraceContext:
    """Parsed or generated W3C `traceparent` value."""

    traceparent: str
    trace_id: str
    span_id: str
    flags: str = "01"


def parse_traceparent(value: str | None) -> TraceContext | None:
    """Parse a W3C `traceparent` header (`00-<32hex>-<16hex>-<2hex>`), or return None."""
    if not value:
        return None
    cleaned = value.strip()
    match = _TRACEPARENT_RE.match(cleaned)
    if match is None:
        return None
    trace_id, span_id, flags = match.groups()
    if trace_id == _ZERO_TRACE_ID or span_id == _ZERO_SPAN_ID:
        return None
    return TraceContext(traceparent=cleaned, trace_id=trace_id, span_id=span_id, flags=flags)


def _nonzero_hex(num_bytes: int) -> str:
    value = secrets.token_hex(num_bytes)
    while value == "0" * (num_bytes * 2):
        value = secrets.token_hex(num_bytes)
    return value


def generate_traceparent(*, flags: str = "01") -> TraceContext:
    """Generate a fresh W3C `traceparent` context with 128-bit trace_id and 64-bit span_id."""
    trace_id = _nonzero_hex(16)
    span_id = _nonzero_hex(8)
    return TraceContext(
        traceparent=f"00-{trace_id}-{span_id}-{flags}",
        trace_id=trace_id,
        span_id=span_id,
        flags=flags,
    )


def resolve_traceparent(value: str | None) -> TraceContext:
    """Honour a valid incoming `traceparent`, otherwise generate a new one."""
    return parse_traceparent(value) or generate_traceparent()


def get_traceparent() -> str | None:
    return CURRENT_TRACEPARENT.get()


def set_traceparent(value: str | None) -> Token[str | None]:
    return CURRENT_TRACEPARENT.set(value)


def reset_traceparent(token: Token[str | None]) -> None:
    CURRENT_TRACEPARENT.reset(token)


class TraceContextMiddleware:
    """Read/generate W3C `traceparent`, bind `trace_id` to structlog, and echo on responses."""

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        trace = resolve_traceparent(Headers(scope=scope).get(TRACEPARENT_HEADER))
        state = scope.setdefault("state", {})
        state["trace_id"] = trace.trace_id
        state["traceparent"] = trace.traceparent

        async def send_with_trace(message: Message) -> None:
            if message["type"] == "http.response.start":
                headers = MutableHeaders(scope=message)
                headers[TRACEPARENT_HEADER] = trace.traceparent
            await send(message)

        tp_token = set_traceparent(trace.traceparent)
        structlog.contextvars.bind_contextvars(trace_id=trace.trace_id)
        try:
            await self.app(scope, receive, send_with_trace)
        finally:
            reset_traceparent(tp_token)
            structlog.contextvars.unbind_contextvars("trace_id")


def _is_sensitive_key(key: str) -> bool:
    low = key.strip().lower()
    normalized = low.replace("-", "_")
    return (
        low in _SENSITIVE_EXACT
        or normalized in _SENSITIVE_EXACT
        or low.endswith(_SENSITIVE_SUFFIXES)
    )


def _scrub_headers(headers: Any) -> Any:
    if isinstance(headers, dict):
        return {
            k: (_REDACTED if isinstance(k, str) and _is_sensitive_key(k) else v)
            for k, v in headers.items()
        }
    if isinstance(headers, list):
        out: list[Any] = []
        for entry in headers:
            if (
                isinstance(entry, (list, tuple))
                and len(entry) == 2  # noqa: PLR2004
                and isinstance(entry[0], str)
                and _is_sensitive_key(entry[0])
            ):
                out.append([entry[0], _REDACTED])
            else:
                out.append(entry)
        return out
    return headers


def _scrub_value(value: Any) -> Any:
    if isinstance(value, dict):
        return {
            k: (_REDACTED if isinstance(k, str) and _is_sensitive_key(k) else _scrub_value(v))
            for k, v in value.items()
        }
    if isinstance(value, list):
        return [_scrub_value(item) for item in value]
    return value


def scrub_event(event: dict[str, Any], _hint: Any = None) -> dict[str, Any]:
    """Sentry `before_send` hook: strip secrets/cookies/tokens and attach trace_id tag."""
    request = event.get("request")
    if isinstance(request, dict):
        if "headers" in request:
            request["headers"] = _scrub_headers(request["headers"])
        if "cookies" in request:
            request["cookies"] = _REDACTED
        if "data" in request:
            request["data"] = _scrub_value(request["data"])
        if "env" in request:
            request["env"] = _scrub_value(request["env"])

    for section in ("extra", "contexts"):
        if section in event:
            event[section] = _scrub_value(event[section])

    breadcrumbs = event.get("breadcrumbs")
    if isinstance(breadcrumbs, dict) and isinstance(breadcrumbs.get("values"), list):
        breadcrumbs["values"] = [_scrub_value(crumb) for crumb in breadcrumbs["values"]]
    elif isinstance(breadcrumbs, list):
        event["breadcrumbs"] = [_scrub_value(crumb) for crumb in breadcrumbs]

    ctx = structlog.contextvars.get_contextvars()
    tags = event.setdefault("tags", {})
    if isinstance(tags, dict):
        trace_id = ctx.get("trace_id")
        if trace_id is not None and "trace_id" not in tags:
            tags["trace_id"] = str(trace_id)

    return event


def is_sentry_enabled() -> bool:
    return _sentry_enabled


def _init_sentry(*, dsn: str, release: str, environment: str, traces_sample_rate: float) -> bool:
    global _sentry_enabled  # noqa: PLW0603
    cleaned = dsn.strip()
    if not cleaned:
        _sentry_enabled = False
        return False

    import sentry_sdk  # noqa: PLC0415
    from sentry_sdk.integrations.starlette import StarletteIntegration  # noqa: PLC0415

    before_send: Any = scrub_event
    sentry_sdk.init(
        dsn=cleaned,
        release=release,
        environment=environment,
        send_default_pii=False,
        traces_sample_rate=traces_sample_rate,
        before_send=before_send,
        integrations=[StarletteIntegration()],
    )
    _sentry_enabled = True
    return True


def init_telemetry(settings: Settings) -> bool:
    """Initialise Sentry from `Settings` when `SENTRY_DSN` is set; no-op when unset."""
    release = settings.git_sha.strip() or os.environ.get("GIT_SHA", "").strip() or "0.1.0"
    return _init_sentry(
        dsn=settings.sentry_dsn.get_secret_value(),
        release=release,
        environment=settings.app_env,
        traces_sample_rate=settings.sentry_traces_sample_rate,
    )


def init_telemetry_from_env() -> bool:
    """Initialise Sentry from environment variables without requiring unrelated settings."""
    dsn = os.environ.get("SENTRY_DSN", "").strip()
    if not dsn:
        global _sentry_enabled  # noqa: PLW0603
        _sentry_enabled = False
        return False
    release = os.environ.get("GIT_SHA", "").strip() or "0.1.0"
    environment = os.environ.get("APP_ENV", "development").strip() or "development"
    try:
        rate = float(os.environ.get("SENTRY_TRACES_SAMPLE_RATE", "0"))
    except ValueError:
        rate = 0.0
    rate = min(max(rate, 0.0), 1.0)
    return _init_sentry(
        dsn=dsn,
        release=release,
        environment=environment,
        traces_sample_rate=rate,
    )
