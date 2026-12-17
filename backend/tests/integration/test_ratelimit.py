"""Postgres token-bucket limiter: 429 + Retry-After, failed logins still count, atomicity."""

from __future__ import annotations

import asyncio
from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from uuid import UUID

import httpx
import pytest
from fastapi import APIRouter, Depends
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine, async_sessionmaker

from app.platform.db import UnitOfWork
from app.platform.ratelimit import consume, purge_expired, require_rate_limit
from tests.conftest import ClientFactory
from tests.helpers import assert_problem
from tests.integration.auth_support import ADMIN, PASSWORD, set_password, tenant_id_of

LOGIN = "/api/v1/auth/login"
NOW = datetime(2026, 12, 1, 8, 0, tzinfo=UTC)
RATE = Decimal(1) / Decimal(60)
UowFactory = Callable[[UUID | None], UnitOfWork]


def _bad(email: str = "nobody@pplus.local") -> dict[str, str]:
    return {"email": email, "password": "wrong password"}


async def test_burst_over_the_limit_is_429_with_retry_after(client_factory: ClientFactory) -> None:
    c = client_factory(rate_limit_enabled=True, rate_limit_auth_per_minute=3)
    for _ in range(3):
        r = await c.post(LOGIN, json=_bad())
        assert r.status_code == 401
    r = await c.post(LOGIN, json=_bad())
    assert_problem(r, 429, "rate_limit.exceeded")
    assert int(r.headers["Retry-After"]) >= 1
    assert r.headers["X-RateLimit-Limit"] == "3"
    assert r.headers["X-RateLimit-Remaining"] == "0"


@pytest.fixture
def extra_routers() -> list[APIRouter]:
    router = APIRouter()
    limit = require_rate_limit("probe", capacity_attr="rate_limit_auth_per_minute")

    @router.get("/api/v1/_test/limited", dependencies=[Depends(limit)])
    async def limited() -> dict[str, bool]:
        return {"ok": True}

    return [router]


async def test_allowed_requests_carry_the_limit_headers(client_factory: ClientFactory) -> None:
    c = client_factory(rate_limit_enabled=True, rate_limit_auth_per_minute=3)
    r = await c.get("/api/v1/_test/limited")
    assert r.status_code == 200
    assert r.headers["X-RateLimit-Limit"] == "3"
    assert r.headers["X-RateLimit-Remaining"] == "2"


async def test_failed_logins_still_consume_tokens(
    client_factory: ClientFactory, app_engine: AsyncEngine
) -> None:
    c = client_factory(rate_limit_enabled=True, rate_limit_auth_per_minute=2)
    assert (await c.post(LOGIN, json=_bad())).status_code == 401
    assert (await c.post(LOGIN, json=_bad())).status_code == 401
    async with app_engine.connect() as conn:
        tokens = (await conn.execute(text("SELECT tokens FROM rate_limit_bucket"))).scalar_one()
    assert tokens < 1
    assert (await c.post(LOGIN, json=_bad())).status_code == 429


async def test_successful_login_is_limited_too(
    client_factory: ClientFactory, app_engine: AsyncEngine, uow_factory: UowFactory
) -> None:
    await set_password(uow_factory, await tenant_id_of(app_engine))
    c = client_factory(auth_mode="session", rate_limit_enabled=True, rate_limit_auth_per_minute=1)
    good = {"email": ADMIN, "password": PASSWORD}
    assert (await c.post(LOGIN, json=good)).status_code == 200
    assert (await c.post(LOGIN, json=good)).status_code == 429


async def test_disabled_by_default_in_tests(client_factory: ClientFactory) -> None:
    c = client_factory(rate_limit_auth_per_minute=1)
    for _ in range(3):
        r = await c.post(LOGIN, json=_bad())
        assert r.status_code == 401
        assert "X-RateLimit-Limit" not in r.headers


async def test_assistant_turns_are_limited_per_user(
    client_factory: ClientFactory, second_user_client: httpx.AsyncClient
) -> None:
    del second_user_client  # creates the second user in the seeded tenant
    one = client_factory(rate_limit_enabled=True, rate_limit_assistant_per_minute=1)
    other = client_factory(
        rate_limit_enabled=True,
        rate_limit_assistant_per_minute=1,
        dev_user_email="second@pplus.local",
    )
    cid = "00000000-0000-0000-0000-000000000001"
    url = f"/api/v1/assistant/conversations/{cid}/messages"
    body = {"content": "hi"}
    first = await one.post(url, json=body, headers={"Idempotency-Key": str(NOW.timestamp())})
    assert first.status_code != 429
    again = await one.post(url, json=body, headers={"Idempotency-Key": str(NOW.timestamp())})
    assert_problem(again, 429, "rate_limit.exceeded")
    assert (await other.post(url, json=body)).status_code != 429


async def test_separate_keys_do_not_interfere(app_engine: AsyncEngine) -> None:
    sessions = async_sessionmaker(app_engine, expire_on_commit=False)
    for _ in range(2):
        async with sessions() as s:
            a = await consume(s, key="k:a", capacity=Decimal(2), refill_per_second=RATE, now=NOW)
    async with sessions() as s:
        denied = await consume(s, key="k:a", capacity=Decimal(2), refill_per_second=RATE, now=NOW)
    async with sessions() as s:
        b = await consume(s, key="k:b", capacity=Decimal(2), refill_per_second=RATE, now=NOW)
    assert a.allowed
    assert not denied.allowed
    assert denied.retry_after_seconds == 60
    assert b.allowed
    assert b.remaining == 1


async def test_refill_after_waiting(app_engine: AsyncEngine) -> None:
    sessions = async_sessionmaker(app_engine, expire_on_commit=False)
    async with sessions() as s:
        await consume(s, key="k:w", capacity=Decimal(1), refill_per_second=RATE, now=NOW)
    async with sessions() as s:
        early = await consume(
            s,
            key="k:w",
            capacity=Decimal(1),
            refill_per_second=RATE,
            now=NOW + timedelta(seconds=30),
        )
    async with sessions() as s:
        later = await consume(
            s,
            key="k:w",
            capacity=Decimal(1),
            refill_per_second=RATE,
            now=NOW + timedelta(seconds=61),
        )
    assert not early.allowed
    assert early.retry_after_seconds == 30
    assert later.allowed


async def test_concurrent_burst_is_atomic(app_engine: AsyncEngine) -> None:
    sessions = async_sessionmaker(app_engine, expire_on_commit=False)

    async def hit() -> bool:
        async with sessions() as s:
            d = await consume(s, key="k:c", capacity=Decimal(5), refill_per_second=RATE, now=NOW)
        return d.allowed

    results = await asyncio.gather(*(hit() for _ in range(20)))
    assert sum(results) == 5


async def test_purge_expired_removes_only_stale_buckets(app_engine: AsyncEngine) -> None:
    sessions = async_sessionmaker(app_engine, expire_on_commit=False)
    async with sessions() as s:
        await consume(s, key="k:old", capacity=Decimal(1), refill_per_second=RATE, now=NOW)
    async with sessions() as s:
        await consume(
            s,
            key="k:new",
            capacity=Decimal(1),
            refill_per_second=RATE,
            now=NOW + timedelta(hours=2),
        )
    async with sessions() as s:
        deleted = await purge_expired(s, NOW + timedelta(hours=1))
    assert deleted == 1
    async with app_engine.connect() as conn:
        keys = (
            (await conn.execute(text("SELECT bucket_key FROM rate_limit_bucket"))).scalars().all()
        )
    assert list(keys) == ["k:new"]
