"""The last uncovered branches: ASGI passthroughs, lifespan shutdown, idempotency guards,
error-handler fallbacks, OpenAPI post-processing, empty-input lookups and the unit-conversion
overflow guards. Each test drives the branch directly; the behaviour around it is covered by
the integration suite.
"""

from __future__ import annotations

import importlib
import json
from collections.abc import Awaitable, Callable, MutableMapping
from decimal import Decimal
from typing import Any, cast
from unittest.mock import AsyncMock, MagicMock

import pytest
from fastapi import FastAPI
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.exceptions import HTTPException as StarletteHTTPException
from starlette.requests import Request

from app import main
from app.api import deps, errors
from app.api.deps import Idempotency
from app.api.middleware import (
    RequestIdMiddleware,
    RequestLoggingMiddleware,
    UnhandledErrorMiddleware,
)
from app.api.v1.docs import strip_json_problem_media
from app.modules.audit.schemas import AuditEntity
from app.modules.audit.service import AuditService
from app.modules.catalog import service as catalog_service
from app.modules.catalog.repo import ItemRepo
from app.modules.catalog.units import UnitTreeError, _finalise, to_base
from app.modules.idempotency.service import IdempotencyService
from app.modules.identity.schemas import Principal
from app.platform.db import UnitOfWork
from app.platform.errors import AppError
from app.platform.ids import uuid7

Send = Callable[[MutableMapping[str, Any]], Awaitable[None]]


def _integrity(sqlstate: str) -> IntegrityError:
    class _DriverError(Exception):
        def __init__(self) -> None:
            super().__init__(sqlstate)
            self.sqlstate = sqlstate

    return IntegrityError("INSERT ...", {}, _DriverError())


def _session() -> MagicMock:
    session = MagicMock(spec=AsyncSession)
    for name in ("execute", "flush", "commit", "rollback", "close", "delete"):
        setattr(session, name, AsyncMock())
    return session


def _factory(session: MagicMock) -> Any:
    return MagicMock(return_value=session)


def _http_request(request_id: str | None = None) -> Request:
    request = Request({"type": "http", "method": "GET", "path": "/x", "headers": []})
    if request_id is not None:
        request.state.request_id = request_id
    return request


async def _receive() -> MutableMapping[str, Any]:
    return {}


async def _send(_message: MutableMapping[str, Any]) -> None:
    return None


def _recorder() -> tuple[list[str], Callable[[Any, Any, Any], Awaitable[None]]]:
    seen: list[str] = []

    async def app(scope: Any, _receive: Any, _send: Any) -> None:
        seen.append(str(scope["type"]))

    return seen, app


# --- ASGI middleware ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    "middleware", [RequestIdMiddleware, RequestLoggingMiddleware, UnhandledErrorMiddleware]
)
async def test_non_http_scopes_pass_straight_through(middleware: Any) -> None:
    seen, app = _recorder()
    await middleware(app)({"type": "lifespan"}, _receive, _send)
    assert seen == ["lifespan"]


async def test_unhandled_error_after_the_response_started_is_reraised() -> None:
    async def app(scope: Any, receive: Any, send: Send) -> None:
        await send({"type": "http.response.start", "status": 200, "headers": []})
        raise RuntimeError("late failure")

    scope = {"type": "http", "headers": [], "method": "GET", "path": "/x"}
    with pytest.raises(RuntimeError, match="late failure"):
        await UnhandledErrorMiddleware(app)(scope, _receive, _send)


# --- app lifecycle -----------------------------------------------------------------------------


async def test_lifespan_disposes_the_engine_and_closes_the_ai_client_on_shutdown() -> None:
    app = FastAPI()
    engine = MagicMock()
    engine.dispose = AsyncMock()
    app.state.engine = engine
    app.state.turn_runner = MagicMock()
    app.state.turn_runner.shutdown = AsyncMock()
    async with main._lifespan(app):
        engine.dispose.assert_not_awaited()
        app.state.turn_runner.shutdown.assert_not_awaited()
    engine.dispose.assert_awaited_once()
    app.state.turn_runner.shutdown.assert_awaited_once()


def test_ai_client_package_imports() -> None:
    assert importlib.import_module("app.ai_client") is not None


# --- request identity and error handlers -------------------------------------------------------


def test_actor_drops_a_request_id_that_is_not_a_uuid() -> None:
    principal = Principal(user_id=uuid7(), tenant_id=uuid7(), role="owner")
    actor = deps.get_actor(principal, _http_request("not-a-uuid"))
    assert actor.request_id is None


