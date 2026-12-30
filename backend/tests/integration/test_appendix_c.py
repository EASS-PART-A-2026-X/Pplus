"""Spec Appendix C completeness (Task 5.1, §5 Done-when "shape + Hebrew message").

One test per Appendix C code, triggered through the real API. `assert_problem` checks the
status, `application/problem+json`, every RFC 9457 key plus `message_he`/`message_en` (D23),
the exact `code` and its Hebrew/English text; each test then checks the code's extras.
`tests/unit/test_problem_catalogue.py` asserts that the `assert_problem(r, <status>, "<code>")`
calls in this module cover exactly the Appendix C (status, code) pairs.
"""

from __future__ import annotations

import time
from collections.abc import AsyncGenerator, Callable
from typing import Any
from uuid import UUID

import httpx
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from app.ai_client.schemas import AiEvent, ChatRequest, ErrorEvent, ToolStart
from app.modules.assistant.token import DelegationClaims, mint_token
from app.modules.catalog.schemas import ItemOut
from app.modules.documents.schemas import DocumentOutT
from app.modules.identity import totp
from app.platform.clock import utcnow
from app.platform.db import UnitOfWork
from app.platform.ids import uuid7
from tests.conftest import ClientFactory, key
from tests.factories import (
    HIER_CARTON,
    HIER_PALLET,
    ensure_uoms,
    lines_json,
    make_adjustment,
    make_customer,
    make_item,
    make_receipt,
    make_shipment,
    make_supplier,
    make_uom,
    make_vehicle,
    post_doc,
    stock_in,
)
from tests.helpers import admin_id, assert_problem, assert_stream_error
from tests.integration.assistant_support import install, new_conversation, send, sse
from tests.integration.auth_support import LoggedIn, login_session, set_password, tenant_id_of

UowFactory = Callable[[UUID | None], UnitOfWork]
CAPS = "/api/v1/tenant/capabilities"
RULES = "/api/v1/tenant/rules"


async def _tenant_id(app_engine: AsyncEngine) -> UUID:
    async with app_engine.connect() as conn:
        found = (await conn.execute(text("SELECT tenant_id_by_slug('pplus')"))).scalar_one()
    assert isinstance(found, UUID)
    return found


async def _draft(client: httpx.AsyncClient) -> tuple[ItemOut, DocumentOutT]:
    item = await make_item(client)
    sup = await make_supplier(client)
    return item, await make_receipt(client, sup.id, [(item.id, "1", "carton")])


async def _posted(client: httpx.AsyncClient) -> dict[str, Any]:
    _, doc = await _draft(client)
    r = await post_doc(client, doc)
    assert r.status_code == 200, r.text
    body: dict[str, Any] = r.json()
    return body


async def _put_units(client: httpx.AsyncClient, units: list[dict[str, Any]]) -> httpx.Response:
    item = await make_item(client, display="unit", units=None)
    await ensure_uoms(client, "roll", "carton", "pallet")
    return await client.put(
        f"/api/v1/items/{item.id}/units", json={"version": 1, "units": units}, headers=key()
    )


# --- 400 / 404 ------------------------------------------------------------------------


async def test_request_malformed(client: httpx.AsyncClient) -> None:
    bad_json = await client.post(
        "/api/v1/customers",
        content=b'{"name": ',
        headers={**key(), "content-type": "application/json"},
    )
    bad_uuid = await client.get("/api/v1/items/not-a-uuid")
    bad_cursor = await client.get("/api/v1/items", params={"cursor": "not*a*cursor"})
    for r in (bad_json, bad_uuid, bad_cursor):
        assert_problem(r, 400, "request.malformed")


async def test_not_found(client: httpx.AsyncClient) -> None:
    body = assert_problem(await client.get(f"/api/v1/items/{uuid7()}"), 404, "not_found")
    assert body["detail"] == "item"


async def test_capability_off(client: httpx.AsyncClient) -> None:
    body = assert_problem(await client.get("/api/v1/lots"), 404, "capability.off")
    assert body["detail"] == body["capability"] == "lots"


# --- 409 ------------------------------------------------------------------------------


async def test_version_conflict(client: httpx.AsyncClient, migrator_engine: AsyncEngine) -> None:
    _, doc = await _draft(client)
    r = await client.post(f"/api/v1/documents/{doc.id}/post", json={"version": 7}, headers=key())
    body = assert_problem(r, 409, "version.conflict")
    assert body["current_version"] == 1
    assert body["changed_by"] == str(await admin_id(migrator_engine))
    assert body["changed_at"]


