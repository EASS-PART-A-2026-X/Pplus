"""Unit tests for ai-service telemetry: W3C traceparent propagation & opt-in Sentry."""

from __future__ import annotations

from typing import Any
from unittest.mock import MagicMock

import httpx2
import pytest
import sentry_sdk
import structlog
from pydantic import SecretStr
from pydantic_ai.messages import ToolCallPart

from app import telemetry
from app.context import TOKEN, add_headers
from app.main import create_app
from app.runner import Services, fetch_preview
from app.settings import Settings

_VALID_TP = "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01"
_VALID_TRACE_ID = "4bf92f3577b34da6a3ce929d0e0e4736"


def _settings(**overrides: Any) -> Settings:
    return Settings.model_validate(
        {
            "preview_secret": SecretStr("prev-sec"),
            "ai_service_secret": SecretStr("svc-sec"),
            **overrides,
        }
    )


def test_parse_and_generate_traceparent() -> None:
    parsed = telemetry.parse_traceparent(_VALID_TP)
    assert parsed is not None
    assert parsed.trace_id == _VALID_TRACE_ID
    assert parsed.span_id == "00f067aa0ba902b7"

    assert telemetry.parse_traceparent(None) is None
    assert telemetry.parse_traceparent("bogus") is None
    assert telemetry.parse_traceparent("00-" + "0" * 32 + "-00f067aa0ba902b7-01") is None

    generated = telemetry.generate_traceparent()
    assert telemetry.parse_traceparent(generated.traceparent) == generated


async def test_middleware_accepts_and_echoes_traceparent_and_binds_trace_id() -> None:
    app = create_app(_settings())
    observed_ctx: dict[str, Any] = {}

    @app.get("/_trace_probe")
    async def probe() -> dict[str, str | None]:
        observed_ctx.update(structlog.contextvars.get_contextvars())
        return {"traceparent": telemetry.get_traceparent()}

    async with httpx2.AsyncClient(
        transport=httpx2.ASGITransport(app=app), base_url="http://test"
    ) as client:
        r = await client.get("/_trace_probe", headers={"traceparent": _VALID_TP})
        r_gen = await client.get("/health")

    assert r.status_code == 200
    assert r.headers["traceparent"] == _VALID_TP
    assert r.json()["traceparent"] == _VALID_TP
    assert observed_ctx["trace_id"] == _VALID_TRACE_ID
    assert telemetry.get_traceparent() is None

    assert r_gen.status_code == 200
    assert telemetry.parse_traceparent(r_gen.headers.get("traceparent")) is not None


async def test_middleware_passes_non_http_scopes_through() -> None:
    seen: list[str] = []

    async def inner(scope: Any, _receive: Any, _send: Any) -> None:
        seen.append(str(scope["type"]))

    async def _noop(*_: Any) -> Any:
        return {}

    await telemetry.TraceContextMiddleware(inner)({"type": "lifespan"}, _noop, _noop)
    assert seen == ["lifespan"]


async def test_add_headers_forwards_traceparent_to_mcp_calls() -> None:
    req = httpx2.Request("POST", "http://mcp-server:8200/mcp")
    tok_auth = TOKEN.set("user-token")
    tok_tp = telemetry.set_traceparent(_VALID_TP)
    try:
        await add_headers(req)
    finally:
        TOKEN.reset(tok_auth)
        telemetry.reset_traceparent(tok_tp)

    assert req.headers["Authorization"] == "Bearer user-token"
    assert req.headers["traceparent"] == _VALID_TP


async def test_fetch_preview_forwards_traceparent() -> None:
    seen: list[httpx2.Request] = []

    def handler(request: httpx2.Request) -> httpx2.Response:
        seen.append(request)
        return httpx2.Response(
            200,
            json={
                "title_he": "כותרת",
                "title_en": "Title",
                "lines": [],
                "bound_versions": {},
                "invalidates": [],
                "confirm_label_he": "אשר",
            },
        )

    preview_client = httpx2.AsyncClient(transport=httpx2.MockTransport(handler))
    services = Services(
        settings=_settings(),
        mcp_transport=httpx2.MockTransport(lambda _: httpx2.Response(200)),
        preview_client=preview_client,
        model=MagicMock(),
    )
    call = ToolCallPart(tool_name="adjust_stock", args={"item": "x"}, tool_call_id="c1")
    tok_tp = telemetry.set_traceparent(_VALID_TP)
    try:
        await fetch_preview(services, "tok", call)
    finally:
        telemetry.reset_traceparent(tok_tp)
        await preview_client.aclose()

    assert len(seen) == 1
    assert seen[0].headers["traceparent"] == _VALID_TP


def test_sentry_noop_when_dsn_unset_and_scrubs_when_enabled(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    init_spy = MagicMock()
    monkeypatch.setattr(sentry_sdk, "init", init_spy)
    assert telemetry.init_telemetry(_settings(sentry_dsn=SecretStr(""))) is False
    assert telemetry.is_sentry_enabled() is False
    init_spy.assert_not_called()

    captured: dict[str, Any] = {}
    monkeypatch.setattr(sentry_sdk, "init", lambda **kw: captured.update(kw))
    try:
        ok = telemetry.init_telemetry(
            _settings(
                app_env="production",
                git_sha="sha999",
                sentry_dsn=SecretStr("https://pub@example.ingest.sentry.io/2"),
                sentry_traces_sample_rate=0.1,
            )
        )
        assert ok is True
        assert telemetry.is_sentry_enabled() is True
        assert captured["release"] == "sha999"
        assert captured["environment"] == "production"
        assert captured["send_default_pii"] is False
        assert captured["traces_sample_rate"] == 0.1
        assert captured["before_send"] is telemetry.scrub_event
    finally:
        telemetry.init_telemetry(_settings(sentry_dsn=SecretStr("")))

    structlog.contextvars.bind_contextvars(trace_id=_VALID_TRACE_ID)
    try:
        cleaned = telemetry.scrub_event(
            {
                "request": {
                    "headers": {
                        "Authorization": "Bearer secret",
                        "X-Service-Secret": "s1",
                        "X-Preview-Secret": "s2",
                        "Cookie": "sid=1",
                        "X-CSRF-Token": "c1",
                        "Accept": "text/event-stream",
                    },
                    "cookies": {"sid": "1"},
                    "data": {"password": "pw", "totp_secret": "otp", "token": "t", "q": "ok"},
                },
                "extra": {"token": "t2", "safe": 1},
            }
        )
    finally:
        structlog.contextvars.unbind_contextvars("trace_id")

    assert cleaned["request"]["headers"]["Authorization"] == "[Filtered]"
    assert cleaned["request"]["headers"]["X-Service-Secret"] == "[Filtered]"
    assert cleaned["request"]["headers"]["X-Preview-Secret"] == "[Filtered]"
    assert cleaned["request"]["headers"]["Cookie"] == "[Filtered]"
    assert cleaned["request"]["headers"]["X-CSRF-Token"] == "[Filtered]"
    assert cleaned["request"]["headers"]["Accept"] == "text/event-stream"
    assert cleaned["request"]["cookies"] == "[Filtered]"
    assert cleaned["request"]["data"] == {
        "password": "[Filtered]",
        "totp_secret": "[Filtered]",
        "token": "[Filtered]",
        "q": "ok",
    }
    assert cleaned["extra"] == {"token": "[Filtered]", "safe": 1}
    assert cleaned["tags"]["trace_id"] == _VALID_TRACE_ID
