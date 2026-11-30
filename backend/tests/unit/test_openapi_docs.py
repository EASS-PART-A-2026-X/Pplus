"""Task 5.5: /api/v1/docs documents every operation (tag, summary), every request body
(examples that validate) and the `Idempotency-Key` header of every keyed route.

Every route, including `documents`, is covered; error responses are `application/problem+json`
and reference `ProblemOut`.
"""

from __future__ import annotations

from collections.abc import Callable, Iterator, Sequence
from typing import Any

import pytest
from fastapi.dependencies.models import Dependant
from fastapi.routing import APIRoute
from pydantic import BaseModel
from starlette.routing import BaseRoute

from app.api.deps import IDEMPOTENCY_KEY_HEADER, get_idempotency
from app.main import app

_METHODS = {"get", "put", "post", "delete", "patch"}


@pytest.fixture(scope="module")
def spec() -> dict[str, Any]:
    return app.openapi()


def _operations(spec: dict[str, Any]) -> Iterator[tuple[str, str, dict[str, Any]]]:
    for path, item in spec["paths"].items():
        for method, op in item.items():
            if method not in _METHODS:
                continue
            yield path, method, op


def _api_routes(routes: Sequence[BaseRoute]) -> Iterator[APIRoute]:
    for route in routes:
        if isinstance(route, APIRoute):
            yield route
        nested = getattr(route, "original_router", None)
        if nested is not None:
            yield from _api_routes(nested.routes)


def _depends_on(dependant: Dependant, target: Callable[..., Any]) -> bool:
    return any(d.call is target or _depends_on(d, target) for d in dependant.dependencies)


def test_every_operation_has_a_tag_and_summary(spec: dict[str, Any]) -> None:
    for path, method, op in _operations(spec):
        assert op.get("tags"), (method, path)
        assert op.get("summary"), (method, path)


def test_every_tag_is_described(spec: dict[str, Any]) -> None:
    described = {t["name"] for t in spec["tags"]}
    used = {tag for _, _, op in _operations(spec) for tag in op.get("tags", [])}
    assert used <= described


def test_every_request_body_has_valid_examples() -> None:
    checked = 0
    for route in _api_routes(app.routes):
        if route.body_field is None:
            continue
        model = route.body_field.field_info.annotation
        assert isinstance(model, type) and issubclass(model, BaseModel), route.name
        examples = model.model_json_schema().get("examples")
        assert examples, route.name
        for example in examples:
            model.model_validate(example)
        checked += 1
    assert checked >= 12


def test_request_body_examples_are_in_the_openapi_document(spec: dict[str, Any]) -> None:
    for path, method, op in _operations(spec):
        if "requestBody" not in op:
            continue
        content = op["requestBody"]["content"]
        if "application/json" not in content:  # raw image upload (POST /receipts/scan)
            assert set(content) == {"image/jpeg", "image/png", "image/webp"}, (method, path)
            continue
        ref = content["application/json"]["schema"]["$ref"]
        assert spec["components"]["schemas"][ref.split("/")[-1]].get("examples"), (method, path)


def test_every_keyed_route_documents_the_idempotency_key(spec: dict[str, Any]) -> None:
    keyed = [r for r in _api_routes(app.routes) if _depends_on(r.dependant, get_idempotency)]
    assert len(keyed) > 1
    for route in keyed:
        methods = route.methods or set()
        # Nested routers keep unprefixed paths: match on path suffix, method and handler name.
        ops = [
            op
            for path, method, op in _operations(spec)
            if path.endswith(route.path)
            and method.upper() in methods
            and op["operationId"].startswith(f"{route.name}_")
        ]
        assert len(ops) == len(methods), route.name
        for op in ops:
            names = [p["name"] for p in op.get("parameters", []) if p["in"] == "header"]
            assert IDEMPOTENCY_KEY_HEADER in names, route.name


def test_every_operation_documents_problem_responses_as_problem_json(
    spec: dict[str, Any],
) -> None:
    assert "ProblemOut" in spec["components"]["schemas"]
    for path, method, op in _operations(spec):
        errors = {c: r for c, r in op["responses"].items() if c.startswith(("4", "5"))}
        for code, response in errors.items():
            content = response["content"]
            assert set(content) == {"application/problem+json"}, (method, path, code)
            ref = content["application/problem+json"]["schema"]["$ref"]
            assert ref.endswith("/ProblemOut"), (method, path, code)
