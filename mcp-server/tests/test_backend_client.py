from __future__ import annotations

import json
from collections.abc import Callable, Iterator
from uuid import UUID, uuid5

import httpx
import pytest
from starlette.testclient import TestClient

from app import backend as backend_module
from app.backend import (
    ASSISTANT_NS,
    BackendClient,
    BackendError,
    ExecContext,
    client_from_request,
    idem_key,
)
from app.main import app
from tests.conftest import ConformanceError, Responses, _check_headers, _check_query

CONV = UUID("018f0000-0000-7000-8000-000000000001")
CTX = ExecContext(conversation_id=CONV, tool_call_id="call_1", bound_versions={"doc": 3})
Factory = Callable[[Responses], httpx.AsyncClient]

CATEGORY = {"slug": "bags", "name_he": "שקיות"}


# --- harness -----------------------------------------------------------------------------


async def test_harness_rejects_undeclared_path(make_http: Factory) -> None:
    # The snapshot declares GET /api/v1/stock/balances; a near-miss path or method is rejected.
    http = make_http({("GET", "/api/v1/stock/balance"): {}, ("POST", "/api/v1/stock/balances"): {}})
    with pytest.raises(ConformanceError, match="not an operation"):
        await http.get("/api/v1/stock/balance")
    with pytest.raises(ConformanceError, match="not an operation"):
        await http.post("/api/v1/stock/balances", json={})


async def test_harness_rejects_undeclared_query_param(make_http: Factory) -> None:
    http = make_http({("GET", "/api/v1/items"): {}})
    with pytest.raises(ConformanceError, match="query parameter 'bogus'"):
        await http.get("/api/v1/items", params={"bogus": "1"})


async def test_harness_rejects_unknown_body_field(make_http: Factory) -> None:
    http = make_http({("POST", "/api/v1/categories"): {}})
    with pytest.raises(ConformanceError, match="request schema"):
        await http.post("/api/v1/categories", json={**CATEGORY, "nope": 1})


async def test_harness_rejects_missing_required_body_field(make_http: Factory) -> None:
    http = make_http({("POST", "/api/v1/categories"): {}})
    with pytest.raises(ConformanceError, match="request schema"):
        await http.post("/api/v1/categories", json={"slug": "bags"})


async def test_harness_accepts_valid_calls_and_path_params(make_http: Factory) -> None:
    http = make_http(
        {
            ("GET", "/api/v1/items"): {"items": []},
            ("POST", "/api/v1/categories"): httpx.Response(201, json={"ok": True}),
        }
    )
    assert (await http.get("/api/v1/items", params={"q": "x", "limit": 5})).status_code == 200
    assert (await http.post("/api/v1/categories", json=CATEGORY)).status_code == 201


async def test_harness_rejects_body_on_bodyless_operation(make_http: Factory) -> None:
    http = make_http({("GET", "/api/v1/items"): {}})
    with pytest.raises(ConformanceError, match="declares none"):
        await http.request("GET", "/api/v1/items", content=b"{}")


async def test_harness_rejects_missing_required_body(make_http: Factory) -> None:
    http = make_http({("POST", "/api/v1/categories"): {}})
    with pytest.raises(ConformanceError, match="required but missing"):
        await http.post("/api/v1/categories")


async def test_harness_unmocked_route_fails(make_http: Factory) -> None:
    http = make_http({})
    with pytest.raises(AssertionError, match="no mock response"):
        await http.get("/api/v1/items")


async def test_harness_supports_callable_responders(make_http: Factory) -> None:
    http = make_http({("GET", "/api/v1/items"): lambda r: httpx.Response(202, json=[])})
    assert (await http.get("/api/v1/items")).status_code == 202


# --- idempotency keys -------------------------------------------------------------------


def test_idem_key_is_deterministic_uuid5() -> None:
    assert idem_key(CTX, 0) == idem_key(CTX, 0)
    assert idem_key(CTX, 0) == uuid5(ASSISTANT_NS, f"{CONV}:call_1:0")
    assert UUID("6f1c2a9e-3b4d-4e5f-8a7b-9c0d1e2f3a4b") == ASSISTANT_NS


def test_idem_key_differs_per_step_and_call() -> None:
    other = ExecContext(conversation_id=CONV, tool_call_id="call_2", bound_versions={})
    assert idem_key(CTX, 0) != idem_key(CTX, 1)
    assert idem_key(CTX, 0) != idem_key(other, 0)


# --- BackendClient ----------------------------------------------------------------------