async def test_stock_busy(
    client: httpx.AsyncClient, app_engine: AsyncEngine, uow_factory: UowFactory
) -> None:
    item = await make_item(client)
    cus = await make_customer(client)
    await stock_in(client, item.id, "1", "carton")
    shp = await make_shipment(client, cus.id, [(item.id, "1", "roll")])
    async with uow_factory(await _tenant_id(app_engine)) as holder:
        await holder.session.execute(
            text("SELECT on_hand FROM stock_balance WHERE item_id = :i FOR UPDATE"),
            {"i": item.id},
        )
        assert_problem(await post_doc(client, shp), 409, "stock.busy")
        await holder.session.rollback()


async def test_idempotency_in_progress(
    client: httpx.AsyncClient,
    app_engine: AsyncEngine,
    migrator_engine: AsyncEngine,
    uow_factory: UowFactory,
) -> None:
    k = uuid7()
    async with uow_factory(await _tenant_id(app_engine)) as uow:
        await uow.session.execute(
            text(
                "INSERT INTO idempotency (tenant_id, user_id, key, request_hash, created_at)"
                " VALUES (:t, :u, :k, '\\x00', now())"
            ),
            {"t": await _tenant_id(app_engine), "u": await admin_id(migrator_engine), "k": k},
        )
    r = await client.post(
        "/api/v1/customers", json={"name": "x"}, headers={"Idempotency-Key": str(k)}
    )
    assert_problem(r, 409, "idempotency.in_progress")


async def test_document_not_draft(client: httpx.AsyncClient) -> None:
    d = await _posted(client)
    r = await client.patch(
        f"/api/v1/documents/{d['id']}", json={"version": d["version"], "notes": "x"}, headers=key()
    )
    assert_problem(r, 409, "document.not_draft")


async def test_document_immutable(client: httpx.AsyncClient) -> None:
    d = await _posted(client)
    assert_problem(await client.delete(f"/api/v1/documents/{d['id']}"), 409, "document.immutable")


async def test_document_already_reversed(client: httpx.AsyncClient) -> None:
    d = await _posted(client)
    url = f"/api/v1/documents/{d['id']}/reverse"
    assert (await client.post(url, headers=key())).status_code == 200
    assert_problem(await client.post(url, headers=key()), 409, "document.already_reversed")


async def test_document_already_posted(client: httpx.AsyncClient) -> None:
    d = await _posted(client)
    r = await client.post(
        f"/api/v1/documents/{d['id']}/post", json={"version": d["version"]}, headers=key()
    )
    assert_problem(r, 409, "document.already_posted")


async def test_receipt_duplicate_external_ref(client: httpx.AsyncClient) -> None:
    sup = await make_supplier(client)
    first = await make_receipt(client, sup.id, [], external_ref="DN-1")
    r = await client.post(
        "/api/v1/receipts",
        json={"supplier_id": str(sup.id), "external_ref": "DN-1", "lines": []},
        headers=key(),
    )
    body = assert_problem(r, 409, "receipt.duplicate_external_ref")
    assert body["existing_document_id"] == str(first.id)


async def test_partner_reason_and_item_in_use(client: httpx.AsyncClient) -> None:
    item = await make_item(client)
    sup = await make_supplier(client)
    cus = await make_customer(client)
    await make_receipt(client, sup.id, [(item.id, "1", "carton")])
    await make_shipment(client, cus.id, [(item.id, "1", "carton")])
    await make_adjustment(client, "damage", [(item.id, "-1", "unit")])
    assert_problem(await client.delete(f"/api/v1/items/{item.id}"), 409, "item.in_use")
    assert_problem(await client.delete(f"/api/v1/suppliers/{sup.id}"), 409, "supplier.in_use")
    assert_problem(await client.delete(f"/api/v1/customers/{cus.id}"), 409, "customer.in_use")
    assert_problem(
        await client.delete("/api/v1/adjustment-reasons/damage"), 409, "adjustment_reason.in_use"
    )


async def test_item_sku_locked(client: httpx.AsyncClient) -> None:
    item = await make_item(client)
    await stock_in(client, item.id, "1", "carton")
    version = (await client.get(f"/api/v1/items/{item.id}")).json()["version"]
    r = await client.patch(
        f"/api/v1/items/{item.id}", json={"version": version, "sku": "NEW-SKU"}, headers=key()
    )
    assert_problem(r, 409, "item.sku_locked")