def test_actor_keeps_a_valid_request_id() -> None:
    principal = Principal(user_id=uuid7(), tenant_id=uuid7(), role="owner")
    rid = uuid7()
    actor = deps.get_actor(principal, _http_request(str(rid)))
    assert actor.request_id == rid


def test_actor_without_a_request_id_has_none() -> None:
    principal = Principal(user_id=uuid7(), tenant_id=uuid7(), role="owner")
    assert deps.get_actor(principal, _http_request()).request_id is None


async def test_http_exception_handler_maps_server_errors_to_internal() -> None:
    response = await errors._http_exception_handler(
        _http_request(str(uuid7())), StarletteHTTPException(status_code=503)
    )
    assert response.status_code == 503
    assert json.loads(bytes(response.body))["code"] == "internal"


async def test_http_exception_handler_maps_client_errors_to_malformed() -> None:
    response = await errors._http_exception_handler(
        _http_request(), StarletteHTTPException(status_code=400)
    )
    assert response.status_code == 400
    assert json.loads(bytes(response.body))["code"] == "request.malformed"


async def test_idempotency_respond_refuses_a_unit_for_another_tenant() -> None:
    principal = Principal(user_id=uuid7(), tenant_id=uuid7(), role="owner")
    idem = Idempotency(principal, uuid7())
    async with UnitOfWork(_factory(_session()), uuid7()) as uow:
        with pytest.raises(RuntimeError, match="tenant-bound"):
            await idem.respond(uow, None, status_code=200)


async def test_failed_idempotency_release_is_logged_not_raised(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(IdempotencyService, "release", AsyncMock(side_effect=RuntimeError("gone")))
    principal = Principal(user_id=uuid7(), tenant_id=uuid7(), role="owner")
    idem = Idempotency(principal, uuid7())
    await deps._release(cast(Any, _factory(_session())), idem)


# --- OpenAPI post-processing -------------------------------------------------------------------


def test_problem_media_skips_path_level_entries_that_are_not_operations() -> None:
    spec: dict[str, Any] = {
        "paths": {"/x": {"parameters": [{"name": "q"}], "get": {"responses": {"200": {}}}}}
    }
    out = strip_json_problem_media(spec)
    assert out["paths"]["/x"]["parameters"] == [{"name": "q"}]


# --- audit and catalog lookups -----------------------------------------------------------------


async def test_last_change_is_empty_for_an_unaudited_entity() -> None:
    session = _session()
    result = MagicMock()
    result.first.return_value = None
    session.execute = AsyncMock(return_value=result)
    async with UnitOfWork(_factory(session), uuid7()) as uow:
        assert await AuditService.last_change(uow, AuditEntity.item, uuid7()) == (None, None)


async def test_catalog_lookups_skip_empty_input() -> None:
    session = _session()
    assert await ItemRepo.known_uom_codes(session, []) == set()
    assert await ItemRepo.reorder_points(session, []) == {}
    session.execute.assert_not_awaited()
    session.scalars.assert_not_awaited()


def test_catalog_error_mapping_passes_unmapped_integrity_errors() -> None:
    with pytest.raises(IntegrityError), catalog_service._map_errors():
        raise _integrity("23514")


def test_catalog_error_mapping_maps_a_known_foreign_key() -> None:
    with pytest.raises(AppError) as info, catalog_service._map_errors(in_use_code="item.in_use"):
        raise _integrity("23503")
    assert info.value.code == "item.in_use"


def test_catalog_helpers_refuse_an_unbound_unit() -> None:
    with pytest.raises(RuntimeError, match="bound to a tenant"):
        catalog_service._tenant(UnitOfWork(_factory(_session()), None))


# --- unit conversion overflow guards -----------------------------------------------------------


def test_finalise_rejects_a_factor_the_context_cannot_represent() -> None:
    with pytest.raises(UnitTreeError) as info:
        _finalise("roll", Decimal("1E+70"))
    assert info.value.code == "uom.factor_invalid"


def test_finalise_rejects_a_factor_beyond_the_column() -> None:
    with pytest.raises(UnitTreeError) as info:
        _finalise("roll", Decimal(10) ** 12)
    assert info.value.code == "uom.factor_invalid"


def test_to_base_rejects_a_product_the_context_cannot_represent() -> None:
    with pytest.raises(UnitTreeError) as info:
        to_base(Decimal("1E+70"), Decimal(1))
    assert info.value.code == "uom.factor_invalid"


def test_to_base_rejects_a_product_beyond_the_column() -> None:
    with pytest.raises(UnitTreeError) as info:
        to_base(Decimal(10) ** 12, Decimal(1))
    assert info.value.code == "uom.factor_invalid"
