"""`POST /admin/idempotency/purge` and key expiry (spec §4.4 TTL 48 h, §6.6)."""

from __future__ import annotations

from collections.abc import Callable
from datetime import timedelta
from uuid import UUID

import httpx
import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from app.modules.idempotency.service import IdempotencyService
from app.platform.clock import set_clock
from app.platform.db import UnitOfWork
from app.platform.ids import uuid7
from tests.conftest import FROZEN_T0, ClientFactory, key
from tests.helpers import admin_id, fetch

RULES = "/api/v1/tenant/rules"
PURGE = "/api/v1/admin/idempotency/purge"

UowFactory = Callable[[UUID | None], UnitOfWork]


async def _execute(engine: AsyncEngine, sql: str, **params: object) -> None:
    async with engine.begin() as conn:
        await conn.execute(text(sql), params)


async def _count(engine: AsyncEngine) -> int:
    n = (await fetch(engine, "SELECT count(*) AS n FROM idempotency"))[0]["n"]
    assert isinstance(n, int)
    return n


async def test_purge_deletes_only_rows_older_than_ttl(
    client: httpx.AsyncClient, migrator_engine: AsyncEngine
) -> None:
    await client.patch(RULES, json={"vat_rate": "17"}, headers=key())
    await client.patch(RULES, json={"vat_rate": "18"}, headers=key())
    await _execute(
        migrator_engine,
        "UPDATE idempotency SET created_at = now() - interval '49 hours'"
        " WHERE key = (SELECT key FROM idempotency ORDER BY created_at LIMIT 1)",
    )
    r = await client.post(PURGE)
    assert (r.status_code, r.json()) == (200, {"deleted": 1})
    assert await _count(migrator_engine) == 1


async def test_purge_is_not_keyed_and_honours_ttl_setting(
    client_factory: ClientFactory, migrator_engine: AsyncEngine
) -> None:
    short = client_factory(idempotency_ttl_hours=1)
    await short.patch(RULES, json={"vat_rate": "17"}, headers=key())
    await _execute(
        migrator_engine, "UPDATE idempotency SET created_at = now() - interval '2 hours'"
    )
    r = await short.post(PURGE)  # no Idempotency-Key: not 428
    assert (r.status_code, r.json()) == (200, {"deleted": 1})
    assert await _count(migrator_engine) == 0


async def test_purge_is_tenant_scoped(
    client: httpx.AsyncClient,
    second_tenant_client: httpx.AsyncClient,
    migrator_engine: AsyncEngine,
) -> None:
    await client.patch(RULES, json={"vat_rate": "17"}, headers=key())
    await _execute(
        migrator_engine, "UPDATE idempotency SET created_at = now() - interval '49 hours'"
    )
    r = await second_tenant_client.post(PURGE)
    assert (r.status_code, r.json()) == (200, {"deleted": 0})
    assert await _count(migrator_engine) == 1


async def test_stale_in_flight_claim_expires_after_ttl(
    client: httpx.AsyncClient, migrator_engine: AsyncEngine
) -> None:
    """A claim left behind by a crashed process blocks with 409 until the TTL passes."""
    k = uuid7()
    tenant_id = (await fetch(migrator_engine, "SELECT tenant_id_by_slug('pplus') AS t"))[0]["t"]
    await _execute(
        migrator_engine,
        "INSERT INTO idempotency (tenant_id, user_id, key, request_hash, created_at)"
        " VALUES (:t, :u, :k, '\\x00', :at)",
        t=tenant_id,
        u=await admin_id(migrator_engine),
        k=k,
        at=FROZEN_T0,
    )
    hdr = {"Idempotency-Key": str(k)}
    try:
        set_clock(lambda: FROZEN_T0 + timedelta(hours=47))
        r = await client.patch(RULES, json={"vat_rate": "17"}, headers=hdr)
        assert r.status_code == 409, r.text
        set_clock(lambda: FROZEN_T0 + timedelta(hours=48, seconds=1))
        r = await client.patch(RULES, json={"vat_rate": "17"}, headers=hdr)
        assert r.status_code == 200, r.text
        assert "Idempotency-Replayed" not in r.headers
    finally:
        set_clock(None)
    rows = await fetch(migrator_engine, "SELECT completed_at FROM idempotency WHERE key = :k", k=k)
    assert len(rows) == 1
    assert rows[0]["completed_at"] is not None


async def test_expired_completed_key_runs_afresh(
    client: httpx.AsyncClient, migrator_engine: AsyncEngine
) -> None:
    k = key()
    try:
        set_clock(lambda: FROZEN_T0)
        assert (await client.patch(RULES, json={"vat_rate": "17"}, headers=k)).status_code == 200
        replay = await client.patch(RULES, json={"vat_rate": "18"}, headers=k)
        assert replay.status_code == 422  # same key, other body, within the TTL
        set_clock(lambda: FROZEN_T0 + timedelta(hours=49))
        r = await client.patch(RULES, json={"vat_rate": "18"}, headers=k)
        assert r.status_code == 200, r.text
        assert r.json()["vat_rate"] == "18"
    finally:
        set_clock(None)
    assert await _count(migrator_engine) == 1


async def test_complete_without_claim_raises(
    migrator_engine: AsyncEngine, uow_factory: UowFactory
) -> None:
    make = uow_factory
    tenant_id = (await fetch(migrator_engine, "SELECT tenant_id_by_slug('pplus') AS t"))[0]["t"]
    assert isinstance(tenant_id, UUID)
    with pytest.raises(RuntimeError, match="idempotency"):
        async with make(tenant_id) as uow:
            await IdempotencyService.complete(
                uow,
                user_id=await admin_id(migrator_engine),
                key=uuid7(),
                status=200,
                body=None,
                headers={},
            )


async def test_complete_twice_raises(migrator_engine: AsyncEngine, uow_factory: UowFactory) -> None:
    make = uow_factory
    tenant_id = (await fetch(migrator_engine, "SELECT tenant_id_by_slug('pplus') AS t"))[0]["t"]
    user_id = await admin_id(migrator_engine)
    k = uuid7()
    async with make(tenant_id) as uow:
        await IdempotencyService.claim(
            uow, user_id=user_id, key=k, request_hash=b"\x01", ttl_hours=48
        )
        await IdempotencyService.complete(
            uow, user_id=user_id, key=k, status=200, body=None, headers={}
        )
    with pytest.raises(RuntimeError, match="idempotency"):
        async with make(tenant_id) as uow:
            await IdempotencyService.complete(
                uow, user_id=user_id, key=k, status=201, body=None, headers={}
            )
    rows = await fetch(migrator_engine, "SELECT response_status FROM idempotency")
    assert rows == [{"response_status": 200}]