async def test_get_forwards_bearer_and_returns_json(
    make_http: Factory, recorded: list[httpx.Request]
) -> None:
    http = make_http({("GET", "/api/v1/items"): {"items": [1]}})
    client = BackendClient(http, "tok-123", None)
    assert await client.get("/api/v1/items", {"q": "a"}) == {"items": [1]}
    assert recorded[0].headers["authorization"] == "Bearer tok-123"
    assert recorded[0].url.params["q"] == "a"
    assert "idempotency-key" not in recorded[0].headers


async def test_post_sends_idempotency_key_and_body(
    make_http: Factory, recorded: list[httpx.Request]
) -> None:
    http = make_http({("POST", "/api/v1/categories"): httpx.Response(201, json={"id": "x"})})
    client = BackendClient(http, "tok", CTX)
    assert await client.post("/api/v1/categories", CATEGORY, step=2) == {"id": "x"}
    assert recorded[0].headers["idempotency-key"] == str(idem_key(CTX, 2))
    assert json.loads(recorded[0].content) == CATEGORY
    assert recorded[0].headers["authorization"] == "Bearer tok"


async def test_patch_sends_idempotency_key(
    make_http: Factory, recorded: list[httpx.Request]
) -> None:
    http = make_http({("PATCH", "/api/v1/categories/abc"): {"id": "abc"}})
    client = BackendClient(http, "tok", CTX)
    await client.patch("/api/v1/categories/abc", {"sort": 3}, step=0)
    assert recorded[0].headers["idempotency-key"] == str(idem_key(CTX, 0))


DOCK = f"/api/v1/documents/{CONV}/trucks/{CONV}/dock"


async def test_put_sends_idempotency_key_and_body(
    make_http: Factory, recorded: list[httpx.Request]
) -> None:
    http = make_http({("PUT", DOCK): {"dock_id": "D1"}})
    client = BackendClient(http, "tok", CTX)
    body = {"location_id": str(CONV), "dock_id": "D1"}
    assert await client.put(DOCK, body, step=0) == {"dock_id": "D1"}
    assert recorded[0].method == "PUT"
    assert recorded[0].headers["idempotency-key"] == str(idem_key(CTX, 0))
    assert json.loads(recorded[0].content) == body


async def test_delete_sends_idempotency_key_and_no_body(
    make_http: Factory, recorded: list[httpx.Request]
) -> None:
    http = make_http({("DELETE", DOCK): httpx.Response(204)})
    client = BackendClient(http, "tok", CTX)
    assert await client.delete(DOCK, step=1) is None
    assert recorded[0].method == "DELETE"
    assert recorded[0].headers["idempotency-key"] == str(idem_key(CTX, 1))
    assert not recorded[0].content


async def test_put_and_delete_without_context_raise(make_http: Factory) -> None:
    http = make_http({})
    client = BackendClient(http, "t", None)
    with pytest.raises(RuntimeError, match="execution context"):
        await client.put(DOCK, {}, step=0)
    with pytest.raises(RuntimeError, match="execution context"):
        await client.delete(DOCK, step=0)


async def test_empty_response_body_returns_none(make_http: Factory) -> None:
    http = make_http({("POST", "/api/v1/categories"): httpx.Response(204)})
    assert await BackendClient(http, "t", CTX).post("/api/v1/categories", CATEGORY, step=0) is None


async def test_write_without_context_raises(make_http: Factory) -> None:
    http = make_http({("POST", "/api/v1/categories"): {}, ("PATCH", "/api/v1/categories/a"): {}})
    client = BackendClient(http, "tok", None)
    with pytest.raises(RuntimeError, match="execution context"):
        await client.post("/api/v1/categories", CATEGORY, step=0)
    with pytest.raises(RuntimeError, match="execution context"):
        await client.patch("/api/v1/categories/a", {"sort": 1}, step=0)


async def test_problem_json_becomes_backend_error(make_http: Factory) -> None:
    problem = httpx.Response(
        409,
        json={
            "type": "about:blank",
            "status": 409,
            "code": "documents.version_conflict",
            "message_he": "התנגשות גרסה",
            "message_en": "Version conflict",
        },
        headers={"content-type": "application/problem+json"},
    )
    http = make_http({("POST", "/api/v1/categories"): problem})
    with pytest.raises(BackendError) as info:
        await BackendClient(http, "t", CTX).post("/api/v1/categories", CATEGORY, step=0)
    err = info.value
    assert (err.status, err.code) == (409, "documents.version_conflict")
    assert err.message_he == "התנגשות גרסה"
    assert err.message_en == "Version conflict"


async def test_non_problem_error_still_raises_backend_error(make_http: Factory) -> None:
    http = make_http({("GET", "/api/v1/items"): httpx.Response(502, text="bad gateway")})
    with pytest.raises(BackendError) as info:
        await BackendClient(http, "t", None).get("/api/v1/items")
    assert info.value.status == 502
    assert info.value.code == "http.502"


