"""Idempotency dependency end to end (spec §4.4, §7.5 test 6, plan D4).

Uses a test-only keyed probe route; the real keyed routes re-run the scenario later
(PATCH /tenant/rules in Task 1.6, POST /receipts in Phase 4).
"""

from __future__ import annotations

import asyncio
from collections.abc import Callable
from dataclasses import dataclass, field
from decimal import Decimal
from uuid import UUID

import httpx
import pytest
import structlog
from fastapi import APIRouter
from fastapi.responses import Response
from pydantic import BaseModel, ConfigDict
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from app.api.deps import ActorDep, IdempotencyDep, UowDep
from app.modules.audit.service import AuditAction, AuditEntity, AuditService, diff
from app.modules.outbox.events import ItemUpdated
from app.modules.outbox.service import OutboxService
from app.platform.db import UnitOfWork
from app.platform.errors import Unprocessable
from app.platform.ids import uuid7
from tests.conftest import SECOND_USER_EMAIL, ClientFactory, key

PROBE_PATH = "/api/v1/_idem_probe"
HOLD_TIMEOUT_S = 10.0


@dataclass
class Hold:
    """Parks a probe request inside its handler, i.e. after its key claim has committed."""

    entered: asyncio.Event = field(default_factory=asyncio.Event)
    release: asyncio.Event = field(default_factory=asyncio.Event)


HOLDS: dict[UUID, Hold] = {}  # by Idempotency-Key; a test registers one before sending

probe = APIRouter(prefix=PROBE_PATH)


class ProbeIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    value: Decimal
    fail: bool = False


class ProbeOut(BaseModel):
    model_config = ConfigDict(extra="forbid")

    id: UUID
    value: Decimal


@probe.patch("")
async def keyed_probe(
    data: ProbeIn, idem: IdempotencyDep, uow: UowDep, actor: ActorDep
) -> Response:
    entity_id = uuid7()
    await AuditService.record(
        uow,
        entity=AuditEntity.tenant,
        entity_id=entity_id,
        action=AuditAction.rules,
        diff=diff({"value": None}, {"value": data.value}),
        actor=actor,
    )
    await OutboxService.emit(uow, ItemUpdated(item_id=entity_id, fields=["value"]))
    hold = HOLDS.get(idem.key)
    if hold is not None:
        hold.entered.set()
        await asyncio.wait_for(hold.release.wait(), HOLD_TIMEOUT_S)
    if data.fail:
        raise Unprocessable("validation.failed")
    out = ProbeOut(id=entity_id, value=data.value)
    return await idem.respond(
        uow, out, status_code=201, headers={"Location": f"{PROBE_PATH}/{entity_id}"}
    )


@probe.delete("")
async def keyed_no_content(idem: IdempotencyDep, uow: UowDep) -> Response:
    return await idem.respond(uow, None, status_code=204)


@probe.post("/forgetful")
async def keyed_without_respond(idem: IdempotencyDep) -> dict[str, str]:
    return {"key": str(idem.key)}


@pytest.fixture
def extra_routers() -> list[APIRouter]:
    return [probe]


UowFactory = Callable[[UUID | None], UnitOfWork]


async def _tenant_id(app_engine: AsyncEngine) -> UUID:
    async with app_engine.connect() as c:
        tid = (await c.execute(text("SELECT tenant_id_by_slug('pplus')"))).scalar_one()
    assert isinstance(tid, UUID)
    return tid


async def _scalar(
    app_engine: AsyncEngine, uow_factory: UowFactory, sql: str, **params: object
) -> object:
    async with uow_factory(await _tenant_id(app_engine)) as uow:
        return (await uow.session.execute(text(sql), params)).scalar_one()


async def _audit_count(app_engine: AsyncEngine, uow_factory: UowFactory) -> object:
    return await _scalar(
        app_engine,
        uow_factory,
        "SELECT count(*) FROM audit_log WHERE entity = 'tenant' AND action = 'rules'",
    )


async def _idem_rows(app_engine: AsyncEngine, uow_factory: UowFactory) -> object:
    return await _scalar(app_engine, uow_factory, "SELECT count(*) FROM idempotency")


def _hdr(k: str) -> dict[str, str]:
    return {"Idempotency-Key": k}


