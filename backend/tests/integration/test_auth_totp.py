"""TOTP enrolment, the pending-MFA session, recovery codes and own sessions (B3, B4)."""

from __future__ import annotations

from collections.abc import Callable, Iterator
from datetime import UTC, datetime, timedelta
from uuid import UUID

import httpx
import pytest
from sqlalchemy.ext.asyncio import AsyncEngine

from app.modules.identity import totp
from app.platform.clock import set_clock
from app.platform.db import UnitOfWork
from tests.conftest import ClientFactory
from tests.helpers import assert_problem
from tests.integration.auth_support import (
    ADMIN,
    PASSWORD,
    Clock,
    LoggedIn,
    login_session,
    set_password,
    tenant_id_of,
)

UowFactory = Callable[[UUID | None], UnitOfWork]
API = "/api/v1"
ENROLL = f"{API}/auth/totp/enroll"
CONFIRM = f"{API}/auth/totp/confirm"
TOTP = f"{API}/auth/totp"
RECOVERY = f"{API}/auth/recovery"
ME = f"{API}/auth/me"
SHAPE = f"{API}/tenant/shape"
SESSIONS = f"{API}/auth/sessions"
T0 = datetime(2026, 12, 1, 8, 0, tzinfo=UTC)


@pytest.fixture
def clock() -> Iterator[Clock]:
    c = Clock(T0)
    set_clock(lambda: c.now)
    try:
        yield c
    finally:
        set_clock(None)


@pytest.fixture
async def client(
    client_factory: ClientFactory, app_engine: AsyncEngine, uow_factory: UowFactory
) -> httpx.AsyncClient:
    await set_password(uow_factory, await tenant_id_of(app_engine))
    return client_factory(auth_mode="session")


def _cookie(s: LoggedIn) -> dict[str, str]:
    return {"Cookie": s.cookie_header}


def _code(secret: str, clock: Clock) -> str:
    return totp.code_at(secret, totp.step_of(clock.now))


def _wrong(secret: str, clock: Clock) -> str:
    valid = {totp.code_at(secret, totp.step_of(clock.now) + d) for d in (-2, -1, 0, 1, 2)}
    return next(c for c in ("000000", "111111", "222222") if c not in valid)


async def _enrol(client: httpx.AsyncClient, s: LoggedIn, clock: Clock) -> tuple[str, list[str]]:
    """Turn TOTP on for the session's user; the clock moves on so the next code is a new one."""
    r = await client.post(ENROLL, headers=s.mutating_headers)
    assert r.status_code == 200, r.text
    secret = r.json()["secret"]
    r = await client.post(CONFIRM, json={"code": _code(secret, clock)}, headers=s.mutating_headers)
    assert r.status_code == 200, r.text
    clock.advance(timedelta(seconds=31))
    return secret, r.json()["recovery_codes"]


async def _pending(client: httpx.AsyncClient) -> LoggedIn:
    s = await login_session(client)
    assert s.response.json()["mfa_required"] is True
    return s


# --- enrolment -----------------------------------------------------------------------


async def test_enroll_returns_secret_and_provisioning_uri(
    client: httpx.AsyncClient, clock: Clock
) -> None:
    s = await login_session(client)
    r = await client.post(ENROLL, headers=s.mutating_headers)
    assert r.status_code == 200
    body = r.json()
    assert body["otpauth_uri"].startswith("otpauth://totp/")
    assert f"secret={body['secret']}" in body["otpauth_uri"]
    assert "issuer=Pplus" in body["otpauth_uri"]
    # Still off until confirmed.
    me = await client.get(ME, headers=_cookie(s))
    assert me.json()["user"]["totp_enabled"] is False


async def test_confirm_with_wrong_code_is_rejected_and_keeps_totp_off(
    client: httpx.AsyncClient, clock: Clock
) -> None:
    s = await login_session(client)
    secret = (await client.post(ENROLL, headers=s.mutating_headers)).json()["secret"]
    r = await client.post(CONFIRM, json={"code": _wrong(secret, clock)}, headers=s.mutating_headers)
    assert_problem(r, 422, "auth.mfa_invalid")
    me = await client.get(ME, headers=_cookie(s))
    assert me.json()["user"]["totp_enabled"] is False


async def test_confirm_without_enrolment_is_a_conflict(
    client: httpx.AsyncClient, clock: Clock
) -> None:
    s = await login_session(client)
    r = await client.post(CONFIRM, json={"code": "123456"}, headers=s.mutating_headers)
    assert_problem(r, 409, "auth.totp_not_enrolled")


async def test_confirm_enables_totp_and_returns_ten_recovery_codes(
    client: httpx.AsyncClient, clock: Clock
) -> None:
    s = await login_session(client)
    _, codes = await _enrol(client, s, clock)
    assert len(codes) == len(set(codes)) == 10
    assert all(len(c) == 11 and c[5] == "-" for c in codes)
    me = await client.get(ME, headers=_cookie(s))
    assert me.json()["user"]["totp_enabled"] is True
    assert me.json()["mfa_required"] is False  # the enrolling session stays verified
    r = await client.post(ENROLL, headers=s.mutating_headers)
    assert_problem(r, 409, "auth.totp_already_enabled")


# --- login challenge -----------------------------------------------------------------


