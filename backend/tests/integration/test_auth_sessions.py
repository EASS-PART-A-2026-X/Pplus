"""AUTH_MODE=session end to end: login, /auth/me, CSRF, expiry, logout, tenant isolation (B2)."""

from __future__ import annotations

import time
from collections.abc import Callable, Iterator
from datetime import UTC, datetime, timedelta
from pathlib import Path
from uuid import UUID

import httpx
import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from app.modules.assistant.token import DelegationClaims, mint_token
from app.platform.clock import set_clock
from app.platform.db import UnitOfWork
from app.platform.ids import uuid7
from app.seed.loader import load_with_engine
from tests.conftest import (
    OTHER_TENANT_EMAIL,
    OTHER_TENANT_SLUG,
    RESEED_SECTIONS,
    ClientFactory,
    key,
    write_tenant_seed,
)
from tests.helpers import assert_problem
from tests.integration.auth_support import (
    ADMIN,
    PASSWORD,
    login_session,
    set_password,
    tenant_id_of,
)

UowFactory = Callable[[UUID | None], UnitOfWork]
LOGIN = "/api/v1/auth/login"
ME = "/api/v1/auth/me"
LOGOUT = "/api/v1/auth/logout"
RULES = "/api/v1/tenant/rules"
T0 = datetime(2026, 12, 1, 8, 0, tzinfo=UTC)


class Clock:
    def __init__(self) -> None:
        self.now = T0

    def advance(self, delta: timedelta) -> None:
        self.now += delta


@pytest.fixture
def clock() -> Iterator[Clock]:
    c = Clock()
    set_clock(lambda: c.now)
    try:
        yield c
    finally:
        set_clock(None)


@pytest.fixture
async def session_client(
    client_factory: ClientFactory, app_engine: AsyncEngine, uow_factory: UowFactory
) -> httpx.AsyncClient:
    await set_password(uow_factory, await tenant_id_of(app_engine))
    return client_factory(auth_mode="session")


# --- login ---------------------------------------------------------------------------


async def test_login_returns_user_csrf_token_and_cookies(session_client: httpx.AsyncClient) -> None:
    s = await login_session(session_client)
    body = s.response.json()
    assert body["user"]["email"] == ADMIN
    assert body["user"]["role"] == "admin"
    assert body["user"]["tenant"]["slug"] == "pplus"
    assert body["csrf_token"] == s.csrf_cookie
    assert s.session_cookie.split(".", 1)[0] == body["user"]["tenant"]["id"]
    assert "password" not in s.response.text


async def test_cookie_flags_in_development(session_client: httpx.AsyncClient) -> None:
    s = await login_session(session_client)
    cookies = {c.split("=", 1)[0]: c.lower() for c in s.response.headers.get_list("set-cookie")}
    session, csrf = cookies["pplus_session"], cookies["pplus_csrf"]
    assert "httponly" in session and "samesite=lax" in session and "path=/" in session
    assert "secure" not in session and "secure" not in csrf
    assert "httponly" not in csrf and "samesite=lax" in csrf
    assert "max-age=2592000" in session


async def test_cookies_are_secure_in_production(
    client_factory: ClientFactory, app_engine: AsyncEngine, uow_factory: UowFactory
) -> None:
    await set_password(uow_factory, await tenant_id_of(app_engine))
    client = client_factory(
        auth_mode="session",
        app_env="production",
        ai_service_secret="x" * 32,
        cors_origins=["https://admin.pplus.example"],
    )
    r = await client.post(LOGIN, json={"email": ADMIN, "password": PASSWORD})
    assert r.status_code == 200, r.text
    assert all("secure" in c.lower() for c in r.headers.get_list("set-cookie"))


@pytest.mark.parametrize(
    "body",
    [
        {"email": ADMIN, "password": "wrong"},
        {"email": "nobody@pplus.local", "password": PASSWORD},
        {"email": ADMIN, "password": PASSWORD, "tenant_slug": "no-such-tenant"},
    ],
    ids=["wrong-password", "unknown-email", "unknown-tenant"],
)
async def test_bad_credentials_are_one_uniform_401(
    session_client: httpx.AsyncClient, body: dict[str, str]
) -> None:
    r = await session_client.post(LOGIN, json=body)
    problem = assert_problem(r, 401, "auth.invalid_credentials")
    assert problem["detail"] is None
    assert "set-cookie" not in r.headers


async def test_user_without_a_password_cannot_log_in(
    client_factory: ClientFactory,
) -> None:
    r = await client_factory(auth_mode="session").post(
        LOGIN, json={"email": ADMIN, "password": PASSWORD}
    )
    assert_problem(r, 401, "auth.invalid_credentials")