async def test_same_key_same_body_replays(
    client: httpx.AsyncClient, app_engine: AsyncEngine, uow_factory: UowFactory
) -> None:
    k = str(uuid7())
    body = {"value": "17"}
    r1 = await client.patch(PROBE_PATH, json=body, headers=_hdr(k))
    r2 = await client.patch(PROBE_PATH, json={"value": "17"}, headers=_hdr(k))
    assert r1.status_code == 201
    assert "Idempotency-Replayed" not in r1.headers
    assert r2.status_code == r1.status_code
    assert r2.json() == r1.json()
    assert r2.headers["Idempotency-Replayed"] == "true"
    assert r2.headers["Location"] == r1.headers["Location"] == f"{PROBE_PATH}/{r1.json()['id']}"
    assert r2.headers["content-type"] == "application/json"
    assert await _audit_count(app_engine, uow_factory) == 1  # exactly one effect
    outbox = await _scalar(app_engine, uow_factory, "SELECT count(*) FROM outbox")
    assert outbox == 1


async def test_replay_matches_on_canonical_json(client: httpx.AsyncClient) -> None:
    k = str(uuid7())
    r1 = await client.patch(PROBE_PATH, content=b'{"value":"1","fail":false}', headers={
        **_hdr(k), "content-type": "application/json"})  # fmt: skip
    r2 = await client.patch(PROBE_PATH, content=b'{ "fail": false, "value": "1" }', headers={
        **_hdr(k), "content-type": "application/json"})  # fmt: skip
    assert r1.status_code == 201
    assert r2.headers["Idempotency-Replayed"] == "true"


async def test_audit_row_carries_actor(
    client: httpx.AsyncClient, app_engine: AsyncEngine, uow_factory: UowFactory
) -> None:
    rid = str(uuid7())
    r = await client.patch(
        PROBE_PATH, json={"value": "2.50"}, headers={**_hdr(str(uuid7())), "X-Request-Id": rid}
    )
    assert r.status_code == 201
    async with uow_factory(await _tenant_id(app_engine)) as uow:
        row = (
            await uow.session.execute(
                text(
                    "SELECT a.entity_id, a.diff, a.request_id, u.email FROM audit_log a"
                    ' JOIN "user" u ON u.id = a.user_id'
                )
            )
        ).one()
        payload = (await uow.session.execute(text("SELECT payload FROM outbox"))).scalar_one()
        event = (await uow.session.execute(text("SELECT event_type FROM outbox"))).scalar_one()
    assert str(row.entity_id) == r.json()["id"]
    assert row.diff == {"value": {"from": None, "to": "2.50"}}
    assert row.request_id == rid
    assert row.email == "admin@pplus.local"
    assert event == "item.updated"
    assert payload == {"item_id": r.json()["id"], "fields": ["value"]}


async def test_same_key_different_body_is_mismatch(
    client: httpx.AsyncClient, app_engine: AsyncEngine, uow_factory: UowFactory
) -> None:
    k = str(uuid7())
    assert (await client.patch(PROBE_PATH, json={"value": "1"}, headers=_hdr(k))).status_code == 201
    r = await client.patch(PROBE_PATH, json={"value": "2"}, headers=_hdr(k))
    assert r.status_code == 422
    assert r.json()["code"] == "idempotency.mismatch"
    assert "Idempotency-Replayed" not in r.headers
    assert await _audit_count(app_engine, uow_factory) == 1


async def test_same_key_other_path_is_mismatch(client: httpx.AsyncClient) -> None:
    k = str(uuid7())
    assert (await client.delete(PROBE_PATH, headers=_hdr(k))).status_code == 204
    r = await client.post(f"{PROBE_PATH}/forgetful", headers=_hdr(k))
    assert r.status_code == 422
    assert r.json()["code"] == "idempotency.mismatch"


@pytest.mark.parametrize(
    "headers", [{}, {"Idempotency-Key": "not-a-uuid"}, {"Idempotency-Key": ""}]
)
async def test_missing_key_is_428(
    client: httpx.AsyncClient,
    app_engine: AsyncEngine,
    uow_factory: UowFactory,
    headers: dict[str, str],
) -> None:
    r = await client.patch(PROBE_PATH, json={"value": "1"}, headers=headers)
    assert r.status_code == 428
    assert r.headers["content-type"] == "application/problem+json"
    assert r.json()["code"] == "idempotency.required"
    assert await _audit_count(app_engine, uow_factory) == 0
    assert await _idem_rows(app_engine, uow_factory) == 0


