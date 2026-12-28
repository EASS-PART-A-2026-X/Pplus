"""Users, invitations, reset links and role enforcement (B4)."""

from __future__ import annotations

import time
from collections.abc import Callable, Iterator
from datetime import UTC, datetime, timedelta
from uuid import UUID

import httpx
import pytest
from fastapi import APIRouter, Depends
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from app.api.deps import require_role
from app.modules.assistant.token import DelegationClaims, mint_token
from app.modules.identity import totp
from app.platform.clock import set_clock
from app.platform.db import UnitOfWork
from app.platform.ids import uuid7
from tests.conftest import ClientFactory, key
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
USERS = f"{API}/users"
INVITATIONS = f"{API}/invitations"
RESET = f"{API}/auth/reset-password"
RULES = f"{API}/tenant/rules"
ME = f"{API}/auth/me"
OWNER = "owner@pplus.local"
OWNER_PASSWORD = "an owner password 123"
T0 = datetime(2026, 12, 1, 8, 0, tzinfo=UTC)
SECRET = b"test-assistant-secret-0123456789"

probe = APIRouter(prefix="/api/v1/_probe")


@probe.get("/admin-only", dependencies=[Depends(require_role("admin"))])
async def admin_only_probe() -> dict[str, str]:
    return {"ok": "yes"}


@pytest.fixture
def extra_routers() -> list[APIRouter]:
    return [probe]


@pytest.fixture
def clock() -> Iterator[Clock]:
    c = Clock(T0)
    set_clock(lambda: c.now)
    try:
        yield c
    finally:
        set_clock(None)


@pytest.fixture
async def tenant_id(app_engine: AsyncEngine) -> UUID:
    return await tenant_id_of(app_engine)


@pytest.fixture
async def client(
    client_factory: ClientFactory, uow_factory: UowFactory, tenant_id: UUID
) -> httpx.AsyncClient:
    """Session mode; `admin@pplus.local` is an admin, `owner@pplus.local` an owner."""
    await set_password(uow_factory, tenant_id)
    await set_password(uow_factory, tenant_id, OWNER, OWNER_PASSWORD, "owner")
    return client_factory(auth_mode="session")


def _cookie(s: LoggedIn) -> dict[str, str]:
    return {"Cookie": s.cookie_header}


def _hdr(s: LoggedIn) -> dict[str, str]:
    return {**key(), **s.mutating_headers}


async def _admin(client: httpx.AsyncClient) -> LoggedIn:
    return await login_session(client)


async def _owner(client: httpx.AsyncClient) -> LoggedIn:
    return await login_session(client, email=OWNER, password=OWNER_PASSWORD)


async def _users(client: httpx.AsyncClient, s: LoggedIn) -> dict[str, dict[str, object]]:
    r = await client.get(USERS, headers=_cookie(s))
    assert r.status_code == 200, r.text
    return {u["email"]: u for u in r.json()}


async def _invite(
    client: httpx.AsyncClient, s: LoggedIn, email: str = "new@pplus.local", role: str = "owner"
) -> dict[str, object]:
    r = await client.post(INVITATIONS, json={"email": email, "role": role}, headers=_hdr(s))
    assert r.status_code == 201, r.text
    body: dict[str, object] = r.json()
    return body


# --- role enforcement ----------------------------------------------------------------


async def test_owner_is_forbidden_on_admin_routes(client: httpx.AsyncClient) -> None:
    s = await _owner(client)
    admin_calls = [
        client.get(USERS, headers=_cookie(s)),
        client.patch(RULES, json={"allow_negative_stock": True}, headers=_hdr(s)),
        client.patch(f"{API}/tenant/capabilities", json={"on": []}, headers=_hdr(s)),
        client.patch(f"{API}/tenant/profile", json={"name_en": "X"}, headers=_hdr(s)),
        client.post(f"{API}/admin/idempotency/purge", headers=s.mutating_headers),
        client.post(f"{API}/admin/ledger/rebuild", headers=_hdr(s)),
        client.get(f"{API}/admin/ledger/checks", headers=_cookie(s)),
        client.post(INVITATIONS, json={"email": "a@b.co", "role": "owner"}, headers=_hdr(s)),
    ]
    for call in admin_calls:
        body = assert_problem(await call, 403, "auth.forbidden")
        assert body["detail"] == "owner"