async def test_inactive_user_gets_the_same_401(
    session_client: httpx.AsyncClient, migrator_engine: AsyncEngine
) -> None:
    async with migrator_engine.begin() as conn:
        await conn.execute(text('UPDATE "user" SET is_active = false'))
    r = await session_client.post(LOGIN, json={"email": ADMIN, "password": PASSWORD})
    assert_problem(r, 401, "auth.invalid_credentials")


async def test_login_rejects_malformed_bodies(session_client: httpx.AsyncClient) -> None:
    r = await session_client.post(LOGIN, json={"email": ADMIN})
    assert_problem(r, 422, "validation.failed")


async def test_password_is_not_trimmed(
    session_client: httpx.AsyncClient, app_engine: AsyncEngine, uow_factory: UowFactory
) -> None:
    await set_password(
        uow_factory, await tenant_id_of(app_engine), "spaced@pplus.local", " spaced "
    )
    ok = await session_client.post(
        LOGIN, json={"email": "spaced@pplus.local", "password": " spaced "}
    )
    assert ok.status_code == 200
    bad = await session_client.post(
        LOGIN, json={"email": "spaced@pplus.local", "password": "spaced"}
    )
    assert bad.status_code == 401


async def test_session_row_stores_only_a_hash(
    session_client: httpx.AsyncClient, app_engine: AsyncEngine, uow_factory: UowFactory
) -> None:
    s = await login_session(session_client)
    token = s.session_cookie.split(".", 1)[1]
    tenant_id = await tenant_id_of(app_engine)
    async with uow_factory(tenant_id) as uow:
        rows = (
            await uow.session.execute(
                text("SELECT token_hash, csrf_token, ip_address, user_agent FROM session")
            )
        ).all()
    assert len(rows) == 1
    assert rows[0].token_hash != token and token not in rows[0].token_hash
    assert len(rows[0].token_hash) == 64
    assert rows[0].csrf_token == s.csrf_token


# --- /auth/me and the principal ------------------------------------------------------


async def test_me_without_cookie_is_401(session_client: httpx.AsyncClient) -> None:
    assert_problem(await session_client.get(ME), 401, "auth.unauthenticated")


async def test_me_with_session_cookie(session_client: httpx.AsyncClient) -> None:
    s = await login_session(session_client)
    r = await session_client.get(ME, headers={"Cookie": s.cookie_header})
    assert r.status_code == 200
    assert r.json() == s.response.json()


async def test_session_authenticates_ordinary_routes(session_client: httpx.AsyncClient) -> None:
    s = await login_session(session_client)
    r = await session_client.get("/api/v1/me", headers={"Cookie": s.cookie_header})
    assert r.status_code == 200 and r.json()["email"] == ADMIN
    assert_problem(await session_client.get("/api/v1/me"), 401, "auth.unauthenticated")


@pytest.mark.parametrize("cookie", ["pplus_session=garbage", f"pplus_session={uuid7()}.nope"])
async def test_forged_cookie_is_401(session_client: httpx.AsyncClient, cookie: str) -> None:
    assert_problem(
        await session_client.get(ME, headers={"Cookie": cookie}), 401, "auth.unauthenticated"
    )


async def test_dev_mode_me_works_without_csrf_token(client: httpx.AsyncClient) -> None:
    r = await client.get(ME)
    assert r.status_code == 200
    assert r.json()["csrf_token"] is None
    assert r.json()["user"]["email"] == ADMIN


async def test_dev_mode_mutations_need_no_csrf(client: httpx.AsyncClient) -> None:
    r = await client.patch(RULES, json={"allow_negative_stock": True}, headers=key())
    assert r.status_code == 200


# --- CSRF ----------------------------------------------------------------------------


async def test_mutation_without_csrf_header_is_403(session_client: httpx.AsyncClient) -> None:
    s = await login_session(session_client)
    r = await session_client.patch(
        RULES, json={"allow_negative_stock": True}, headers={**key(), "Cookie": s.cookie_header}
    )
    assert_problem(r, 403, "auth.csrf_invalid")


@pytest.mark.parametrize("bad", ["wrong", ""])
async def test_mutation_with_wrong_csrf_header_is_403(
    session_client: httpx.AsyncClient, bad: str
) -> None:
    s = await login_session(session_client)
    headers = {**key(), "Cookie": s.cookie_header, "X-CSRF-Token": bad}
    r = await session_client.patch(RULES, json={"allow_negative_stock": True}, headers=headers)
    assert_problem(r, 403, "auth.csrf_invalid")


async def test_mutation_with_valid_csrf_header_succeeds(session_client: httpx.AsyncClient) -> None:
    s = await login_session(session_client)
    r = await session_client.patch(
        RULES, json={"allow_negative_stock": True}, headers={**key(), **s.mutating_headers}
    )
    assert r.status_code == 200, r.text