async def test_failed_request_releases_key(
    client: httpx.AsyncClient, app_engine: AsyncEngine, uow_factory: UowFactory
) -> None:
    k = str(uuid7())
    r = await client.patch(PROBE_PATH, json={"value": "abc"}, headers=_hdr(k))
    assert r.status_code == 422
    assert r.json()["code"] == "validation.failed"
    assert await _idem_rows(app_engine, uow_factory) == 0
    r = await client.patch(PROBE_PATH, json={"value": "1"}, headers=_hdr(k))
    assert r.status_code == 201
    assert "Idempotency-Replayed" not in r.headers


async def test_handler_error_rolls_back_and_releases_key(
    client: httpx.AsyncClient, app_engine: AsyncEngine, uow_factory: UowFactory
) -> None:
    k = str(uuid7())
    r = await client.patch(PROBE_PATH, json={"value": "1", "fail": True}, headers=_hdr(k))
    assert r.status_code == 422
    assert await _audit_count(app_engine, uow_factory) == 0  # handler transaction rolled back
    assert await _idem_rows(app_engine, uow_factory) == 0  # claim released
    r = await client.patch(PROBE_PATH, json={"value": "1"}, headers=_hdr(k))
    assert r.status_code == 201
    assert await _audit_count(app_engine, uow_factory) == 1


async def test_malformed_body_on_keyed_route(
    client: httpx.AsyncClient, app_engine: AsyncEngine, uow_factory: UowFactory
) -> None:
    k = str(uuid7())
    r = await client.patch(
        PROBE_PATH, content=b"{not json", headers={**_hdr(k), "content-type": "application/json"}
    )
    assert r.status_code == 400
    assert r.json()["code"] == "request.malformed"
    assert await _idem_rows(app_engine, uow_factory) == 0
    r = await client.patch(PROBE_PATH, json={"value": "1"}, headers=_hdr(k))
    assert r.status_code == 201


async def test_non_json_body_without_json_content_type_is_400(
    client: httpx.AsyncClient, app_engine: AsyncEngine, uow_factory: UowFactory
) -> None:
    k = str(uuid7())
    r = await client.patch(
        PROBE_PATH, content=b"value=1", headers={**_hdr(k), "content-type": "text/plain"}
    )
    assert r.status_code == 400
    assert r.json()["code"] == "request.malformed"
    assert await _idem_rows(app_engine, uow_factory) == 0


async def test_in_flight_duplicate_gets_409(
    client: httpx.AsyncClient, app_engine: AsyncEngine, uow_factory: UowFactory
) -> None:
    k = uuid7()
    tenant_id = await _tenant_id(app_engine)
    async with uow_factory(tenant_id) as uow:
        user_id = (
            await uow.session.execute(
                text("SELECT id FROM \"user\" WHERE email = 'admin@pplus.local'")
            )
        ).scalar_one()
        await uow.session.execute(
            text(
                "INSERT INTO idempotency (tenant_id, user_id, key, request_hash, created_at)"
                " VALUES (:t, :u, :k, '\\x00', now())"
            ),
            {"t": tenant_id, "u": user_id, "k": k},
        )
    r = await client.patch(PROBE_PATH, json={"value": "1"}, headers=_hdr(str(k)))
    assert r.status_code == 409
    assert r.json()["code"] == "idempotency.in_progress"
    assert await _audit_count(app_engine, uow_factory) == 0
    assert await _idem_rows(app_engine, uow_factory) == 1  # the other request's claim stays


async def test_concurrent_duplicates_run_once(
    client: httpx.AsyncClient, app_engine: AsyncEngine, uow_factory: UowFactory
) -> None:
    k = uuid7()
    body = {"value": "1"}
    hold = HOLDS[k] = Hold()
    first = asyncio.create_task(client.patch(PROBE_PATH, json=body, headers=_hdr(str(k))))
    try:
        # Wait for the event, not for a fixed time: the handler runs only after the claim
        # committed, and the first request on a fresh app (cold pool) can take > 0.5 s.
        await asyncio.wait_for(hold.entered.wait(), HOLD_TIMEOUT_S)
        second = await client.patch(PROBE_PATH, json=body, headers=_hdr(str(k)))
    finally:
        hold.release.set()  # also on failure: never leave the first request parked
        HOLDS.pop(k, None)
        await asyncio.wait({first}, timeout=HOLD_TIMEOUT_S)
    r1 = first.result()
    assert r1.status_code == 201
    assert second.status_code == 409
    assert second.json()["code"] == "idempotency.in_progress"
    assert await _audit_count(app_engine, uow_factory) == 1


