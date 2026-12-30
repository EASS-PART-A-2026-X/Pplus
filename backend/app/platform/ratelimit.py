"""Postgres token-bucket rate limiter (design 03-backend §9; no Redis).

A bucket holds up to `capacity` tokens and refills continuously at `refill_per_second`; a
request costs one token. The arithmetic is `Decimal` only. `consume` runs in its own short
transaction on a session of its own and commits it, so a request that later fails (a `401`
login whose unit of work rolls back) has still spent its token.
"""

from __future__ import annotations

import math
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from datetime import datetime, timedelta
from decimal import ROUND_CEILING, Decimal
from typing import TYPE_CHECKING

from fastapi import Request, Response
from sqlalchemy import DateTime, Numeric, Text, delete, select, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Mapped, mapped_column

from app.platform.clock import utcnow
from app.platform.errors import AppError
from app.platform.orm import Base

if TYPE_CHECKING:
    from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

    from app.platform.settings import Settings

LIMIT_HEADER = "X-RateLimit-Limit"
REMAINING_HEADER = "X-RateLimit-Remaining"
RETRY_AFTER_HEADER = "Retry-After"
_MICROSECONDS = Decimal(1_000_000)
_SECONDS_PER_DAY = 86_400
_EXPIRY_GRACE_SECONDS = 60


class RateLimitBucket(Base):
    """Infrastructure table (migration 0016): no tenant, no RLS."""

    __tablename__ = "rate_limit_bucket"

    bucket_key: Mapped[str] = mapped_column(Text, primary_key=True)
    tokens: Mapped[Decimal] = mapped_column(Numeric(12, 4))
    refilled_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), index=True)


@dataclass(frozen=True)
class RateLimitDecision:
    allowed: bool
    remaining: int
    retry_after_seconds: int
    limit: int


@dataclass(frozen=True)
class BucketState:
    allowed: bool
    tokens: Decimal
    retry_after_seconds: int
    expires_at: datetime


def _seconds(delta: timedelta) -> Decimal:
    """Exact seconds of `delta` as a Decimal (`total_seconds()` is a float)."""
    whole = delta.days * _SECONDS_PER_DAY + delta.seconds
    return Decimal(whole) + Decimal(delta.microseconds) / _MICROSECONDS


def _ceil_seconds(value: Decimal) -> int:
    return int(value.to_integral_value(rounding=ROUND_CEILING))


def compute_bucket(
    *,
    tokens: Decimal,
    refilled_at: datetime,
    now: datetime,
    capacity: Decimal,
    refill_per_second: Decimal,
    cost: Decimal,
) -> BucketState:
    """Refill the bucket up to `now`, then try to take `cost` tokens. Pure.

    A denied request takes nothing; `retry_after_seconds` (>= 1) is the whole seconds until
    the bucket holds `cost` again. `expires_at` is when the resulting bucket is full again
    (plus a minute), after which the row may be purged.
    """
    elapsed = max(_seconds(now - refilled_at), Decimal(0))
    available = min(capacity, tokens + elapsed * refill_per_second)
    allowed = available >= cost
    left = available - cost if allowed else available
    retry_after = 0 if allowed else max(1, _ceil_seconds((cost - left) / refill_per_second))
    full_in = _ceil_seconds((capacity - left) / refill_per_second) + _EXPIRY_GRACE_SECONDS
    return BucketState(allowed, left, retry_after, now + timedelta(seconds=full_in))


async def consume(
    session: AsyncSession,
    *,
    key: str,
    capacity: Decimal,
    refill_per_second: Decimal,
    now: datetime,
    cost: Decimal = Decimal(1),
) -> RateLimitDecision:
    """Take `cost` tokens from bucket `key`; the transaction is committed before returning.

    Pass a session that is not in use by anything else. The row is created full on first
    sight, then locked (`FOR UPDATE`) so concurrent workers take their tokens one by one.
    """
    await session.execute(
        insert(RateLimitBucket)
        .values(bucket_key=key, tokens=capacity, refilled_at=now, expires_at=now)
        .on_conflict_do_nothing(index_elements=["bucket_key"])
    )
    row = (
        await session.execute(
            select(RateLimitBucket).where(RateLimitBucket.bucket_key == key).with_for_update()
        )
    ).scalar_one()
    state = compute_bucket(
        tokens=row.tokens,
        refilled_at=row.refilled_at,
        now=now,
        capacity=capacity,
        refill_per_second=refill_per_second,
        cost=cost,
    )
    # Never move `refilled_at` backwards (a worker whose clock lags): tokens stay consistent.
    refilled_at = max(now, row.refilled_at)
    await session.execute(
        update(RateLimitBucket)
        .where(RateLimitBucket.bucket_key == key)
        .values(tokens=state.tokens, refilled_at=refilled_at, expires_at=state.expires_at)
    )
    await session.commit()
    return RateLimitDecision(
        allowed=state.allowed,
        remaining=max(0, math.floor(state.tokens)),
        retry_after_seconds=state.retry_after_seconds,
        limit=int(capacity),
    )


async def purge_expired(session: AsyncSession, now: datetime) -> int:
    """Delete buckets whose `expires_at` is before `now`; returns the number deleted."""
    result = await session.execute(delete(RateLimitBucket).where(RateLimitBucket.expires_at < now))
    await session.commit()
    return int(getattr(result, "rowcount", 0) or 0)


def client_ip(request: Request) -> str:
    """The peer address. Behind a proxy, uvicorn `--proxy-headers` has already replaced it with
    the client taken from `X-Forwarded-For`; the header itself is never read here."""
    client = request.client
    return client.host if client else "unknown"


KeyBuilder = Callable[[Request], Awaitable[str]]


async def ip_key(request: Request) -> str:
    return f"ip:{client_ip(request)}"


def require_rate_limit(
    scope: str,
    *,
    capacity_attr: str,
    key_builder: KeyBuilder = ip_key,
    window_seconds: int = 60,
) -> Callable[[Request, Response], Awaitable[None]]:
    """Route dependency: `capacity_attr` (a Settings int) requests per `window_seconds` per key.

    Does nothing unless `RATE_LIMIT_ENABLED`. Allowed requests get `X-RateLimit-Limit` and
    `X-RateLimit-Remaining`; a refused one is `429 rate_limit.exceeded` with `Retry-After`.
    """

    async def _dependency(request: Request, response: Response) -> None:
        settings: Settings = request.app.state.settings
        if not settings.rate_limit_enabled:
            return
        capacity = int(getattr(settings, capacity_attr))
        sessions: async_sessionmaker[AsyncSession] = request.app.state.sessions
        key = f"{scope}:{await key_builder(request)}"
        async with sessions() as session:
            decision = await consume(
                session,
                key=key,
                capacity=Decimal(capacity),
                refill_per_second=Decimal(capacity) / Decimal(window_seconds),
                now=utcnow(),
            )
        headers = {LIMIT_HEADER: str(decision.limit), REMAINING_HEADER: str(decision.remaining)}
        if decision.allowed:
            response.headers.update(headers)
            return
        raise AppError(
            "rate_limit.exceeded",
            429,
            headers={**headers, RETRY_AFTER_HEADER: str(decision.retry_after_seconds)},
        )

    return _dependency