async def test_reads_need_no_csrf_header(session_client: httpx.AsyncClient) -> None:
    s = await login_session(session_client)
    r = await session_client.get(RULES, headers={"Cookie": s.cookie_header})
    assert r.status_code == 200


async def test_csrf_token_of_another_session_is_rejected(
    session_client: httpx.AsyncClient,
) -> None:
    first = await login_session(session_client)
    second = await login_session(session_client)
    assert first.csrf_token != second.csrf_token
    headers = {"Cookie": first.cookie_header, "X-CSRF-Token": second.csrf_token}
    r = await session_client.patch(RULES, json={"allow_negative_stock": True}, headers=headers)
    assert_problem(r, 403, "auth.csrf_invalid")


async def test_login_is_exempt_from_csrf(session_client: httpx.AsyncClient) -> None:
    first = await login_session(session_client)
    r = await session_client.post(
        LOGIN, json={"email": ADMIN, "password": PASSWORD}, headers={"Cookie": first.cookie_header}
    )
    assert r.status_code == 200


async def test_assistant_bearer_requests_are_exempt_from_csrf(
    session_client: httpx.AsyncClient, app_engine: AsyncEngine
) -> None:
    s = await login_session(session_client)
    user = s.response.json()["user"]
    claims = DelegationClaims(
        UUID(user["id"]), UUID(user["tenant"]["id"]), "owner", uuid7(), int(time.time()) + 180
    )
    token = mint_token(claims, b"test-assistant-secret-0123456789")
    # An allow-listed mutating route: passes authentication without any CSRF header (the
    # empty body then fails validation, which is after authentication).
    r = await session_client.post(
        "/api/v1/items", json={}, headers={**key(), "Authorization": f"Bearer {token}"}
    )
    assert r.status_code == 422, r.text


# --- expiry --------------------------------------------------------------------------


async def test_session_dies_after_12_idle_hours(
    session_client: httpx.AsyncClient, clock: Clock
) -> None:
    s = await login_session(session_client)
    clock.advance(timedelta(hours=11, minutes=59))
    assert (await session_client.get(ME, headers={"Cookie": s.cookie_header})).status_code == 200
    clock.advance(timedelta(hours=12))
    r = await session_client.get(ME, headers={"Cookie": s.cookie_header})
    assert_problem(r, 401, "auth.unauthenticated")


async def test_activity_slides_the_idle_limit(
    session_client: httpx.AsyncClient, clock: Clock
) -> None:
    s = await login_session(session_client)
    for _ in range(5):  # 5 x 10 h of use: far beyond one idle window in total
        clock.advance(timedelta(hours=10))
        r = await session_client.get(ME, headers={"Cookie": s.cookie_header})
        assert r.status_code == 200


async def test_session_dies_30_days_after_login_however_active(
    session_client: httpx.AsyncClient, clock: Clock
) -> None:
    s = await login_session(session_client)
    while clock.now - T0 < timedelta(days=29, hours=12):  # in steps inside the idle window
        clock.advance(timedelta(hours=11))
        r = await session_client.get(ME, headers={"Cookie": s.cookie_header})
        assert r.status_code == 200
    clock.advance(timedelta(hours=11))  # past 30 days since login, though used 11 hours ago
    r = await session_client.get(ME, headers={"Cookie": s.cookie_header})
    assert_problem(r, 401, "auth.unauthenticated")


async def test_deactivated_user_loses_the_session(
    session_client: httpx.AsyncClient, migrator_engine: AsyncEngine
) -> None:
    s = await login_session(session_client)
    async with migrator_engine.begin() as conn:
        await conn.execute(text('UPDATE "user" SET is_active = false'))
    r = await session_client.get(ME, headers={"Cookie": s.cookie_header})
    assert_problem(r, 401, "auth.unauthenticated")


# --- logout --------------------------------------------------------------------------


async def test_logout_revokes_the_session_and_clears_cookies(
    session_client: httpx.AsyncClient,
) -> None:
    s = await login_session(session_client)
    r = await session_client.post(LOGOUT, headers=s.mutating_headers)
    assert r.status_code == 204 and r.content == b""
    cleared = r.headers.get_list("set-cookie")
    assert len(cleared) == 2 and all("max-age=0" in c.lower() for c in cleared)
    again = await session_client.get(ME, headers={"Cookie": s.cookie_header})
    assert_problem(again, 401, "auth.unauthenticated")


async def test_logout_only_ends_its_own_session(session_client: httpx.AsyncClient) -> None:
    first = await login_session(session_client)
    second = await login_session(session_client)
    assert (await session_client.post(LOGOUT, headers=first.mutating_headers)).status_code == 204
    assert (
        await session_client.get(ME, headers={"Cookie": second.cookie_header})
    ).status_code == 200