async def test_owner_keeps_the_daily_routes(client: httpx.AsyncClient) -> None:
    s = await _owner(client)
    for path in ("/tenant/shape", "/tenant/rules", "/items", "/customers", "/documents"):
        r = await client.get(f"{API}{path}", headers=_cookie(s))
        assert r.status_code == 200, (path, r.text)


async def test_admin_passes_the_admin_routes(client: httpx.AsyncClient) -> None:
    s = await _admin(client)
    r = await client.patch(RULES, json={"allow_negative_stock": True}, headers=_hdr(s))
    assert r.status_code == 200, r.text
    assert (await client.get(f"{API}/admin/ledger/checks", headers=_cookie(s))).status_code == 200


async def test_delegation_token_is_held_to_the_users_live_role(
    client: httpx.AsyncClient, tenant_id: UUID, app_engine: AsyncEngine
) -> None:
    async def token_of(email: str) -> str:
        async with app_engine.connect() as conn:
            await conn.execute(
                text("SELECT set_config('app.tenant_id', :t, false)"), {"t": str(tenant_id)}
            )
            uid = (
                await conn.execute(text('SELECT id FROM "user" WHERE email = :e'), {"e": email})
            ).scalar_one()
        claims = DelegationClaims(uid, tenant_id, "admin", uuid7(), int(time.time()) + 120)
        return mint_token(claims, SECRET)

    owner = {"Authorization": f"Bearer {await token_of(OWNER)}"}
    admin = {"Authorization": f"Bearer {await token_of(ADMIN)}"}
    probe_url = f"{API}/_probe/admin-only"
    # The token claims "admin" for both; the live role decides.
    assert_problem(await client.get(probe_url, headers=owner), 403, "auth.forbidden")
    assert (await client.get(probe_url, headers=admin)).status_code == 200
    # The real admin routes are also closed to the assistant outright.
    assert (await client.get(USERS, headers=admin)).status_code == 403
    assert (await client.patch(RULES, json={}, headers={**key(), **owner})).status_code == 403


async def test_dev_mode_user_acts_as_every_role(client_factory: ClientFactory) -> None:
    dev = client_factory()  # the seeded dev user has role owner
    assert (await dev.get(f"{API}/_probe/admin-only")).status_code == 200
    assert (await dev.get(USERS)).status_code == 200


# --- listing and patching ------------------------------------------------------------


async def test_list_users(client: httpx.AsyncClient) -> None:
    s = await _admin(client)
    users = await _users(client, s)
    assert set(users) == {ADMIN, OWNER}
    row = users[ADMIN]
    assert set(row) == {
        "id", "email", "full_name", "role", "is_active", "totp_enabled", "created_at"
    }  # fmt: skip
    assert (row["role"], row["is_active"], row["totp_enabled"]) == ("admin", True, False)
    assert users[OWNER]["role"] == "owner"


async def test_admin_changes_role_and_audit_records_it(client: httpx.AsyncClient) -> None:
    s = await _admin(client)
    owner_id = (await _users(client, s))[OWNER]["id"]
    r = await client.patch(f"{USERS}/{owner_id}", json={"role": "admin"}, headers=_hdr(s))
    assert r.status_code == 200, r.text
    assert r.json()["role"] == "admin"
    audit = await client.get(
        f"{API}/audit", params={"entity": "user", "entity_id": str(owner_id)}, headers=_cookie(s)
    )
    assert audit.status_code == 200, audit.text
    item = audit.json()["items"][0]
    assert item["action"] == "update"
    assert item["diff"]["role"] == {"from": "owner", "to": "admin"}


async def test_the_last_admin_cannot_be_demoted_or_deactivated(
    client: httpx.AsyncClient,
) -> None:
    s = await _admin(client)
    admin_id = (await _users(client, s))[ADMIN]["id"]
    r = await client.patch(f"{USERS}/{admin_id}", json={"role": "owner"}, headers=_hdr(s))
    assert_problem(r, 409, "auth.last_admin")
    r = await client.patch(f"{USERS}/{admin_id}", json={"is_active": False}, headers=_hdr(s))
    assert_problem(r, 409, "auth.last_admin")
    assert (await _users(client, s))[ADMIN]["role"] == "admin"