async def test_category_and_uom_in_use(client: httpx.AsyncClient) -> None:
    item = await make_item(client)  # references category items-auto and unit/roll/carton
    r = await client.delete(f"/api/v1/categories/{item.category_id}")
    assert_problem(r, 409, "category.in_use")
    assert_problem(await client.delete("/api/v1/uoms/roll"), 409, "uom.in_use")


# --- 422 ------------------------------------------------------------------------------


async def test_validation_failed(client: httpx.AsyncClient) -> None:
    body = assert_problem(
        await client.post("/api/v1/customers", json={}, headers=key()), 422, "validation.failed"
    )
    assert body["errors"]
    assert {"loc", "code", "message_he", "message_en"} <= set(body["errors"][0])


async def test_stock_negative(client: httpx.AsyncClient) -> None:
    item = await make_item(client)
    cus = await make_customer(client)
    await stock_in(client, item.id, "1", "carton")  # 250 units
    shp = await make_shipment(client, cus.id, [(item.id, "2", "carton")])
    body = assert_problem(await post_doc(client, shp), 422, "stock.negative")
    internal = next(
        row["id"]
        for row in (await client.get("/api/v1/locations")).json()["items"]
        if row["kind"] == "internal"
    )
    assert (body["item_id"], body["location_id"], body["resulting_on_hand"]) == (
        str(item.id),
        internal,
        "-250",
    )


async def test_uom_not_defined_for_item(client: httpx.AsyncClient) -> None:
    item = await make_item(client)  # HIER_CARTON has no pallet
    await ensure_uoms(client, "pallet")
    sup = await make_supplier(client)
    r = await client.post(
        "/api/v1/receipts",
        json={"supplier_id": str(sup.id), "lines": lines_json((item.id, "1", "pallet"))},
        headers=key(),
    )
    assert assert_problem(r, 422, "uom.not_defined_for_item")["detail"] == "pallet"


async def test_uom_cycle(client: httpx.AsyncClient) -> None:
    units = [
        {"uom_code": "unit"},
        {"uom_code": "roll", "parent_uom_code": "carton", "factor_to_parent": "2"},
        {"uom_code": "carton", "parent_uom_code": "roll", "factor_to_parent": "3"},
    ]
    assert_problem(await _put_units(client, units), 422, "uom.cycle")


async def test_uom_parent_missing(client: httpx.AsyncClient) -> None:
    units = [
        {"uom_code": "unit"},
        {"uom_code": "carton", "parent_uom_code": "pallet", "factor_to_parent": "10"},
    ]
    assert_problem(await _put_units(client, units), 422, "uom.parent_missing")


async def test_uom_base_missing(client: httpx.AsyncClient) -> None:
    units = [{"uom_code": "roll", "parent_uom_code": "carton", "factor_to_parent": "1"}]
    assert_problem(await _put_units(client, units), 422, "uom.base_missing")


async def test_uom_factor_invalid(client: httpx.AsyncClient) -> None:
    # Plan header override of D17: a cumulative factor overflowing NUMERIC(18,6).
    units = [
        {"uom_code": "unit"},
        {"uom_code": "roll", "parent_uom_code": "unit", "factor_to_parent": "1000000"},
        {"uom_code": "carton", "parent_uom_code": "roll", "factor_to_parent": "1000000"},
    ]
    assert_problem(await _put_units(client, units), 422, "uom.factor_invalid")


async def test_uom_weight_not_countable(client: httpx.AsyncClient) -> None:
    await make_uom(client, code="kg", name_he="kg", precision=3, is_weight=True)
    item = await make_item(client, units=HIER_CARTON)
    sup = await make_supplier(client)
    r = await client.post(
        "/api/v1/receipts",
        json={"supplier_id": str(sup.id), "lines": lines_json((item.id, "1", "kg"))},
        headers=key(),
    )
    assert_problem(r, 422, "uom.weight_not_countable")


async def test_document_no_lines(client: httpx.AsyncClient) -> None:
    sup = await make_supplier(client)
    r = await post_doc(client, await make_receipt(client, sup.id, []))
    assert_problem(r, 422, "document.no_lines")


