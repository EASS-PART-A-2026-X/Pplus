"""API conformance harness: every mocked backend call is checked against the OpenAPI snapshot."""

from __future__ import annotations

import json
import re
from collections.abc import Callable
from datetime import datetime
from pathlib import Path
from typing import Any

import httpx
import jsonschema
import pytest

SNAPSHOT_PATH = Path(__file__).resolve().parents[2] / "backend" / "openapi.snapshot.json"
HTTP_METHODS = {"get", "post", "put", "patch", "delete"}
FORMAT_CHECKER = jsonschema.FormatChecker()


@FORMAT_CHECKER.checks("date-time", raises=ValueError)
def _is_date_time(value: object) -> bool:
    """RFC 3339 date-time: needs a time and an offset (avoids the rfc3339-validator dep)."""
    if not isinstance(value, str) or "T" not in value.upper():
        raise ValueError(value)
    parsed = datetime.fromisoformat(value.replace("z", "Z"))
    if parsed.tzinfo is None:
        raise ValueError(value)
    return True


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


def _query_schema_value(raw: str, schema: dict[str, Any]) -> Any:
    """Coerce a query string value to the JSON type the parameter schema declares."""
    branches = [b for b in schema.get("anyOf", [schema]) if b.get("type") != "null"]
    branch = branches[0] if branches else schema
    kind = branch.get("type")
    try:
        if kind == "integer":
            return int(raw)
        if kind == "boolean":
            return {"true": True, "false": False}[raw]
    except (ValueError, KeyError):
        return raw
    return raw


def _check_query(
    snapshot: dict[str, Any], operation: dict[str, Any], request: httpx.Request
) -> None:
    declared = {p["name"]: p for p in operation.get("parameters", []) if p["in"] == "query"}
    for name in request.url.params:
        if name not in declared:
            msg = f"query parameter {name!r} is not declared (declared: {sorted(declared)})"
            raise ConformanceError(msg)
    for name, spec in declared.items():
        if spec.get("required") and name not in request.url.params:
            msg = f"required query parameter {name!r} is missing"
            raise ConformanceError(msg)
    for name, raw in request.url.params.items():
        schema = dict(declared[name]["schema"])
        schema["components"] = snapshot["components"]  # a `$ref` query schema resolves against it
        value = _query_schema_value(raw, schema)
        try:
            jsonschema.validate(value, schema, format_checker=FORMAT_CHECKER)
        except jsonschema.ValidationError as exc:
            msg = f"query parameter {name!r}={raw!r} violates its schema: {exc.message}"
            raise ConformanceError(msg) from exc


def _check_headers(operation: dict[str, Any], request: httpx.Request) -> None:
    for spec in operation.get("parameters", []):
        if spec["in"] == "header" and spec.get("required") and spec["name"] not in request.headers:
            msg = f"required header {spec['name']!r} is missing"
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
        jsonschema.validate(json.loads(request.content), schema, format_checker=FORMAT_CHECKER)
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
        _check_query(snapshot, operation, request)
        _check_headers(operation, request)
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