async def test_an_admin_can_step_down_when_another_admin_exists(
    client: httpx.AsyncClient,
) -> None:
    s = await _admin(client)
    users = await _users(client, s)
    r = await client.patch(f"{USERS}/{users[OWNER]['id']}", json={"role": "admin"}, headers=_hdr(s))
    assert r.status_code == 200
    r = await client.patch(f"{USERS}/{users[ADMIN]['id']}", json={"role": "owner"}, headers=_hdr(s))
    assert r.status_code == 200, r.text


async def test_deactivating_a_user_revokes_their_sessions(client: httpx.AsyncClient) -> None:
    admin = await _admin(client)
    owner = await _owner(client)
    assert (await client.get(ME, headers=_cookie(owner))).status_code == 200
    owner_id = (await _users(client, admin))[OWNER]["id"]
    r = await client.patch(f"{USERS}/{owner_id}", json={"is_active": False}, headers=_hdr(admin))
    assert r.status_code == 200
    assert (await client.get(ME, headers=_cookie(owner))).status_code == 401
    login = await client.post(
        f"{API}/auth/login", json={"email": OWNER, "password": OWNER_PASSWORD}
    )
    assert_problem(login, 401, "auth.invalid_credentials")


async def test_patch_unknown_user_is_not_found(client: httpx.AsyncClient) -> None:
    s = await _admin(client)
    r = await client.patch(
        f"{USERS}/00000000-0000-7000-8000-000000000000", json={"role": "owner"}, headers=_hdr(s)
    )
    assert_problem(r, 404, "not_found")


async def test_patch_replays_with_the_same_idempotency_key(client: httpx.AsyncClient) -> None:
    s = await _admin(client)
    owner_id = (await _users(client, s))[OWNER]["id"]
    headers = _hdr(s)
    one = await client.patch(f"{USERS}/{owner_id}", json={"role": "admin"}, headers=headers)
    two = await client.patch(f"{USERS}/{owner_id}", json={"role": "admin"}, headers=headers)
    assert (one.status_code, two.status_code) == (200, 200)
    assert two.headers["Idempotency-Replayed"] == "true"


# --- invitations ---------------------------------------------------------------------


async def test_invitation_accept_creates_a_user_who_can_log_in(
    client: httpx.AsyncClient, tenant_id: UUID
) -> None:
    s = await _admin(client)
    inv = await _invite(client, s, "Dana@Pplus.local", "owner")
    assert str(inv["invite_token"]).startswith(f"{tenant_id}.")
    assert inv["role"] == "owner"
    # Unauthenticated, no CSRF.
    r = await client.post(
        f"{INVITATIONS}/{inv['invite_token']}/accept",
        json={"full_name": "Dana Levi", "password": "a long enough password"},
    )
    assert r.status_code == 201, r.text
    assert r.json()["email"] == "Dana@Pplus.local"
    assert (r.json()["role"], r.json()["full_name"]) == ("owner", "Dana Levi")
    dana = await login_session(client, email="dana@pplus.local", password="a long enough password")
    assert dana.response.json()["user"]["role"] == "owner"
    assert "Dana@Pplus.local" in await _users(client, s)


async def test_invitation_cannot_be_replayed(client: httpx.AsyncClient) -> None:
    s = await _admin(client)
    inv = await _invite(client, s)
    url = f"{INVITATIONS}/{inv['invite_token']}/accept"
    body = {"full_name": "N N", "password": "a long enough password"}
    assert (await client.post(url, json=body)).status_code == 201
    assert_problem(await client.post(url, json=body), 404, "invitation.invalid")


async def test_invitation_expires_after_24_hours(client: httpx.AsyncClient, clock: Clock) -> None:
    s = await _admin(client)
    inv = await _invite(client, s)
    clock.advance(timedelta(hours=24, seconds=1))
    r = await client.post(
        f"{INVITATIONS}/{inv['invite_token']}/accept",
        json={"full_name": "N N", "password": "a long enough password"},
    )
    assert_problem(r, 404, "invitation.invalid")