async def test_document_item_inactive(client: httpx.AsyncClient) -> None:
    item = await make_item(client, is_active=False)
    sup = await make_supplier(client)
    r = await client.post(
        "/api/v1/receipts",
        json={"supplier_id": str(sup.id), "lines": lines_json((item.id, "1", "unit"))},
        headers=key(),
    )
    assert assert_problem(r, 422, "document.item_inactive")["item_id"] == str(item.id)


async def test_document_partner_mismatch(client: httpx.AsyncClient) -> None:
    cus = await make_customer(client)
    r = await client.post(
        "/api/v1/receipts", json={"supplier_id": str(cus.id), "lines": []}, headers=key()
    )
    assert_problem(r, 422, "document.partner_mismatch")


async def test_adjustment_reason_note_required(client: httpx.AsyncClient) -> None:
    item = await make_item(client)
    r = await client.post(
        "/api/v1/adjustments",
        json={"reason_code": "other", "lines": lines_json((item.id, "1", "unit"))},
        headers=key(),
    )
    assert_problem(r, 422, "adjustment.reason_note_required")


async def test_adjustment_reason_unknown(client: httpx.AsyncClient) -> None:
    item = await make_item(client)
    r = await client.post(
        "/api/v1/adjustments",
        json={"reason_code": "no_such_reason", "lines": lines_json((item.id, "1", "unit"))},
        headers=key(),
    )
    assert_problem(r, 422, "adjustment.reason_unknown")


async def test_document_approval_required(client: httpx.AsyncClient) -> None:
    r = await client.patch(RULES, json={"require_approval_before_post": True}, headers=key())
    assert r.status_code == 200, r.text
    _, doc = await _draft(client)
    assert_problem(await post_doc(client, doc), 422, "document.approval_required")


async def test_capability_dependency_missing(client: httpx.AsyncClient) -> None:
    r = await client.patch(CAPS, json={"on": ["lots"]}, headers=key())
    body = assert_problem(r, 422, "capability.dependency_missing")
    assert (body["capability"], body["missing"]) == ("lots", "locations")


async def test_capability_unknown(client: httpx.AsyncClient) -> None:
    r = await client.patch(CAPS, json={"on": ["telepathy"]}, headers=key())
    body = assert_problem(r, 422, "capability.unknown")
    assert body["detail"] == body["capability"] == "telepathy"


async def test_idempotency_mismatch(client: httpx.AsyncClient) -> None:
    k = key()
    assert (
        await client.post("/api/v1/customers", json={"name": "a", "kind": "other"}, headers=k)
    ).is_success
    r = await client.post("/api/v1/customers", json={"name": "b", "kind": "other"}, headers=k)
    assert_problem(r, 422, "idempotency.mismatch")


# --- 428 / 501 / 503 / 500 ------------------------------------------------------------


async def test_idempotency_required(client: httpx.AsyncClient) -> None:
    missing = await client.post("/api/v1/customers", json={"name": "a"})
    invalid = await client.post(
        "/api/v1/customers", json={"name": "a"}, headers={"Idempotency-Key": "nope"}
    )
    for r in (missing, invalid):
        assert_problem(r, 428, "idempotency.required")


async def test_assistant_token_invalid(client: httpx.AsyncClient) -> None:
    r = await client.get("/api/v1/me", headers={"Authorization": "Bearer pda1.bad.token"})
    assert_problem(r, 401, "assistant.token_invalid")


async def test_assistant_scope_denied(client: httpx.AsyncClient) -> None:
    me = (await client.get("/api/v1/me")).json()
    claims = DelegationClaims(
        UUID(me["id"]), UUID(me["tenant"]["id"]), "owner", uuid7(), int(time.time()) + 60
    )
    token = mint_token(claims, b"test-assistant-secret-0123456789")
    headers = {"Authorization": f"Bearer {token}", "Idempotency-Key": str(uuid7())}
    r = await client.post("/api/v1/admin/ledger/rebuild", headers=headers)
    assert_problem(r, 403, "assistant.scope_denied")


async def test_assistant_unavailable(client_assistant_errors: httpx.AsyncClient) -> None:
    r = await client_assistant_errors.get("/api/v1/_test/assistant/unavailable")
    body = assert_problem(r, 503, "assistant.unavailable")
    assert body["check"] == "ai-service"


async def test_assistant_action_expired(client_assistant_errors: httpx.AsyncClient) -> None:
    r = await client_assistant_errors.get("/api/v1/_test/assistant/action-expired")
    assert_problem(r, 409, "assistant.action_expired")


