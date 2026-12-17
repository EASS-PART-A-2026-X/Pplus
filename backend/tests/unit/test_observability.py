"""Unit tests for Phase 5 observability: Prometheus metrics, opt-in Sentry & W3C traceparent."""

from __future__ import annotations

import re
from decimal import Decimal
from pathlib import Path
from types import SimpleNamespace
from typing import Any
from unittest.mock import AsyncMock, MagicMock

import httpx
import pytest
import sentry_sdk
import structlog
import yaml
from fastapi import FastAPI
from pydantic import ValidationError

from app.ai_client.client import AiServiceClient
from app.ai_client.schemas import ChatRequest, Decision, Done, ResumeRequest
from app.api import metrics as api_metrics
from app.api.v1 import admin as admin_routes
from app.main import create_app
from app.modules.ledger.schemas import BalanceCheckOut
from app.modules.ledger.service import LedgerService
from app.platform import telemetry
from app.platform.clock import utcnow
from app.platform.ids import uuid7
from app.platform.settings import Settings

ALERTS_PROD = Path(__file__).resolve().parents[3] / "ops" / "prometheus" / "alerts-prod.yml"
_DB_URL = "postgresql+asyncpg://x:x@127.0.0.1:1/x"
_VALID_TP = "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01"
_VALID_TRACE_ID = "4bf92f3577b34da6a3ce929d0e0e4736"


def _settings(**overrides: Any) -> Settings:
    return Settings(
        _env_file=None,
        database_url=_DB_URL,
        migration_database_url=_DB_URL,
        **overrides,
    )


def _client(app: FastAPI, *, raise_app_exceptions: bool = True) -> httpx.AsyncClient:
    return httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app, raise_app_exceptions=raise_app_exceptions),
        base_url="http://test",
    )


# --- 1. Core API Prometheus metrics aligned with ops/prometheus/alerts-prod.yml ----------------


async def test_metrics_endpoint_emits_every_api_metric_in_alerts_prod() -> None:
    app = create_app(_settings(metrics_token="scrape-secret"))

    @app.get("/api/v1/_obs_boom")
    async def obs_boom() -> None:
        raise RuntimeError("boom")

    @app.get("/api/v1/_obs_items/{item_id}")
    async def obs_item(item_id: str) -> dict[str, str]:
        return {"id": item_id}

    item_uuid = "0190f5a0-0000-7000-8000-000000000099"
    async with _client(app, raise_app_exceptions=False) as client:
        assert (await client.get("/api/v1/health")).status_code == 200
        assert (await client.get(f"/api/v1/_obs_items/{item_uuid}")).status_code == 200
        assert (await client.get("/api/v1/_obs_boom")).status_code == 500
        assert (await client.get(f"/api/v1/unknown/{item_uuid}")).status_code == 404

        resp = await client.get("/metrics", headers={"Authorization": "Bearer scrape-secret"})
    assert resp.status_code == 200
    body = resp.text

    # Every API-owned metric referenced in ops/prometheus/alerts-prod.yml must be present.
    alerts_doc = yaml.safe_load(ALERTS_PROD.read_text(encoding="utf-8"))
    exprs = "\n".join(rule["expr"] for group in alerts_doc["groups"] for rule in group["rules"])
    expected_api_metrics = {
        "http_requests_total",
        "http_request_duration_seconds_bucket",
        "pplus_db_pool_checked_out",
        "pplus_db_pool_size",
        "pplus_db_pool_overflow",
        "pplus_ledger_drift_count",
    }
    for name in expected_api_metrics:
        assert name in exprs, f"expected {name} in alerts-prod.yml"
        assert name in body, f"metric {name} missing from /metrics exposition"

    # Normalized route template appears; raw UUID path never appears in labels.
    assert 'route="/api/v1/_obs_items/{item_id}"' in body
    assert 'route="unmatched"' in body
    assert item_uuid not in body
    # 5xx status matches alerts-prod.yml `status=~"5.."`.
    assert re.search(
        r'http_requests_total\{[^}]*route="/api/v1/_obs_boom"[^}]*status="500"[^}]*status_class="5xx"[^}]*\}',
        body,
    )
    assert "http_request_duration_seconds_bucket{" in body


