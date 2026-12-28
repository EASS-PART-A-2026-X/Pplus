"""Unit tests for mcp-server telemetry: W3C traceparent propagation & opt-in Sentry."""

from __future__ import annotations

from collections.abc import Callable, MutableMapping
from typing import Any
from unittest.mock import MagicMock

import httpx
import pytest
import sentry_sdk
import structlog
from pydantic import SecretStr
from starlette.testclient import TestClient

from app import backend as backend_module
from app import preview as preview_module
from app import telemetry
from app.backend import BackendClient, client_from_request
from app.main import build_app
from app.settings import Settings
from tests.conftest import Responses

Factory = Callable[[Responses], httpx.AsyncClient]
_VALID_TP = "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01"
_VALID_TRACE_ID = "4bf92f3577b34da6a3ce929d0e0e4736"


def test_parse_and_generate_traceparent() -> None:
    parsed = telemetry.parse_traceparent(_VALID_TP)
    assert parsed is not None
    assert parsed.trace_id == _VALID_TRACE_ID
    assert parsed.span_id == "00f067aa0ba902b7"

    assert telemetry.parse_traceparent(None) is None
    assert telemetry.parse_traceparent("bad") is None
    assert telemetry.parse_traceparent("00-" + "0" * 32 + "-00f067aa0ba902b7-01") is None

    generated = telemetry.generate_traceparent()
    assert telemetry.parse_traceparent(generated.traceparent) == generated


def test_app_middleware_echoes_or_generates_traceparent() -> None:
    with TestClient(build_app()) as client:
        r = client.get("/health", headers={"traceparent": _VALID_TP})
        assert r.status_code == 200
        assert r.headers["traceparent"] == _VALID_TP

        r2 = client.get("/health")
        assert r2.status_code == 200
        assert telemetry.parse_traceparent(r2.headers.get("traceparent")) is not None


async def test_middleware_binds_trace_id_and_passes_non_http_through() -> None:
    seen_types: list[str] = []
    seen_ctx: dict[str, Any] = {}

    async def inner(scope: Any, _receive: Any, send: Any) -> None:
        seen_types.append(str(scope["type"]))
        if scope["type"] == "http":
            seen_ctx.update(structlog.contextvars.get_contextvars())
            await send({"type": "http.response.start", "status": 200, "headers": []})
            await send({"type": "http.response.body", "body": b"ok"})

    async def _receive() -> dict[str, Any]:
        return {}

    sent: list[MutableMapping[str, Any]] = []

    async def _send(msg: MutableMapping[str, Any]) -> None:
        sent.append(msg)

    mw = telemetry.TraceContextMiddleware(inner)
    await mw({"type": "lifespan"}, _receive, _send)
    await mw(
        {"type": "http", "headers": [(b"traceparent", _VALID_TP.encode())]},
        _receive,
        _send,
    )
    assert seen_types == ["lifespan", "http"]
    assert seen_ctx["trace_id"] == _VALID_TRACE_ID
    assert telemetry.get_traceparent() is None


async def test_backend_client_forwards_traceparent_from_contextvar(
    make_http: Factory, recorded: list[httpx.Request]
) -> None:
    http = make_http({("GET", "/api/v1/items"): {"items": []}})
    tok = telemetry.set_traceparent(_VALID_TP)
    try:
        await BackendClient(http, "tok-1", None).get("/api/v1/items")
    finally:
        telemetry.reset_traceparent(tok)

    assert len(recorded) == 1
    assert recorded[0].headers["traceparent"] == _VALID_TP