async def test_unknown_or_garbled_invitation_token(client: httpx.AsyncClient) -> None:
    body = {"full_name": "N N", "password": "a long enough password"}
    for token in ("nonsense", f"{uuid7()}.nope"):
        r = await client.post(f"{INVITATIONS}/{token}/accept", json=body)
        assert_problem(r, 404, "invitation.invalid")


async def test_bare_token_needs_the_tenant_slug(client: httpx.AsyncClient) -> None:
    s = await _admin(client)
    inv = await _invite(client, s)
    bare = str(inv["invite_token"]).split(".", 1)[1]
    body = {"full_name": "N N", "password": "a long enough password"}
    assert_problem(
        await client.post(f"{INVITATIONS}/{bare}/accept", json=body), 404, "invitation.invalid"
    )
    ok = await client.post(f"{INVITATIONS}/{bare}/accept", json={**body, "tenant_slug": "pplus"})
    assert ok.status_code == 201, ok.text


async def test_short_password_is_a_validation_error(client: httpx.AsyncClient) -> None:
    s = await _admin(client)
    inv = await _invite(client, s)
    r = await client.post(
        f"{INVITATIONS}/{inv['invite_token']}/accept",
        json={"full_name": "N N", "password": "short"},
    )
    assert_problem(r, 422, "validation.failed")


async def test_inviting_an_existing_email_is_a_conflict(client: httpx.AsyncClient) -> None:
    s = await _admin(client)
    r = await client.post(
        INVITATIONS, json={"email": OWNER.upper(), "role": "owner"}, headers=_hdr(s)
    )
    assert_problem(r, 409, "user.email_taken")


async def test_a_new_invitation_revokes_the_earlier_one(client: httpx.AsyncClient) -> None:
    s = await _admin(client)
    first = await _invite(client, s)
    second = await _invite(client, s)
    body = {"full_name": "N N", "password": "a long enough password"}
    r = await client.post(f"{INVITATIONS}/{first['invite_token']}/accept", json=body)
    assert_problem(r, 404, "invitation.invalid")
    r = await client.post(f"{INVITATIONS}/{second['invite_token']}/accept", json=body)
    assert r.status_code == 201


async def test_acceptance_after_the_email_got_a_user_is_a_conflict(
    client: httpx.AsyncClient, uow_factory: UowFactory, tenant_id: UUID
) -> None:
    s = await _admin(client)
    inv = await _invite(client, s, "race@pplus.local")
    await set_password(uow_factory, tenant_id, "race@pplus.local", PASSWORD, "owner")
    r = await client.post(
        f"{INVITATIONS}/{inv['invite_token']}/accept",
        json={"full_name": "N N", "password": "a long enough password"},
    )
    assert_problem(r, 409, "user.email_taken")


# --- reset links ---------------------------------------------------------------------


async def test_reset_link_revokes_sessions_and_sets_a_new_password(
    client: httpx.AsyncClient,
) -> None:
    admin = await _admin(client)
    owner = await _owner(client)
    owner_id = (await _users(client, admin))[OWNER]["id"]
    r = await client.post(
        f"{USERS}/{owner_id}/reset-link", json={"reset_totp": False}, headers=_hdr(admin)
    )
    assert r.status_code == 201, r.text
    token = r.json()["reset_token"]
    # Sessions end when the link is issued.
    assert (await client.get(ME, headers=_cookie(owner))).status_code == 401

    done = await client.post(RESET, json={"token": token, "password": "a brand new password"})
    assert done.status_code == 204, done.text
    assert_problem(
        await client.post(f"{API}/auth/login", json={"email": OWNER, "password": OWNER_PASSWORD}),
        401,
        "auth.invalid_credentials",
    )
    again = await login_session(client, email=OWNER, password="a brand new password")
    assert again.response.status_code == 200


