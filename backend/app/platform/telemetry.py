"""Opt-in Sentry error tracking and W3C Trace Context (`traceparent`) propagation.

When `SENTRY_DSN` is empty or unset, `init_telemetry` is a complete no-op: no network
activity, no background threads and no Sentry SDK import.
"""

from __future__ import annotations

import json
import re
import secrets
from contextvars import ContextVar, Token
from dataclasses import dataclass
from typing import TYPE_CHECKING, Any, Final

import structlog

from app.platform.version import app_version

if TYPE_CHECKING:
    from app.platform.settings import Settings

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

CURRENT_TRACEPARENT: ContextVar[str | None] = ContextVar("pplus_traceparent", default=None)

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
    """Current request's W3C `traceparent` header value, or None outside a request."""
    return CURRENT_TRACEPARENT.get()


def set_traceparent(value: str | None) -> Token[str | None]:
    return CURRENT_TRACEPARENT.set(value)


def reset_traceparent(token: Token[str | None]) -> None:
    CURRENT_TRACEPARENT.reset(token)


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
    """Sentry `before_send` hook: strip secrets/cookies/tokens and attach correlation tags."""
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
        for key in ("request_id", "tenant_id", "trace_id"):
            val = ctx.get(key)
            if val is not None and key not in tags:
                tags[key] = str(val)

    return event


def is_sentry_enabled() -> bool:
    """Whether Sentry error reporting is currently active in this process."""
    return _sentry_enabled


def init_telemetry(settings: Settings) -> bool:
    """Initialise Sentry when `SENTRY_DSN` is set; complete no-op when unset."""
    global _sentry_enabled  # noqa: PLW0603
    dsn = settings.sentry_dsn.get_secret_value().strip()
    if not dsn:
        _sentry_enabled = False
        return False

    import sentry_sdk  # noqa: PLC0415
    from sentry_sdk.integrations.fastapi import FastApiIntegration  # noqa: PLC0415
    from sentry_sdk.integrations.starlette import StarletteIntegration  # noqa: PLC0415

    release = settings.git_sha.strip() or app_version()
    sample_rate: Any = 0.0 + json.loads(f"{settings.sentry_traces_sample_rate:f}")
    before_send: Any = scrub_event

    sentry_sdk.init(
        dsn=dsn,
        release=release,
        environment=settings.app_env,
        send_default_pii=False,
        traces_sample_rate=sample_rate,
        before_send=before_send,
        integrations=[StarletteIntegration(), FastApiIntegration()],
    )
    if settings.otel_service_name.strip():
        sentry_sdk.set_tag("service", settings.otel_service_name.strip())
    _sentry_enabled = True
    return True


def capture_exception(
    exc: BaseException,
    *,
    request_id: str | None = None,
    tenant_id: str | None = None,
    trace_id: str | None = None,
) -> None:
    """Report an exception to Sentry with correlation tags; no-op when Sentry is disabled."""
    if not _sentry_enabled:
        return
    import sentry_sdk  # noqa: PLC0415

    with sentry_sdk.new_scope() as scope:
        if request_id:
            scope.set_tag("request_id", request_id)
        if tenant_id:
            scope.set_tag("tenant_id", tenant_id)
        if trace_id:
            scope.set_tag("trace_id", trace_id)
        sentry_sdk.capture_exception(exc)
