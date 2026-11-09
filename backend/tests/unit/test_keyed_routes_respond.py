"""Every route keyed by `Idempotency-Key` must finish with `idem.respond(...)`.

A keyed route that returns without `respond()` keeps its claim in flight (its effect
committed, so the key must not be released), which turns every retry into a 409.
"""

from __future__ import annotations

import inspect
import re
from collections.abc import Callable, Iterator, Sequence
from typing import Any

from fastapi.dependencies.models import Dependant
from fastapi.routing import APIRoute
from starlette.routing import BaseRoute

from app.api.deps import get_idempotency
from app.main import app


def _depends_on(dependant: Dependant, target: Callable[..., Any]) -> bool:
    return any(d.call is target or _depends_on(d, target) for d in dependant.dependencies)


def _api_routes(routes: Sequence[BaseRoute]) -> Iterator[APIRoute]:
    """Every APIRoute, descending into included routers (FastAPI >= 0.16x wraps them)."""
    for route in routes:
        if isinstance(route, APIRoute):
            yield route
        nested = getattr(route, "original_router", None)
        if nested is not None:
            yield from _api_routes(nested.routes)


def _keyed_routes() -> list[APIRoute]:
    return [r for r in _api_routes(app.routes) if _depends_on(r.dependant, get_idempotency)]


def test_there_are_keyed_routes() -> None:
    assert len(_keyed_routes()) > 1


# A call that passes `idem` as an argument: `helper(uow, idem, ...)`.
_CALL_WITH_IDEM = re.compile(r"\b([A-Za-z_]\w*)\([^)]*\bidem\b")


def _responds(endpoint: Callable[..., Any]) -> bool:
    """The endpoint calls `.respond(` itself, or passes `idem` to a same-module helper
    that does (e.g. `documents._created`)."""
    source = inspect.getsource(endpoint)
    if ".respond(" in source:
        return True
    for name in _CALL_WITH_IDEM.findall(source):
        helper = endpoint.__globals__.get(name)
        if (
            inspect.isfunction(helper)
            and helper.__module__ == endpoint.__module__
            and helper is not endpoint
            and ".respond(" in inspect.getsource(helper)
        ):
            return True
    return False


def test_every_keyed_route_returns_via_respond() -> None:
    missing = [
        f"{sorted(r.methods or ())} {r.path}" for r in _keyed_routes() if not _responds(r.endpoint)
    ]
    assert not missing, f"keyed routes that never call idem.respond(): {missing}"


async def _helper_that_responds(idem: Any) -> Any:
    return await idem.respond(None, None, status_code=204)


async def _forgetful(idem: Any) -> dict[str, str]:
    return {"key": str(idem.key)}


async def _delegating(idem: Any) -> Any:
    return await _helper_that_responds(idem)


def test_responds_detection() -> None:
    assert _responds(_helper_that_responds)
    assert _responds(_delegating)
    assert not _responds(_forgetful)