async def test_assistant_action_not_pending(client_assistant_errors: httpx.AsyncClient) -> None:
    r = await client_assistant_errors.get("/api/v1/_test/assistant/action-not-pending")
    assert_problem(r, 409, "assistant.action_not_pending")


async def test_assistant_batch_incomplete(client_assistant_errors: httpx.AsyncClient) -> None:
    r = await client_assistant_errors.get("/api/v1/_test/assistant/batch-incomplete")
    assert_problem(r, 422, "assistant.batch_incomplete")


async def test_assistant_turn_in_progress(client_assistant_errors: httpx.AsyncClient) -> None:
    r = await client_assistant_errors.get("/api/v1/_test/assistant/turn-in-progress")
    assert_problem(r, 409, "assistant.turn_in_progress")


async def test_assistant_daily_limit(client_assistant_errors: httpx.AsyncClient) -> None:
    r = await client_assistant_errors.get("/api/v1/_test/assistant/daily-limit")
    assert_problem(r, 429, "assistant.daily_limit")


async def test_rate_limit_exceeded(client_factory: ClientFactory) -> None:
    c = client_factory(rate_limit_enabled=True, rate_limit_auth_per_minute=1)
    body = {"email": "nobody@pplus.local", "password": "wrong password"}
    await c.post("/api/v1/auth/login", json=body)
    r = await c.post("/api/v1/auth/login", json=body)
    assert_problem(r, 429, "rate_limit.exceeded")
    assert int(r.headers["Retry-After"]) >= 1


async def test_assistant_conversation_not_found(
    client_assistant_errors: httpx.AsyncClient,
) -> None:
    r = await client_assistant_errors.get("/api/v1/_test/assistant/conversation-not-found")
    assert_problem(r, 404, "assistant.conversation_not_found")


async def test_assistant_message_not_found(client: httpx.AsyncClient) -> None:
    cid = await new_conversation(client)
    url = f"/api/v1/assistant/conversations/{cid}/messages/{uuid7()}/feedback"
    r = await client.put(url, json={"rating": "up"}, headers=key())
    assert_problem(r, 404, "assistant.message_not_found")


async def test_assistant_cancel_not_allowed(client_assistant_errors: httpx.AsyncClient) -> None:
    r = await client_assistant_errors.get("/api/v1/_test/assistant/cancel-not-allowed")
    assert_problem(r, 409, "assistant.cancel_not_allowed")


async def _stream_events(client: httpx.AsyncClient, code: str) -> list[dict[str, Any]]:
    """A real turn through the router whose ai-service ends with the `error` event `code`."""

    async def script(req: ChatRequest) -> AsyncGenerator[AiEvent]:
        yield ToolStart(tool="search_items", label_he="מחפש")
        yield ErrorEvent(code=code, meta=None)

    install(client, script)
    return sse(await send(client, await new_conversation(client)))


async def test_assistant_turn_limit_stream_event(client: httpx.AsyncClient) -> None:
    events = await _stream_events(client, "assistant.turn_limit")
    assert_stream_error(events, "assistant.turn_limit")


async def test_assistant_model_unavailable_stream_event(client: httpx.AsyncClient) -> None:
    events = await _stream_events(client, "assistant.model_unavailable")
    assert_stream_error(events, "assistant.model_unavailable")


async def test_assistant_busy_stream_event(client: httpx.AsyncClient) -> None:
    events = await _stream_events(client, "assistant.busy")
    assert_stream_error(events, "assistant.busy")


async def test_assistant_model_mismatch_stream_event(client: httpx.AsyncClient) -> None:
    events = await _stream_events(client, "assistant.model_mismatch")
    assert_stream_error(events, "assistant.model_mismatch")


async def test_auth_unauthenticated(client_factory: ClientFactory) -> None:
    r = await client_factory(auth_mode="session").get("/api/v1/tenant/shape")
    assert_problem(r, 401, "auth.unauthenticated")


async def test_auth_invalid_credentials(client_factory: ClientFactory) -> None:
    r = await client_factory(auth_mode="session").post(
        "/api/v1/auth/login", json={"email": "admin@pplus.local", "password": "nope"}
    )
    assert_problem(r, 401, "auth.invalid_credentials")


async def test_auth_csrf_invalid(
    client_factory: ClientFactory, app_engine: AsyncEngine, uow_factory: UowFactory
) -> None:
    await set_password(uow_factory, await tenant_id_of(app_engine))
    client = client_factory(auth_mode="session")
    session = await login_session(client)
    r = await client.post("/api/v1/auth/logout", headers={"Cookie": session.cookie_header})
    assert_problem(r, 403, "auth.csrf_invalid")