def test_client_from_request_extracts_traceparent_header(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(
        backend_module,
        "get_http_headers",
        lambda include_all=False: {
            "authorization": "Bearer abc",
            "traceparent": _VALID_TP,
        },
    )
    client = client_from_request()
    assert client.traceparent == _VALID_TP


async def test_preview_route_forwards_traceparent_to_backend(
    monkeypatch: pytest.MonkeyPatch,
    make_http: Factory,
    recorded: list[httpx.Request],
) -> None:
    item_id = "0190f5a0-0000-7000-8000-000000000010"
    item_payload = {
        "id": item_id,
        "sku": "SKU-1",
        "name_he": "ארגז",
        "name_en": "Box",
        "base_uom_code": "unit",
        "display_uom_code": "unit",
        "version": 1,
    }
    http = make_http(
        {
            ("GET", "/api/v1/items"): {"items": [item_payload]},
            ("GET", f"/api/v1/items/{item_id}"): item_payload,
        }
    )
    monkeypatch.setattr(preview_module, "_http", lambda: http)

    with TestClient(build_app()) as client:
        r = client.post(
            "/internal/preview",
            json={"tool": "publish_item", "args": {"item_sku": "SKU-1"}},
            headers={
                "Authorization": "Bearer user-tok",
                "X-Preview-Secret": "test-secret",
                "traceparent": _VALID_TP,
            },
        )
    assert r.status_code == 200
    assert r.headers["traceparent"] == _VALID_TP
    assert recorded
    assert all(req.headers.get("traceparent") == _VALID_TP for req in recorded)


def test_sentry_noop_and_scrubber(monkeypatch: pytest.MonkeyPatch) -> None:
    init_spy = MagicMock()
    monkeypatch.setattr(sentry_sdk, "init", init_spy)
    monkeypatch.delenv("SENTRY_DSN", raising=False)

    assert telemetry.init_telemetry_from_env() is False
    assert telemetry.is_sentry_enabled() is False
    settings = Settings(_env_file=None, preview_secret=SecretStr("p"), sentry_dsn=SecretStr(""))
    assert telemetry.init_telemetry(settings) is False
    init_spy.assert_not_called()

    captured: dict[str, Any] = {}
    monkeypatch.setattr(sentry_sdk, "init", lambda **kw: captured.update(kw))
    try:
        settings_on = Settings(
            _env_file=None,
            preview_secret=SecretStr("p"),
            app_env="production",
            git_sha="mcp123",
            sentry_dsn=SecretStr("https://pub@example.ingest.sentry.io/3"),
            sentry_traces_sample_rate=0.2,
        )
        assert telemetry.init_telemetry(settings_on) is True
        assert telemetry.is_sentry_enabled() is True
        assert captured["release"] == "mcp123"
        assert captured["environment"] == "production"
        assert captured["send_default_pii"] is False
        assert captured["traces_sample_rate"] == 0.2
        assert captured["before_send"] is telemetry.scrub_event
    finally:
        telemetry.init_telemetry(settings)

    structlog.contextvars.bind_contextvars(trace_id=_VALID_TRACE_ID)
    try:
        cleaned = telemetry.scrub_event(
            {
                "request": {
                    "headers": {
                        "Authorization": "Bearer secret",
                        "Cookie": "sid=1",
                        "X-CSRF-Token": "c1",
                        "X-Service-Secret": "s1",
                        "X-Preview-Secret": "p1",
                        "User-Agent": "httpx",
                    },
                    "cookies": {"sid": "1"},
                    "data": {"password": "pw", "totp_secret": "otp", "token": "t"},
                },
                "extra": {"secret": "hidden", "tool": "search_items"},
            }
        )
    finally:
        structlog.contextvars.unbind_contextvars("trace_id")

    for key in (
        "Authorization",
        "Cookie",
        "X-CSRF-Token",
        "X-Service-Secret",
        "X-Preview-Secret",
    ):
        assert cleaned["request"]["headers"][key] == "[Filtered]"
    assert cleaned["request"]["headers"]["User-Agent"] == "httpx"
    assert cleaned["request"]["cookies"] == "[Filtered]"
    assert cleaned["request"]["data"] == {
        "password": "[Filtered]",
        "totp_secret": "[Filtered]",
        "token": "[Filtered]",
    }
    assert cleaned["extra"] == {"secret": "[Filtered]", "tool": "search_items"}
    assert cleaned["tags"]["trace_id"] == _VALID_TRACE_ID