async def test_login_with_totp_is_pending_until_the_code_is_given(
    client: httpx.AsyncClient, clock: Clock
) -> None:
    first = await login_session(client)
    secret, _ = await _enrol(client, first, clock)

    pending = await _pending(client)
    assert (await client.get(ME, headers=_cookie(pending))).json()["mfa_required"] is True
    r = await client.get(SHAPE, headers=_cookie(pending))
    assert_problem(r, 401, "auth.mfa_required")
    r = await client.get(SESSIONS, headers=_cookie(pending))
    assert_problem(r, 401, "auth.mfa_required")

    wrong = await client.post(
        TOTP, json={"code": _wrong(secret, clock)}, headers=pending.mutating_headers
    )
    assert_problem(wrong, 422, "auth.mfa_invalid")

    ok = await client.post(
        TOTP, json={"code": _code(secret, clock)}, headers=pending.mutating_headers
    )
    assert ok.status_code == 200, ok.text
    assert ok.json()["mfa_required"] is False
    assert ok.json()["user"]["email"] == ADMIN
    assert (await client.get(SHAPE, headers=_cookie(pending))).status_code == 200
    assert (await client.get(ME, headers=_cookie(pending))).json()["mfa_required"] is False


async def test_a_totp_code_cannot_be_replayed(client: httpx.AsyncClient, clock: Clock) -> None:
    first = await login_session(client)
    secret, _ = await _enrol(client, first, clock)
    code = _code(secret, clock)
    one = await _pending(client)
    assert (
        await client.post(TOTP, json={"code": code}, headers=one.mutating_headers)
    ).status_code == 200
    two = await _pending(client)
    r = await client.post(TOTP, json={"code": code}, headers=two.mutating_headers)
    assert_problem(r, 422, "auth.mfa_invalid")


async def test_five_wrong_codes_revoke_the_pending_session(
    client: httpx.AsyncClient, clock: Clock
) -> None:
    first = await login_session(client)
    secret, _ = await _enrol(client, first, clock)
    pending = await _pending(client)
    for _ in range(5):
        r = await client.post(
            TOTP, json={"code": _wrong(secret, clock)}, headers=pending.mutating_headers
        )
        assert r.status_code == 422
    r = await client.post(
        TOTP, json={"code": _code(secret, clock)}, headers=pending.mutating_headers
    )
    assert_problem(r, 401, "auth.unauthenticated")


async def test_a_pending_session_can_log_out(client: httpx.AsyncClient, clock: Clock) -> None:
    first = await login_session(client)
    await _enrol(client, first, clock)
    pending = await _pending(client)
    r = await client.post(f"{API}/auth/logout", headers=pending.mutating_headers)
    assert r.status_code == 204
    assert (await client.get(ME, headers=_cookie(pending))).status_code == 401


# --- recovery codes ------------------------------------------------------------------


async def test_recovery_code_completes_login_once(client: httpx.AsyncClient, clock: Clock) -> None:
    first = await login_session(client)
    _, codes = await _enrol(client, first, clock)

    pending = await _pending(client)
    bad = await client.post(
        RECOVERY, json={"code": "ZZZZZ-ZZZZZ"}, headers=pending.mutating_headers
    )
    assert_problem(bad, 422, "auth.mfa_invalid")
    ok = await client.post(RECOVERY, json={"code": codes[0]}, headers=pending.mutating_headers)
    assert ok.status_code == 200, ok.text
    assert ok.json()["mfa_required"] is False
    assert (await client.get(SHAPE, headers=_cookie(pending))).status_code == 200

    replay = await _pending(client)
    r = await client.post(RECOVERY, json={"code": codes[0]}, headers=replay.mutating_headers)
    assert_problem(r, 422, "auth.mfa_invalid")


async def test_recovery_code_is_forgiving_about_case_and_hyphen(
    client: httpx.AsyncClient, clock: Clock
) -> None:
    first = await login_session(client)
    _, codes = await _enrol(client, first, clock)
    pending = await _pending(client)
    typed = codes[1].replace("-", "").lower()
    r = await client.post(RECOVERY, json={"code": typed}, headers=pending.mutating_headers)
    assert r.status_code == 200, r.text


# --- own sessions --------------------------------------------------------------------


async def test_list_and_revoke_own_sessions(client: httpx.AsyncClient) -> None:
    one = await login_session(client)
    two = await login_session(client)
    r = await client.get(SESSIONS, headers=_cookie(one))
    assert r.status_code == 200
    rows = r.json()
    assert len(rows) == 2
    assert [row["current"] for row in rows].count(True) == 1
    other = next(row for row in rows if not row["current"])

    gone = await client.delete(f"{SESSIONS}/{other['id']}", headers=one.mutating_headers)
    assert gone.status_code == 204
    assert len((await client.get(SESSIONS, headers=_cookie(one))).json()) == 1
    assert (await client.get(ME, headers=_cookie(two))).status_code == 401
    assert (await client.get(ME, headers=_cookie(one))).status_code == 200


async def test_revoking_an_unknown_session_is_not_found(client: httpx.AsyncClient) -> None:
    s = await login_session(client)
    r = await client.delete(
        f"{SESSIONS}/00000000-0000-7000-8000-000000000000", headers=s.mutating_headers
    )
    assert_problem(r, 404, "not_found")


async def test_dev_mode_lists_no_sessions(client_factory: ClientFactory) -> None:
    r = await client_factory().get(SESSIONS)
    assert r.status_code == 200
    assert r.json() == []


def test_password_constant_is_long_enough_for_the_policy() -> None:
    assert len(PASSWORD) >= 12