# --- client_from_request ----------------------------------------------------------------


def _patch_headers(monkeypatch: pytest.MonkeyPatch, headers: dict[str, str]) -> None:
    seen: dict[str, bool] = {}

    def fake(include_all: bool = False) -> dict[str, str]:
        seen["include_all"] = include_all
        return headers

    monkeypatch.setattr(backend_module, "get_http_headers", fake)
    monkeypatch.setattr(backend_module, "_seen", seen, raising=False)


def test_client_from_request_reads_headers(monkeypatch: pytest.MonkeyPatch) -> None:
    _patch_headers(
        monkeypatch,
        {
            "authorization": "Bearer abc",
            "x-assistant-conversation-id": str(CONV),
            "x-assistant-tool-call-id": "call_9",
            "x-assistant-bound-versions": json.dumps({"d1": 4}),
        },
    )
    client = client_from_request()
    assert client.token == "abc"
    assert client.ctx == ExecContext(CONV, "call_9", {"d1": 4})
    # `authorization` is stripped by fastmcp unless include_all=True.
    assert backend_module._seen["include_all"] is True  # type: ignore[attr-defined]


def test_client_from_request_read_only_has_no_context(monkeypatch: pytest.MonkeyPatch) -> None:
    _patch_headers(monkeypatch, {"authorization": "Bearer abc"})
    client = client_from_request()
    assert client.ctx is None


def test_client_from_request_requires_bearer(monkeypatch: pytest.MonkeyPatch) -> None:
    _patch_headers(monkeypatch, {})
    with pytest.raises(PermissionError):
        client_from_request()


def test_client_from_request_bad_bound_versions(monkeypatch: pytest.MonkeyPatch) -> None:
    _patch_headers(
        monkeypatch,
        {
            "authorization": "Bearer abc",
            "x-assistant-conversation-id": str(CONV),
            "x-assistant-tool-call-id": "c",
            "x-assistant-bound-versions": "not json",
        },
    )
    with pytest.raises(ValueError, match="X-Assistant-Bound-Versions"):
        client_from_request()


# --- app --------------------------------------------------------------------------------


@pytest.fixture(scope="module")
def asgi() -> Iterator[TestClient]:
    with TestClient(app) as client:  # the MCP session manager runs once per app instance
        yield client


def test_health_route(asgi: TestClient) -> None:
    response = asgi.get("/health")
    assert response.status_code == 200
    assert response.json() == {"status": "ok"}


def test_mcp_endpoint_is_mounted_stateless(asgi: TestClient) -> None:
    response = asgi.post(
        "/mcp",
        json={
            "jsonrpc": "2.0",
            "id": 1,
            "method": "initialize",
            "params": {
                "protocolVersion": "2025-03-26",
                "capabilities": {},
                "clientInfo": {"name": "t", "version": "0"},
            },
        },
        headers={"accept": "application/json, text/event-stream"},
    )
    assert response.status_code == 200
    assert "mcp-session-id" not in response.headers


# --- harness strengthening (R8) ----------------------------------------------------------


def test_harness_rejects_missing_required_query_param() -> None:
    operation = {
        "parameters": [{"name": "q", "in": "query", "required": True, "schema": {"type": "string"}}]
    }
    with pytest.raises(ConformanceError, match="required query parameter 'q'"):
        _check_query({"components": {}}, operation, httpx.Request("GET", "http://api/x"))
    _check_query({"components": {}}, operation, httpx.Request("GET", "http://api/x?q=1"))


def test_harness_rejects_missing_required_idempotency_header() -> None:
    operation = {"parameters": [{"name": "Idempotency-Key", "in": "header", "required": True}]}
    with pytest.raises(ConformanceError, match="Idempotency-Key"):
        _check_headers(operation, httpx.Request("POST", "http://api/x"))
    _check_headers(
        operation, httpx.Request("POST", "http://api/x", headers={"idempotency-key": "k"})
    )
    # An optional header is not enforced.
    _check_headers(
        {"parameters": [{"name": "Idempotency-Key", "in": "header", "required": False}]},
        httpx.Request("POST", "http://api/x"),
    )


async def test_harness_enforces_string_formats(make_http: Factory) -> None:
    http = make_http({("GET", "/api/v1/items"): {}, ("GET", "/api/v1/moves"): {}})
    with pytest.raises(ConformanceError, match="uuid"):
        await http.get("/api/v1/items", params={"category_id": "not-a-uuid"})
    with pytest.raises(ConformanceError, match="date-time"):
        await http.get("/api/v1/moves", params={"occurred_from": "2026-12-01"})
    await http.get("/api/v1/moves", params={"occurred_from": "2026-11-30T22:00:00Z"})
