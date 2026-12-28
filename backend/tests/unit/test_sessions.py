"""Token, cookie, expiry and CSRF rules of login sessions (pure functions)."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from typing import Any, cast

from app.modules.identity.models import UserSession
from app.modules.identity.sessions import (
    ABSOLUTE_TTL,
    IDLE_TTL,
    cookie_value,
    csrf_matches,
    expiry_for,
    hash_token,
    is_live,
    parse_cookie_value,
    requires_csrf,
    slid_idle_expiry,
)
from app.platform.ids import uuid7

T0 = datetime(2026, 12, 1, 8, 0, tzinfo=UTC)


def _row(**over: Any) -> UserSession:
    expires_at, idle = expiry_for(T0)
    fields: dict[str, Any] = {"revoked_at": None, "expires_at": expires_at, "idle_expires_at": idle}
    fields.update(over)
    return cast(UserSession, SimpleNamespace(**fields))


def test_limits_are_12_hours_idle_and_30_days_absolute() -> None:
    assert (timedelta(hours=12), timedelta(days=30)) == (IDLE_TTL, ABSOLUTE_TTL)
    assert expiry_for(T0) == (T0 + timedelta(days=30), T0 + timedelta(hours=12))


def test_live_inside_both_limits() -> None:
    assert is_live(_row(), T0 + timedelta(hours=11, minutes=59))


def test_dead_after_idle_limit() -> None:
    assert not is_live(_row(), T0 + timedelta(hours=12))


def test_dead_after_absolute_limit_even_if_recently_used() -> None:
    late = T0 + timedelta(days=30, minutes=1)
    assert not is_live(_row(idle_expires_at=late + timedelta(hours=1)), late)


def test_dead_when_revoked() -> None:
    assert not is_live(_row(revoked_at=T0), T0 + timedelta(minutes=1))


def test_sliding_moves_the_idle_limit_but_never_past_the_absolute_one() -> None:
    now = T0 + timedelta(hours=5)
    assert slid_idle_expiry(now, T0 + ABSOLUTE_TTL) == now + IDLE_TTL
    nearly_over = T0 + ABSOLUTE_TTL - timedelta(hours=1)
    assert slid_idle_expiry(nearly_over - timedelta(hours=1), nearly_over) == nearly_over


def test_cookie_round_trip() -> None:
    tenant = uuid7()
    assert parse_cookie_value(cookie_value(tenant, "tok-en_1")) == (tenant, "tok-en_1")


def test_malformed_cookies_are_rejected() -> None:
    assert parse_cookie_value(None) is None
    assert parse_cookie_value("") is None
    assert parse_cookie_value("no-dot") is None
    assert parse_cookie_value("not-a-uuid.token") is None
    assert parse_cookie_value(f"{uuid7()}.") is None


def test_token_hash_is_stable_sha256_hex() -> None:
    assert hash_token("a") == hash_token("a") != hash_token("b")
    assert len(hash_token("a")) == 64


def test_csrf_matching() -> None:
    assert csrf_matches("abc", "abc")
    assert not csrf_matches("abc", "abd")
    assert not csrf_matches("abc", "")
    assert not csrf_matches("abc", None)
    assert not csrf_matches("abc", "tökën")  # non-ASCII is a mismatch, not a TypeError


def test_only_mutating_methods_need_csrf() -> None:
    assert all(requires_csrf(m) for m in ("POST", "put", "PATCH", "DELETE"))
    assert not any(requires_csrf(m) for m in ("GET", "HEAD", "OPTIONS"))