async def test_logout_needs_csrf_and_a_session(session_client: httpx.AsyncClient) -> None:
    s = await login_session(session_client)
    r = await session_client.post(LOGOUT, headers={"Cookie": s.cookie_header})
    assert_problem(r, 403, "auth.csrf_invalid")
    assert_problem(await session_client.post(LOGOUT), 401, "auth.unauthenticated")


# --- tenant isolation ----------------------------------------------------------------


async def _seed_other_tenant(app_engine: AsyncEngine, tmp_path: Path) -> UUID:
    data_dir = tmp_path / "other-seed"
    data_dir.mkdir()
    write_tenant_seed(data_dir, slug=OTHER_TENANT_SLUG, email=OTHER_TENANT_EMAIL)
    await load_with_engine(app_engine, data_dir, only=RESEED_SECTIONS, user_password=PASSWORD)
    return await tenant_id_of(app_engine, OTHER_TENANT_SLUG)


async def test_logins_are_per_tenant(
    session_client: httpx.AsyncClient, app_engine: AsyncEngine, tmp_path: Path
) -> None:
    other_id = await _seed_other_tenant(app_engine, tmp_path)
    pplus = await login_session(session_client)
    other = await login_session(
        session_client, email=OTHER_TENANT_EMAIL, tenant_slug=OTHER_TENANT_SLUG
    )
    assert other.response.json()["user"]["tenant"]["id"] == str(other_id)
    # A user of one tenant does not exist in the other, and the same credentials do not cross.
    r = await session_client.post(LOGIN, json={"email": OTHER_TENANT_EMAIL, "password": PASSWORD})
    assert_problem(r, 401, "auth.invalid_credentials")
    a = (await session_client.get(ME, headers={"Cookie": pplus.cookie_header})).json()
    b = (await session_client.get(ME, headers={"Cookie": other.cookie_header})).json()
    assert a["user"]["tenant"]["slug"] == "pplus" and b["user"]["tenant"]["slug"] == "other"


async def test_a_token_replayed_under_another_tenant_is_rejected(
    session_client: httpx.AsyncClient, app_engine: AsyncEngine, tmp_path: Path
) -> None:
    other_id = await _seed_other_tenant(app_engine, tmp_path)
    s = await login_session(session_client)
    token = s.session_cookie.split(".", 1)[1]
    forged = f"pplus_session={other_id}.{token}"
    assert_problem(
        await session_client.get(ME, headers={"Cookie": forged}), 401, "auth.unauthenticated"
    )


async def test_session_table_is_row_level_isolated(
    session_client: httpx.AsyncClient,
    app_engine: AsyncEngine,
    uow_factory: UowFactory,
    tmp_path: Path,
) -> None:
    other_id = await _seed_other_tenant(app_engine, tmp_path)
    await login_session(session_client)
    await login_session(session_client, email=OTHER_TENANT_EMAIL, tenant_slug=OTHER_TENANT_SLUG)
    pplus_id = await tenant_id_of(app_engine)
    async with uow_factory(pplus_id) as uow:
        tenants = (await uow.session.execute(text("SELECT DISTINCT tenant_id FROM session"))).all()
    assert [t.tenant_id for t in tenants] == [pplus_id]
    async with uow_factory(other_id) as uow:
        tenants = (await uow.session.execute(text("SELECT DISTINCT tenant_id FROM session"))).all()
    assert [t.tenant_id for t in tenants] == [other_id]
    async with uow_factory(None) as uow:
        assert (await uow.session.execute(text("SELECT count(*) FROM session"))).scalar_one() == 0


async def test_session_table_forces_rls(migrator_engine: AsyncEngine) -> None:
    async with migrator_engine.connect() as conn:
        row = (
            await conn.execute(
                text(
                    "SELECT relrowsecurity, relforcerowsecurity FROM pg_class"
                    " WHERE relname = 'session'"
                )
            )
        ).one()
    assert tuple(row) == (True, True)


# --- seeding -------------------------------------------------------------------------


async def test_seed_password_is_set_once_and_never_reset(
    client_factory: ClientFactory, app_engine: AsyncEngine
) -> None:
    from app.seed.loader import DATA_DIR, DEV_SEED_PASSWORD  # noqa: PLC0415

    await load_with_engine(
        app_engine, DATA_DIR, only=RESEED_SECTIONS, user_password=DEV_SEED_PASSWORD
    )
    client = client_factory(auth_mode="session")
    ok = await client.post(LOGIN, json={"email": ADMIN, "password": DEV_SEED_PASSWORD})
    assert ok.status_code == 200
    await load_with_engine(app_engine, DATA_DIR, only=RESEED_SECTIONS, user_password="other-pass")
    again = await client.post(LOGIN, json={"email": ADMIN, "password": DEV_SEED_PASSWORD})
    assert again.status_code == 200
