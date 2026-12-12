"""API conformance harness: every mocked backend call is checked against the OpenAPI snapshot."""

from __future__ import annotations

import json
import re
from collections.abc import Callable
from pathlib import Path
from typing import Any

import httpx
import jsonschema
import pytest

SNAPSHOT_PATH = Path(__file__).resolve().parents[2] / "backend" / "openapi.snapshot.json"
HTTP_METHODS = {"get", "post", "put", "patch", "delete"}

Responder = httpx.Response | dict[str, Any] | list[Any] | Callable[[httpx.Request], httpx.Response]
Responses = dict[tuple[str, str], Responder]


class ConformanceError(AssertionError):
    """The request does not match the backend's published OpenAPI contract."""


def _load_snapshot() -> dict[str, Any]:
    data: dict[str, Any] = json.loads(SNAPSHOT_PATH.read_text(encoding="utf-8"))
    return data


def _path_regex(template: str) -> re.Pattern[str]:
    parts = re.split(r"\{[^}/]+\}", template)
    return re.compile("^" + "[^/]+".join(re.escape(p) for p in parts) + "$")


def _match_operation(
    snapshot: dict[str, Any], method: str, path: str
) -> tuple[str, dict[str, Any]]:
    for template, item in snapshot["paths"].items():
        operation = item.get(method.lower())
        if operation is not None and _path_regex(template).match(path):
            return template, operation
    msg = f"{method} {path} is not an operation declared in openapi.snapshot.json"
    raise ConformanceError(msg)


def _check_query(operation: dict[str, Any], request: httpx.Request) -> None:
    declared = {p["name"] for p in operation.get("parameters", []) if p["in"] == "query"}
    for name in request.url.params:
        if name not in declared:
            msg = f"query parameter {name!r} is not declared (declared: {sorted(declared)})"
            raise ConformanceError(msg)


def _check_body(
    snapshot: dict[str, Any], operation: dict[str, Any], request: httpx.Request
) -> None:
    body_spec = operation.get("requestBody")
    if body_spec is None:
        if request.content:
            msg = "request has a body but the operation declares none"
            raise ConformanceError(msg)
        return
    if not request.content:
        if body_spec.get("required"):
            msg = "request body is required but missing"
            raise ConformanceError(msg)
        return
    schema = dict(body_spec["content"]["application/json"]["schema"])
    schema["components"] = snapshot["components"]  # "#/components/..." refs resolve against it
    try:
        jsonschema.validate(json.loads(request.content), schema)
    except jsonschema.ValidationError as exc:
        msg = f"body does not match the request schema: {exc.message}"
        raise ConformanceError(msg) from exc


def backend_mock(responses: Responses) -> httpx.MockTransport:
    """MockTransport answering from ``responses`` keyed by ``(METHOD, path)``.

    A value is an ``httpx.Response``, a JSON-able dict/list (answered 200), or a callable.
    The request is first validated against ``../backend/openapi.snapshot.json``.
    """
    snapshot = _load_snapshot()

    def handler(request: httpx.Request) -> httpx.Response:
        path = request.url.path
        _, operation = _match_operation(snapshot, request.method, path)
        _check_query(operation, request)
        _check_body(snapshot, operation, request)
        responder = responses.get((request.method, path))
        if responder is None:
            msg = f"no mock response for {request.method} {path}"
            raise AssertionError(msg)
        if callable(responder):
            return responder(request)
        if isinstance(responder, httpx.Response):
            return responder
        return httpx.Response(200, json=responder)

    return httpx.MockTransport(handler)


@pytest.fixture
def recorded() -> list[httpx.Request]:
    return []


@pytest.fixture
def make_http(recorded: list[httpx.Request]) -> Callable[[Responses], httpx.AsyncClient]:
    def factory(responses: Responses) -> httpx.AsyncClient:
        inner = backend_mock(responses)

        def handler(request: httpx.Request) -> httpx.Response:
            recorded.append(request)
            response = inner.handler(request)
            assert isinstance(response, httpx.Response)
            return response

        return httpx.AsyncClient(transport=httpx.MockTransport(handler), base_url="http://api")

    return factory


@pytest.fixture(autouse=True)
def _env(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("PREVIEW_SECRET", "test-secret")
