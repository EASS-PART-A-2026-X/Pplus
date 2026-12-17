from __future__ import annotations

import httpx
import pytest
from fastapi import FastAPI

from app.api.errors import install_error_handlers
from app.platform.errors import (
    AppError,
    Conflict,
    NotFound,
    NotImplementedYet,
    PreconditionRequired,
    ServiceUnavailable,
    Unprocessable,
)
from app.platform.messages import ERROR_ITEM_CODES, MESSAGES, message
from tests.helpers import assert_problem

APPENDIX_C_CODES = [
    "auth.mfa_required",
    "auth.mfa_invalid",
    "auth.forbidden",
    "auth.last_admin",
    "auth.totp_already_enabled",
    "auth.totp_not_enrolled",
    "auth.reset_invalid",
    "invitation.invalid",
    "user.email_taken",
    "rate_limit.exceeded",
    "assistant.token_invalid",
    "assistant.scope_denied",
    "assistant.unavailable",
    "assistant.action_expired",
    "assistant.action_not_pending",
    "assistant.batch_incomplete",
    "assistant.turn_in_progress",
    "assistant.daily_limit",
    "assistant.conversation_not_found",
    "assistant.cancel_not_allowed",
    "assistant.message_not_found",
    "dock.taken",
    "dock.unknown",
    "document.kind_mismatch",
    "vehicle.in_use",
    "vehicle.inactive",
    "shipment.overweight",
    "shipment.over_capacity",
    "request.malformed",
    "not_found",
    "capability.off",
    "version.conflict",
    "stock.busy",
    "idempotency.in_progress",
    "document.not_draft",
    "document.immutable",
    "document.already_reversed",
    "document.already_posted",
    "receipt.duplicate_external_ref",
    "item.in_use",
    "item.sku_locked",
    "category.in_use",
    "uom.in_use",
    "customer.in_use",
    "supplier.in_use",
    "adjustment_reason.in_use",
    "location.not_empty",
    "location.protected",
    "location.not_internal",
    "location.inactive",
    "location.not_warehouse",
    "validation.failed",
    "stock.negative",
    "uom.not_defined_for_item",
    "uom.cycle",
    "uom.parent_missing",
    "uom.base_missing",
    "uom.weight_not_countable",
    "uom.factor_invalid",
    "document.no_lines",
    "document.item_inactive",
    "document.partner_mismatch",
    "adjustment.reason_note_required",
    "adjustment.reason_unknown",
    "document.approval_required",
    "capability.dependency_missing",
    "capability.unknown",
    "idempotency.mismatch",
    "idempotency.required",
    "auth.invalid_credentials",
    "auth.unauthenticated",
    "auth.csrf_invalid",
    "not_ready",
    "internal",
]


async def test_unknown_route_is_problem_json(client_nodb: httpx.AsyncClient) -> None:
    r = await client_nodb.get("/api/v1/does-not-exist")
    assert_problem(r, 404, "not_found")
    assert r.json()["instance"] == "/api/v1/does-not-exist"
    assert r.json()["type"] == "https://pplus.local/problems/not_found"


async def test_unhandled_exception_hides_details(client_boom: httpx.AsyncClient) -> None:
    r = await client_boom.get("/api/v1/boom")
    assert_problem(r, 500, "internal")
    assert r.json()["detail"] == r.headers["X-Request-Id"]
    assert "secret" not in r.text
    assert r.headers["content-type"].startswith("application/problem+json")


def test_every_appendix_c_code_has_he_and_en_message() -> None:
    for code in APPENDIX_C_CODES:
        he, en = message(code)
        assert he
        assert en
        assert MESSAGES[code] == (he, en)


def test_messages_has_no_extra_codes() -> None:
    stream = {
        "assistant.turn_limit",
        "assistant.model_unavailable",
        "assistant.busy",
        "assistant.model_mismatch",
    }
    assert set(MESSAGES) == set(APPENDIX_C_CODES) | ERROR_ITEM_CODES | stream
    assert not ERROR_ITEM_CODES & set(APPENDIX_C_CODES)


def test_app_error_subclasses() -> None:
    assert NotFound("item").status == 404
    assert NotFound("item").detail == "item"
    assert Conflict("stock.busy").status == 409
    assert Unprocessable("stock.negative").status == 422
    assert PreconditionRequired("idempotency.required").status == 428
    assert NotImplementedYet("something.later").status == 501
    unavailable = ServiceUnavailable("not_ready", "database")
    assert unavailable.status == 503
    assert unavailable.extra == {"check": "database"}


def _app_with_routes() -> FastAPI:
    app = FastAPI()
    install_error_handlers(app)

    @app.get("/conflict")
    async def conflict() -> None:
        raise Conflict("version.conflict", extra={"current_version": 3})

    @app.get("/empty")
    async def empty() -> None:
        raise AppError("capability.off", 404, detail="stock")

    @app.get("/items/{item_id}")
    async def item(item_id: int) -> dict[str, int]:
        return {"id": item_id}

    @app.post("/echo")
    async def echo(body: dict[str, int]) -> dict[str, int]:
        return body

    return app


@pytest.fixture
async def client_routes() -> httpx.AsyncClient:
    transport = httpx.ASGITransport(app=_app_with_routes())
    return httpx.AsyncClient(transport=transport, base_url="http://test")


async def test_app_error_extra_is_merged(client_routes: httpx.AsyncClient) -> None:
    body = assert_problem(await client_routes.get("/conflict"), 409, "version.conflict")
    assert body["current_version"] == 3
    assert body["errors"] == []


async def test_app_error_without_extra(client_routes: httpx.AsyncClient) -> None:
    r = await client_routes.get("/empty")
    assert r.status_code == 404
    assert r.json()["detail"] == "stock"
    assert r.json()["title"] == message("capability.off")[1]


async def test_validation_error_shape(client_routes: httpx.AsyncClient) -> None:
    r = await client_routes.post("/echo", json={"a": "not-an-int"})
    body = assert_problem(r, 422, "validation.failed")
    assert body["errors"]
    err = body["errors"][0]
    assert err["loc"] == ["body", "a"]
    assert err["message_en"]
    assert err["message_he"] == message("validation.failed")[0]
    assert err["code"]


async def test_malformed_json_is_400(client_routes: httpx.AsyncClient) -> None:
    r = await client_routes.post(
        "/echo", content="{nope", headers={"content-type": "application/json"}
    )
    assert_problem(r, 400, "request.malformed")


async def test_method_not_allowed_is_not_found_problem(client_routes: httpx.AsyncClient) -> None:
    r = await client_routes.delete("/echo")
    assert_problem(r, 404, "not_found")


async def test_500_carries_cors_and_request_id(client_boom: httpx.AsyncClient) -> None:
    r = await client_boom.get("/api/v1/boom", headers={"Origin": "http://localhost:3000"})
    assert r.status_code == 500
    assert r.headers["access-control-allow-origin"] == "http://localhost:3000"
    assert r.headers["X-Request-Id"] == r.json()["detail"]
    assert "secret" not in r.text