async def _admin_session(
    client_factory: ClientFactory, app_engine: AsyncEngine, uow_factory: UowFactory
) -> tuple[httpx.AsyncClient, LoggedIn]:
    await set_password(uow_factory, await tenant_id_of(app_engine))
    client = client_factory(auth_mode="session")
    return client, await login_session(client)


def _keyed(session: LoggedIn) -> dict[str, str]:
    return {**key(), **session.mutating_headers}


async def test_auth_forbidden(
    client_factory: ClientFactory, app_engine: AsyncEngine, uow_factory: UowFactory
) -> None:
    tenant = await tenant_id_of(app_engine)
    await set_password(uow_factory, tenant, "owner@pplus.local", "an owner password 123", "owner")
    client = client_factory(auth_mode="session")
    session = await login_session(
        client, email="owner@pplus.local", password="an owner password 123"
    )
    r = await client.get("/api/v1/users", headers={"Cookie": session.cookie_header})
    assert_problem(r, 403, "auth.forbidden")


async def test_auth_last_admin(
    client_factory: ClientFactory, app_engine: AsyncEngine, uow_factory: UowFactory
) -> None:
    client, session = await _admin_session(client_factory, app_engine, uow_factory)
    me = session.response.json()["user"]["id"]
    r = await client.patch(
        f"/api/v1/users/{me}", json={"is_active": False}, headers=_keyed(session)
    )
    assert_problem(r, 409, "auth.last_admin")


async def test_user_email_taken(
    client_factory: ClientFactory, app_engine: AsyncEngine, uow_factory: UowFactory
) -> None:
    client, session = await _admin_session(client_factory, app_engine, uow_factory)
    r = await client.post(
        "/api/v1/invitations",
        json={"email": "admin@pplus.local", "role": "owner"},
        headers=_keyed(session),
    )
    assert_problem(r, 409, "user.email_taken")


async def test_invitation_invalid(client_factory: ClientFactory) -> None:
    r = await client_factory(auth_mode="session").post(
        "/api/v1/invitations/nope/accept",
        json={"full_name": "N N", "password": "a long enough password"},
    )
    assert_problem(r, 404, "invitation.invalid")


async def test_auth_reset_invalid(client_factory: ClientFactory) -> None:
    r = await client_factory(auth_mode="session").post(
        "/api/v1/auth/reset-password",
        json={"token": "nope", "password": "a long enough password"},
    )
    assert_problem(r, 404, "auth.reset_invalid")


async def test_auth_totp_not_enrolled(
    client_factory: ClientFactory, app_engine: AsyncEngine, uow_factory: UowFactory
) -> None:
    client, session = await _admin_session(client_factory, app_engine, uow_factory)
    r = await client.post(
        "/api/v1/auth/totp/confirm", json={"code": "123456"}, headers=session.mutating_headers
    )
    assert_problem(r, 409, "auth.totp_not_enrolled")


async def _totp_user(
    client_factory: ClientFactory, app_engine: AsyncEngine, uow_factory: UowFactory
) -> tuple[httpx.AsyncClient, LoggedIn, str]:
    """A session-mode client and its (verified) session of a user whose TOTP is on."""
    client, session = await _admin_session(client_factory, app_engine, uow_factory)
    secret = (
        await client.post("/api/v1/auth/totp/enroll", headers=session.mutating_headers)
    ).json()["secret"]
    code = totp.code_at(secret, totp.step_of(utcnow()))
    r = await client.post(
        "/api/v1/auth/totp/confirm", json={"code": code}, headers=session.mutating_headers
    )
    assert r.status_code == 200, r.text
    return client, session, secret


async def test_auth_totp_already_enabled(
    client_factory: ClientFactory, app_engine: AsyncEngine, uow_factory: UowFactory
) -> None:
    client, session, _ = await _totp_user(client_factory, app_engine, uow_factory)
    r = await client.post("/api/v1/auth/totp/enroll", headers=session.mutating_headers)
    assert_problem(r, 409, "auth.totp_already_enabled")


async def test_auth_mfa_required(
    client_factory: ClientFactory, app_engine: AsyncEngine, uow_factory: UowFactory
) -> None:
    client, _, _ = await _totp_user(client_factory, app_engine, uow_factory)
    pending = await login_session(client)
    r = await client.get("/api/v1/tenant/shape", headers={"Cookie": pending.cookie_header})
    assert_problem(r, 401, "auth.mfa_required")