async def test_key_scope_is_per_user(
    client: httpx.AsyncClient,
    second_user_client: httpx.AsyncClient,
    app_engine: AsyncEngine,
    uow_factory: UowFactory,
) -> None:
    k = str(uuid7())
    r1 = await client.patch(PROBE_PATH, json={"value": "1"}, headers=_hdr(k))
    r2 = await second_user_client.patch(PROBE_PATH, json={"value": "2"}, headers=_hdr(k))
    assert r1.status_code == r2.status_code == 201
    assert "Idempotency-Replayed" not in r2.headers
    assert r2.json()["id"] != r1.json()["id"]
    assert await _audit_count(app_engine, uow_factory) == 2
    emails = await _scalar(
        app_engine,
        uow_factory,
        "SELECT string_agg(u.email, ',' ORDER BY u.email) FROM idempotency i"
        ' JOIN "user" u ON u.id = i.user_id WHERE i.completed_at IS NOT NULL',
    )
    assert emails == f"admin@pplus.local,{SECOND_USER_EMAIL}"


async def test_no_content_response_replays(client: httpx.AsyncClient) -> None:
    k = str(uuid7())
    r1 = await client.delete(PROBE_PATH, headers=_hdr(k))
    r2 = await client.delete(PROBE_PATH, headers=_hdr(k))
    assert r1.status_code == r2.status_code == 204
    assert r2.content == b""
    assert r2.headers["Idempotency-Replayed"] == "true"


async def test_route_that_never_responds_keeps_its_claim(
    client: httpx.AsyncClient, app_engine: AsyncEngine, uow_factory: UowFactory
) -> None:
    """The handler's transaction committed: releasing the key would let a retry re-run the
    effect, so the in-flight claim stays (409 for retries until the TTL expires)."""
    k = str(uuid7())
    with structlog.testing.capture_logs() as logs:
        r = await client.post(f"{PROBE_PATH}/forgetful", headers=_hdr(k))
    assert r.status_code == 200
    errors = [e for e in logs if e["event"] == "idempotency_not_responded"]
    assert [(e["log_level"], e["route"], e["key"]) for e in errors] == [
        ("error", f"{PROBE_PATH}/forgetful", k)
    ]
    assert await _idem_rows(app_engine, uow_factory) == 1
    retry = await client.post(f"{PROBE_PATH}/forgetful", headers=_hdr(k))
    assert retry.status_code == 409
    assert retry.json()["code"] == "idempotency.in_progress"


async def test_forty_concurrent_keyed_requests_on_the_default_pool_all_succeed(
    client_factory: ClientFactory,
) -> None:
    """The claim shares the request's connection: 40 > 5 + 10 requests must not starve the pool."""
    client = client_factory(db_pool_size=5, db_max_overflow=10)
    base = "/api/v1/assistant/conversations"
    responses = await asyncio.wait_for(
        asyncio.gather(*(client.post(base, headers=key()) for _ in range(40))), timeout=60
    )
    assert [r.status_code for r in responses] == [201] * 40
    assert len({r.json()["id"] for r in responses}) == 40


async def test_concurrent_same_key_creates_one_conversation_and_the_rest_get_409_or_replay(
    client_factory: ClientFactory, migrator_engine: AsyncEngine
) -> None:
    client = client_factory(db_pool_size=5, db_max_overflow=10)
    headers = key()
    responses = await asyncio.gather(
        *(client.post("/api/v1/assistant/conversations", headers=headers) for _ in range(12))
    )
    codes = sorted(r.status_code for r in responses)
    assert set(codes) <= {201, 409}
    # A duplicate that arrives after the commit replays the stored 201, so only the 201s that
    # are not replays count as creations.
    created = [r for r in responses if r.status_code == 201]
    assert len([r for r in created if "Idempotency-Replayed" not in r.headers]) == 1
    assert len({r.json()["id"] for r in created}) == 1
    rows = await migrator_engine.connect()
    try:
        count = (
            await rows.execute(text("SELECT count(*) FROM assistant_conversation"))
        ).scalar_one()
    finally:
        await rows.close()
    assert count == 1
    replay = await client.post("/api/v1/assistant/conversations", headers=headers)
    assert replay.status_code == 201
    assert replay.headers["Idempotency-Replayed"] == "true"