def test_db_pool_sampling_clamps_negative_overflow_and_handles_missing_pool() -> None:
    fake_pool = SimpleNamespace(
        checkedout=lambda: 2,
        size=lambda: 5,
        overflow=lambda: -3,  # SQLAlchemy QueuePool reports negative before pool_size is filled
        _max_overflow=10,
    )
    fake_engine = SimpleNamespace(sync_engine=SimpleNamespace(pool=fake_pool))

    api_metrics.sample_db_pool(fake_engine)
    assert api_metrics.DB_POOL_CHECKED_OUT._value.get() == 2
    assert api_metrics.DB_POOL_SIZE._value.get() == 5
    assert api_metrics.DB_POOL_OVERFLOW._value.get() == 0
    assert api_metrics.DB_POOL_MAX_OVERFLOW._value.get() == 10

    # Active overflow above pool_size is reported faithfully.
    burst_pool = SimpleNamespace(
        checkedout=lambda: 7, size=lambda: 5, overflow=lambda: 2, _max_overflow=10
    )
    api_metrics.sample_db_pool(SimpleNamespace(sync_engine=SimpleNamespace(pool=burst_pool)))
    assert api_metrics.DB_POOL_CHECKED_OUT._value.get() == 7
    assert api_metrics.DB_POOL_OVERFLOW._value.get() == 2

    # Missing or broken pool never raises.
    api_metrics.sample_db_pool(None)
    assert api_metrics.DB_POOL_CHECKED_OUT._value.get() == 0
    assert api_metrics.DB_POOL_SIZE._value.get() == 0

    broken_pool = SimpleNamespace(checkedout=MagicMock(side_effect=RuntimeError("nope")))
    api_metrics.sample_db_pool(SimpleNamespace(sync_engine=SimpleNamespace(pool=broken_pool)))
    assert api_metrics.DB_POOL_CHECKED_OUT._value.get() == 0


def test_record_http_request_normalizes_nonstandard_method() -> None:
    before = api_metrics.HTTP_REQUESTS.labels(
        method="OTHER", route="unmatched", status="405", status_class="4xx"
    )._value.get()
    api_metrics.record_http_request(
        method="PROPFIND", route="unmatched", status=405, duration_ns=5_000_000
    )
    after = api_metrics.HTTP_REQUESTS.labels(
        method="OTHER", route="unmatched", status="405", status_class="4xx"
    )._value.get()
    assert after == before + 1


async def test_ledger_rebuild_updates_drift_gauge(monkeypatch: pytest.MonkeyPatch) -> None:
    check_out = BalanceCheckOut(
        id=uuid7(),
        run_at=utcnow(),
        drift=[],
        drift_count=3,
        triggered_by="manual",
    )
    monkeypatch.setattr(LedgerService, "rebuild", AsyncMock(return_value=check_out))
    idem: Any = SimpleNamespace(respond=AsyncMock(return_value=MagicMock()))
    try:
        await admin_routes.rebuild_ledger(uow=MagicMock(), actor=MagicMock(), idem=idem)
        assert api_metrics.LEDGER_DRIFT_COUNT._value.get() == 3
    finally:
        api_metrics.record_ledger_drift(0)


# --- 2. Opt-in Sentry error tracking & scrubber ------------------------------------------------


def test_sentry_is_noop_when_dsn_unset(monkeypatch: pytest.MonkeyPatch) -> None:
    init_spy = MagicMock()
    monkeypatch.setattr(sentry_sdk, "init", init_spy)
    assert telemetry.init_telemetry(_settings(sentry_dsn="")) is False
    assert telemetry.is_sentry_enabled() is False
    init_spy.assert_not_called()

    capture_spy = MagicMock()
    monkeypatch.setattr(sentry_sdk, "capture_exception", capture_spy)
    telemetry.capture_exception(RuntimeError("ignored"), request_id="r1", tenant_id="t1")
    capture_spy.assert_not_called()