async def test_auth_mfa_invalid(
    client_factory: ClientFactory, app_engine: AsyncEngine, uow_factory: UowFactory
) -> None:
    client, _, _ = await _totp_user(client_factory, app_engine, uow_factory)
    pending = await login_session(client)
    r = await client.post(
        "/api/v1/auth/recovery", json={"code": "ZZZZZ-ZZZZZ"}, headers=pending.mutating_headers
    )
    assert_problem(r, 422, "auth.mfa_invalid")


async def test_not_ready(client_nodb: httpx.AsyncClient) -> None:
    body = assert_problem(await client_nodb.get("/api/v1/readyz"), 503, "not_ready")
    assert body["detail"] == body["check"] == "database"


async def test_internal(client_boom: httpx.AsyncClient) -> None:
    r = await client_boom.get("/api/v1/boom")
    body = assert_problem(r, 500, "internal")
    assert body["detail"] == r.headers["X-Request-Id"]
    assert "secret" not in r.text


# ---- location rules (backlog W2/W8, migration 0007) -----------------------------------


async def _locations_on(client: httpx.AsyncClient) -> dict[str, str]:
    """Turn on `locations`; return `{default|<system kind>: id}`."""
    r = await client.patch(CAPS, json={"on": ["locations"]}, headers=key())
    assert r.status_code == 200, r.text
    rows = (await client.get("/api/v1/locations")).json()["items"]
    return {("default" if row["is_default"] else row["kind"]): row["id"] for row in rows}


async def _new_location(client: httpx.AsyncClient, **body: Any) -> str:
    r = await client.post("/api/v1/locations", json=body, headers=key())
    assert r.status_code == 201, r.text
    location_id: str = r.json()["id"]
    return location_id


async def test_location_not_empty(client: httpx.AsyncClient, migrator_engine: AsyncEngine) -> None:
    await _locations_on(client)
    item = await make_item(client)
    wh = await _new_location(client, name="מחסן צפון")
    async with migrator_engine.begin() as conn:
        await conn.execute(
            text(
                "INSERT INTO stock_balance (tenant_id, item_id, location_id, on_hand, updated_at)"
                " SELECT tenant_id, :item, id, 3, now() FROM location WHERE id = :loc"
            ),
            {"item": item.id, "loc": UUID(wh)},
        )
    r = await client.patch(f"/api/v1/locations/{wh}", json={"is_active": False}, headers=key())
    body = assert_problem(r, 409, "location.not_empty")
    assert (body["location_id"], body["item_ids"]) == (wh, [str(item.id)])


async def test_location_protected(client: httpx.AsyncClient) -> None:
    ids = await _locations_on(client)
    r = await client.patch(
        f"/api/v1/locations/{ids['default']}", json={"is_active": False}, headers=key()
    )
    assert assert_problem(r, 409, "location.protected")["detail"] == ids["default"]


async def test_location_not_internal(client: httpx.AsyncClient) -> None:
    ids = await _locations_on(client)
    r = await client.post(
        "/api/v1/locations", json={"name": "x", "parent_id": ids["supplier"]}, headers=key()
    )
    assert assert_problem(r, 422, "location.not_internal")["detail"] == ids["supplier"]


async def test_location_inactive(client: httpx.AsyncClient) -> None:
    await _locations_on(client)
    wh = await _new_location(client, name="ישן")
    r = await client.patch(f"/api/v1/locations/{wh}", json={"is_active": False}, headers=key())
    assert r.status_code == 200
    r = await client.post("/api/v1/locations", json={"name": "x", "parent_id": wh}, headers=key())
    assert assert_problem(r, 422, "location.inactive")["detail"] == wh


async def test_location_not_warehouse(client: httpx.AsyncClient) -> None:
    await _locations_on(client)
    wh = await _new_location(client, name="מחסן צפון")
    area = await _new_location(client, name="אזור", parent_id=wh)
    r = await client.get(f"/api/v1/warehouses/{area}/layout")
    assert assert_problem(r, 422, "location.not_warehouse")["detail"] == area


# ---- fleet (backlog F1-F5) ------------------------------------------------------------