async def test_reset_token_is_single_use_and_expires(
    client: httpx.AsyncClient, clock: Clock
) -> None:
    admin = await _admin(client)
    owner_id = (await _users(client, admin))[OWNER]["id"]

    async def issue() -> httpx.Response:
        return await client.post(
            f"{USERS}/{owner_id}/reset-link", json={"reset_totp": False}, headers=_hdr(admin)
        )

    token = (await issue()).json()["reset_token"]
    body = {"token": token, "password": "a brand new password"}
    assert (await client.post(RESET, json=body)).status_code == 204
    assert_problem(await client.post(RESET, json=body), 404, "auth.reset_invalid")

    stale = (await issue()).json()["reset_token"]
    clock.advance(timedelta(hours=24, seconds=1))
    r = await client.post(RESET, json={"token": stale, "password": "yet another password"})
    assert_problem(r, 404, "auth.reset_invalid")


async def test_new_reset_link_voids_the_previous_one(client: httpx.AsyncClient) -> None:
    admin = await _admin(client)
    owner_id = (await _users(client, admin))[OWNER]["id"]
    one = (
        await client.post(
            f"{USERS}/{owner_id}/reset-link", json={"reset_totp": False}, headers=_hdr(admin)
        )
    ).json()["reset_token"]
    await client.post(
        f"{USERS}/{owner_id}/reset-link", json={"reset_totp": False}, headers=_hdr(admin)
    )
    r = await client.post(RESET, json={"token": one, "password": "a brand new password"})
    assert_problem(r, 404, "auth.reset_invalid")


async def test_garbled_reset_token_and_short_password(client: httpx.AsyncClient) -> None:
    r = await client.post(RESET, json={"token": "garbage", "password": "a brand new password"})
    assert_problem(r, 404, "auth.reset_invalid")
    r = await client.post(RESET, json={"token": f"{uuid7()}.x", "password": "short"})
    assert_problem(r, 422, "validation.failed")


async def test_reset_link_can_turn_totp_off(client: httpx.AsyncClient, clock: Clock) -> None:
    admin = await _admin(client)
    # The owner enrols TOTP.
    owner = await _owner(client)
    enrol = await client.post(f"{API}/auth/totp/enroll", headers=owner.mutating_headers)
    secret = enrol.json()["secret"]
    code = totp.code_at(secret, totp.step_of(clock.now))
    conf = await client.post(
        f"{API}/auth/totp/confirm", json={"code": code}, headers=owner.mutating_headers
    )
    assert conf.status_code == 200, conf.text
    owner_id = (await _users(client, admin))[OWNER]["id"]
    assert (await _users(client, admin))[OWNER]["totp_enabled"] is True

    keep = await client.post(
        f"{USERS}/{owner_id}/reset-link", json={"reset_totp": False}, headers=_hdr(admin)
    )
    assert (await _users(client, admin))[OWNER]["totp_enabled"] is True
    assert keep.status_code == 201
    drop = await client.post(
        f"{USERS}/{owner_id}/reset-link", json={"reset_totp": True}, headers=_hdr(admin)
    )
    assert drop.status_code == 201
    assert (await _users(client, admin))[OWNER]["totp_enabled"] is False
    assert (
        await client.post(
            RESET, json={"token": drop.json()["reset_token"], "password": "a brand new password"}
        )
    ).status_code == 204
    fresh = await login_session(client, email=OWNER, password="a brand new password")
    assert fresh.response.json()["mfa_required"] is False


async def test_reset_link_for_an_unknown_user_is_not_found(client: httpx.AsyncClient) -> None:
    s = await _admin(client)
    r = await client.post(
        f"{USERS}/00000000-0000-7000-8000-000000000000/reset-link",
        json={"reset_totp": False},
        headers=_hdr(s),
    )
    assert_problem(r, 404, "not_found")


async def test_invitation_token_with_another_tenants_prefix_is_invalid(
    client: httpx.AsyncClient, uow_factory: UowFactory
) -> None:
    s = await _admin(client)
    inv = await _invite(client, s)
    secret = str(inv["invite_token"]).split(".", 1)[1]
    r = await client.post(
        f"{INVITATIONS}/{uuid7()}.{secret}/accept",
        json={"full_name": "N N", "password": "a long enough password"},
    )
    assert_problem(r, 404, "invitation.invalid")