def test_sentry_initializes_with_safe_defaults_when_dsn_set(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    captured_kwargs: dict[str, Any] = {}
    tags_set: list[tuple[str, str]] = []

    def fake_init(**kwargs: Any) -> None:
        captured_kwargs.update(kwargs)

    monkeypatch.setattr(sentry_sdk, "init", fake_init)
    monkeypatch.setattr(sentry_sdk, "set_tag", lambda k, v: tags_set.append((k, v)))
    try:
        ok = telemetry.init_telemetry(
            _settings(
                app_env="test",
                git_sha="abc1234",
                sentry_dsn="https://pub@example.ingest.sentry.io/1",
                sentry_traces_sample_rate=Decimal("0.25"),
                otel_service_name="pplus-api",
            )
        )
        assert ok is True
        assert telemetry.is_sentry_enabled() is True
        assert captured_kwargs["dsn"] == "https://pub@example.ingest.sentry.io/1"
        assert captured_kwargs["release"] == "abc1234"
        assert captured_kwargs["environment"] == "test"
        assert captured_kwargs["send_default_pii"] is False
        assert captured_kwargs["traces_sample_rate"] == pytest.approx(0.25)
        assert captured_kwargs["before_send"] is telemetry.scrub_event
        assert ("service", "pplus-api") in tags_set
    finally:
        telemetry.init_telemetry(_settings(sentry_dsn=""))


def test_sentry_sample_rate_validation() -> None:
    with pytest.raises(ValidationError, match="SENTRY_TRACES_SAMPLE_RATE"):
        _settings(sentry_traces_sample_rate=Decimal("-0.1"))
    with pytest.raises(ValidationError, match="SENTRY_TRACES_SAMPLE_RATE"):
        _settings(sentry_traces_sample_rate=Decimal("1.5"))


def test_sentry_before_send_scrubs_secrets_and_attaches_context_tags() -> None:
    structlog.contextvars.bind_contextvars(
        request_id="req-123",
        tenant_id="tenant-456",
        trace_id=_VALID_TRACE_ID,
    )
    try:
        event: dict[str, Any] = {
            "request": {
                "headers": {
                    "Authorization": "Bearer secret-jwt",
                    "Cookie": "pplus_session=secret-cookie",
                    "X-CSRF-Token": "csrf-val",
                    "X-Service-Secret": "svc-secret",
                    "X-Preview-Secret": "prev-secret",
                    "Content-Type": "application/json",
                },
                "cookies": {"pplus_session": "secret-cookie"},
                "data": {
                    "password": "hunter2",
                    "totp_secret": "JBSWY3DPEHPK3PXP",
                    "token": "tok-123",
                    "email": "user@example.com",
                },
            },
            "extra": {
                "nested": {"password": "pw", "session_token": "st", "safe": "keep"},
                "list_items": [{"token": "t1", "ok": True}],
            },
            "breadcrumbs": {"values": [{"data": {"X-Service-Secret": "s", "route": "/health"}}]},
        }
        cleaned = telemetry.scrub_event(event)
    finally:
        structlog.contextvars.unbind_contextvars("request_id", "tenant_id", "trace_id")

    headers = cleaned["request"]["headers"]
    for key in (
        "Authorization",
        "Cookie",
        "X-CSRF-Token",
        "X-Service-Secret",
        "X-Preview-Secret",
    ):
        assert headers[key] == "[Filtered]"
    assert headers["Content-Type"] == "application/json"
    assert cleaned["request"]["cookies"] == "[Filtered]"
    assert cleaned["request"]["data"]["password"] == "[Filtered]"
    assert cleaned["request"]["data"]["totp_secret"] == "[Filtered]"
    assert cleaned["request"]["data"]["token"] == "[Filtered]"
    assert cleaned["request"]["data"]["email"] == "user@example.com"
    assert cleaned["extra"]["nested"] == {
        "password": "[Filtered]",
        "session_token": "[Filtered]",
        "safe": "keep",
    }
    assert cleaned["extra"]["list_items"] == [{"token": "[Filtered]", "ok": True}]
    assert cleaned["breadcrumbs"]["values"][0]["data"] == {
        "X-Service-Secret": "[Filtered]",
        "route": "/health",
    }
    assert cleaned["tags"] == {
        "request_id": "req-123",
        "tenant_id": "tenant-456",
        "trace_id": _VALID_TRACE_ID,
    }


def test_sentry_before_send_scrubs_tuple_list_headers() -> None:
    event: dict[str, Any] = {
        "request": {
            "headers": [
                ["Authorization", "Bearer top-secret"],
                ["X-Request-Id", "abc"],
            ]
        }
    }
    cleaned = telemetry.scrub_event(event)
    assert cleaned["request"]["headers"] == [
        ["Authorization", "[Filtered]"],
        ["X-Request-Id", "abc"],
    ]


async def test_unhandled_error_captures_to_sentry_when_enabled(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    captured: list[tuple[BaseException, dict[str, str]]] = []

    class _FakeScope:
        def __init__(self) -> None:
            self.tags: dict[str, str] = {}

        def __enter__(self) -> _FakeScope:
            return self

        def __exit__(self, *_: object) -> None:
            return None

        def set_tag(self, k: str, v: str) -> None:
            self.tags[k] = v

    scope_box: list[_FakeScope] = []

    def fake_new_scope() -> _FakeScope:
        s = _FakeScope()
        scope_box.append(s)
        return s

    monkeypatch.setattr(sentry_sdk, "init", lambda **_: None)
    monkeypatch.setattr(sentry_sdk, "new_scope", fake_new_scope)
    monkeypatch.setattr(
        sentry_sdk,
        "capture_exception",
        lambda exc: captured.append((exc, dict(scope_box[-1].tags))),
    )

    try:
        app = create_app(_settings(sentry_dsn="https://pub@example.ingest.sentry.io/1"))

        @app.get("/api/v1/_sentry_boom")
        async def sentry_boom() -> None:
            raise ValueError("unexpected")

        async with _client(app, raise_app_exceptions=False) as client:
            r = await client.get(
                "/api/v1/_sentry_boom",
                headers={"traceparent": _VALID_TP},
            )
        assert r.status_code == 500
        assert len(captured) == 1
        exc, tags = captured[0]
        assert isinstance(exc, ValueError)
        assert tags["request_id"] == r.headers["X-Request-Id"]
        assert tags["trace_id"] == _VALID_TRACE_ID
    finally:
        telemetry.init_telemetry(_settings(sentry_dsn=""))


# --- 3. W3C traceparent parsing, middleware binding, and outbound forwarding -------------------


def test_parse_and_generate_traceparent() -> None:
    parsed = telemetry.parse_traceparent(_VALID_TP)
    assert parsed is not None
    assert parsed.trace_id == _VALID_TRACE_ID
    assert parsed.span_id == "00f067aa0ba902b7"
    assert parsed.flags == "01"

    assert telemetry.parse_traceparent(None) is None
    assert telemetry.parse_traceparent("invalid") is None
    assert telemetry.parse_traceparent("00-" + "0" * 32 + "-00f067aa0ba902b7-01") is None
    assert telemetry.parse_traceparent("00-" + _VALID_TRACE_ID + "-" + "0" * 16 + "-01") is None
    assert telemetry.parse_traceparent("ff-" + _VALID_TRACE_ID + "-00f067aa0ba902b7-01") is None

    generated = telemetry.generate_traceparent()
    assert telemetry.parse_traceparent(generated.traceparent) == generated


async def test_middleware_accepts_echoes_and_binds_traceparent(
    client_nodb: httpx.AsyncClient,
) -> None:
    with structlog.testing.capture_logs() as logs:
        r = await client_nodb.get("/api/v1/health", headers={"traceparent": _VALID_TP})
    assert r.status_code == 200
    assert r.headers["traceparent"] == _VALID_TP
    [ev] = [e for e in logs if e["event"] == "request.completed"]
    assert ev["trace_id"] == _VALID_TRACE_ID
    assert telemetry.get_traceparent() is None  # cleaned up after request


async def test_middleware_generates_traceparent_when_missing_or_invalid(
    client_nodb: httpx.AsyncClient,
) -> None:
    r = await client_nodb.get("/api/v1/health", headers={"traceparent": "not-valid"})
    assert r.status_code == 200
    parsed = telemetry.parse_traceparent(r.headers.get("traceparent"))
    assert parsed is not None


async def test_ai_client_forwards_traceparent_on_chat_and_resume() -> None:
    seen: list[httpx.Request] = []
    done_frame = (
        'event: done\r\ndata: {"type":"done","new_messages":[],"text":"ok",'
        '"invalidates":[],"results":[],"meta":{"agent":"assistant",'
        '"prompt_version":"assistant.v2","model":"m","input_tokens":1,'
        '"output_tokens":1,"latency_ms":1}}\r\n\r\n'
    )

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(
            200,
            headers={"content-type": "text/event-stream"},
            content=done_frame.encode("utf-8"),
        )

    client = AiServiceClient("http://ai", "sec", 30, transport=httpx.MockTransport(handler))
    tok = telemetry.set_traceparent(_VALID_TP)
    try:
        chat_events = [
            e async for e in client.chat(ChatRequest(history=[], message="hi", token="t"))
        ]
        resume_events = [
            e
            async for e in client.resume(
                ResumeRequest(
                    history=[],
                    decisions=[
                        Decision(
                            tool_call_id="c1",
                            approved=True,
                            conversation_id="0192f0e0-0000-7000-8000-000000000001",
                            bound_versions={},
                        )
                    ],
                    token="t",
                )
            )
        ]
    finally:
        telemetry.reset_traceparent(tok)
    await client.aclose()

    assert isinstance(chat_events[0], Done)
    assert isinstance(resume_events[0], Done)
    assert [req.headers.get("traceparent") for req in seen] == [_VALID_TP, _VALID_TP]