async def _pallet_shipment(
    client: httpx.AsyncClient, pallets: str, **vehicle: Any
) -> tuple[DocumentOutT, dict[str, Any]]:
    """A draft shipment of `pallets` pallets (1 pallet = 1,000 units of 40 g) on one truck."""
    item = await make_item(client, units=HIER_PALLET, spec={"net_weight_g": "40"})
    cus = await make_customer(client)
    truck = await make_vehicle(client, **vehicle)
    return await make_shipment(client, cus.id, [(item.id, pallets, "pallet")]), truck


async def test_vehicle_in_use(client: httpx.AsyncClient) -> None:
    _, truck = await _pallet_shipment(client, "1")
    r = await client.delete(f"/api/v1/vehicles/{truck['id']}")
    assert_problem(r, 409, "vehicle.in_use")


async def test_vehicle_inactive(client: httpx.AsyncClient) -> None:
    truck = await make_vehicle(client, is_active=False)
    item = await make_item(client)
    cus = await make_customer(client)
    line = {"item_id": str(item.id), "qty": "1", "uom_code": "carton", "vehicle_id": truck["id"]}
    r = await client.post(
        "/api/v1/shipments", json={"customer_id": str(cus.id), "lines": [line]}, headers=key()
    )
    assert assert_problem(r, 422, "vehicle.inactive")["detail"] == truck["id"]


async def test_shipment_overweight(client: httpx.AsyncClient) -> None:
    shp, truck = await _pallet_shipment(client, "3", payload_kg="100")  # 120 kg
    body = assert_problem(await post_doc(client, shp), 422, "shipment.overweight")
    assert (body["vehicle_id"], body["weight_kg"], body["payload_kg"]) == (
        truck["id"],
        "120.0",
        "100.0",
    )


async def test_shipment_over_capacity(client: httpx.AsyncClient) -> None:
    shp, truck = await _pallet_shipment(
        client, "2", cargo_length_m="1.50", cargo_width_m="1.20"
    )  # one pallet spot
    body = assert_problem(await post_doc(client, shp), 422, "shipment.over_capacity")
    assert (body["vehicle_id"], body["pallets"], body["pallet_spots"]) == (truck["id"], 2, 1)


# ---- docks (backlog L1-L2) --------------------------------------------------------------


async def _dock_put(
    client: httpx.AsyncClient, doc: Any, truck: dict[str, Any], dock_id: str
) -> httpx.Response:
    rows = (await client.get("/api/v1/locations")).json()["items"]
    wh = next(r["id"] for r in rows if r["is_default"])
    return await client.put(
        f"/api/v1/documents/{doc.id}/trucks/{truck['id']}/dock",
        json={"location_id": wh, "dock_id": dock_id, "candidates": []},
        headers=key(),
    )


async def test_dock_taken(client: httpx.AsyncClient) -> None:
    truck = await make_vehicle(client)
    item = await make_item(client)
    cus = await make_customer(client)
    a = await make_shipment(client, cus.id, [(item.id, "1", "carton")])
    b = await make_shipment(client, cus.id, [(item.id, "1", "carton")])
    assert (await _dock_put(client, a, truck, "d1")).status_code == 200
    body = assert_problem(await _dock_put(client, b, truck, "d1"), 409, "dock.taken")
    assert body["dock_id"] == "d1"
    assert UUID(body["location_id"])


async def test_dock_unknown(client: httpx.AsyncClient) -> None:
    assert (await client.patch(CAPS, json={"on": ["locations"]}, headers=key())).status_code == 200
    rows = (await client.get("/api/v1/locations")).json()["items"]
    wh = next(r["id"] for r in rows if r["is_default"])
    layout = {"width": "40", "depth": "24", "docks": [{"id": "d1", "label": "1", "x": "6"}]}
    r = await client.put(
        f"/api/v1/warehouses/{wh}/layout", json={"version": 0, "plan": layout}, headers=key()
    )
    assert r.status_code == 200, r.text
    truck = await make_vehicle(client)
    item = await make_item(client)
    cus = await make_customer(client)
    doc = await make_shipment(client, cus.id, [(item.id, "1", "carton")])
    body = assert_problem(await _dock_put(client, doc, truck, "d9"), 422, "dock.unknown")
    assert body["detail"] == "d9"


async def test_document_kind_mismatch(client: httpx.AsyncClient) -> None:
    truck = await make_vehicle(client)
    _, receipt = await _draft(client)
    r = await _dock_put(client, receipt, truck, "d1")
    assert assert_problem(r, 422, "document.kind_mismatch")["detail"] == "receipt"
