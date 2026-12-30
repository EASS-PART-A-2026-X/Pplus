from __future__ import annotations

import ast
import inspect
from datetime import UTC, datetime, timedelta
from decimal import Decimal

import pytest

from app.platform import ratelimit
from app.platform.ratelimit import compute_bucket
from app.platform.settings import Settings

T0 = datetime(2026, 12, 1, 8, 0, tzinfo=UTC)
CAP = Decimal(10)
RATE = Decimal(10) / Decimal(60)


def bucket(tokens: str, *, after: int = 0, cost: str = "1") -> ratelimit.BucketState:
    return compute_bucket(
        tokens=Decimal(tokens),
        refilled_at=T0,
        now=T0 + timedelta(seconds=after),
        capacity=CAP,
        refill_per_second=RATE,
        cost=Decimal(cost),
    )


def test_burst_up_to_capacity_then_denied() -> None:
    tokens = CAP
    for _ in range(10):
        state = compute_bucket(
            tokens=tokens,
            refilled_at=T0,
            now=T0,
            capacity=CAP,
            refill_per_second=RATE,
            cost=Decimal(1),
        )
        assert state.allowed
        tokens = state.tokens
    assert tokens == 0
    assert not bucket("0").allowed


def test_denied_takes_nothing_and_retry_after_is_whole_seconds() -> None:
    state = bucket("0")
    assert not state.allowed
    assert state.tokens == 0
    assert state.retry_after_seconds == 6  # one token at 1/6 token per second


def test_retry_after_is_at_least_one_second() -> None:
    state = compute_bucket(
        tokens=Decimal("0.9999"),
        refilled_at=T0,
        now=T0,
        capacity=CAP,
        refill_per_second=Decimal(1000),
        cost=Decimal(1),
    )
    assert not state.allowed
    assert state.retry_after_seconds == 1


def test_refill_over_time_is_capped_at_capacity() -> None:
    assert bucket("0", after=6).allowed
    assert bucket("0", after=3).allowed is False
    assert bucket("0", after=10_000).tokens == CAP - 1


def test_partial_refill_is_exact_decimal() -> None:
    state = bucket("0", after=12)
    assert state.tokens == Decimal(12) * RATE - 1
    assert isinstance(state.tokens, Decimal)


def test_clock_going_backwards_does_not_refill() -> None:
    assert not bucket("0", after=-30).allowed


def test_expiry_is_after_the_bucket_is_full_again() -> None:
    state = bucket("0", after=0)
    assert state.expires_at > T0 + timedelta(seconds=60)


def test_no_float_in_the_module() -> None:
    tree = ast.parse(inspect.getsource(ratelimit))
    names = {n.id for n in ast.walk(tree) if isinstance(n, ast.Name)}
    consts = {n.value for n in ast.walk(tree) if isinstance(n, ast.Constant)}
    assert "float" not in names
    assert not any(isinstance(c, float) for c in consts)


@pytest.mark.parametrize(("env", "enabled"), [("production", True), ("development", False)])
def test_enabled_default_follows_environment(env: str, enabled: bool) -> None:
    s = Settings(
        _env_file=None,
        app_env=env,
        auth_mode="session",
        database_url="postgresql://u:s3cretpw-0123456789@h/d",
        migration_database_url="postgresql://m:s3cretpw-0123456789@h/d",
        assistant_token_secret="a" * 40,
        ai_service_secret="b" * 40,
        cors_origins=["https://app.example.com"],
    )
    assert s.rate_limit_enabled is enabled


def test_enabled_can_be_overridden_either_way() -> None:
    kwargs = {"database_url": "a", "migration_database_url": "b", "_env_file": None}
    assert Settings(**kwargs, rate_limit_enabled=True).rate_limit_enabled is True  # type: ignore[arg-type]
    assert Settings(**kwargs).rate_limit_auth_per_minute == 10  # type: ignore[arg-type]


def test_disabled_dependency_is_a_no_op() -> None:
    import asyncio  # noqa: PLC0415
    from types import SimpleNamespace  # noqa: PLC0415

    dep = ratelimit.require_rate_limit("x", capacity_attr="rate_limit_auth_per_minute")
    app = SimpleNamespace(state=SimpleNamespace(settings=SimpleNamespace(rate_limit_enabled=False)))
    request = SimpleNamespace(app=app)
    # No `sessions` on app.state: touching the database would raise AttributeError.
    asyncio.run(dep(request, SimpleNamespace(headers={})))  # type: ignore[arg-type]
