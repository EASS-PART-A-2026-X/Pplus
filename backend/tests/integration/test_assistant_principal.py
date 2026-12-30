"""The delegation token as a Principal, and the assistant scope allow-list (EX3 Task 2)."""

from __future__ import annotations

import time
from typing import Annotated
from uuid import UUID

import httpx
import pytest
from fastapi import APIRouter, Depends
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from app.api.deps import get_principal, require_assistant_scope
from app.api.v1.router import api_router
from app.main import create_app
from app.modules.assistant.scope import ASSISTANT_ALLOWED
from app.modules.assistant.token import DelegationClaims, mint_token
from app.modules.identity.schemas import Principal, Role
from app.platform.ids import uuid7
from app.platform.settings import Settings
from tests.conftest import ClientFactory, key
from tests.factories import make_item
from tests.helpers import assert_problem

SECRET = b"test-assistant-secret-0123456789"
CONVERSATION = uuid7()

probe = APIRouter(prefix="/api/v1/_probe")


@probe.get("/principal")
async def principal_probe(p: Annotated[Principal, Depends(get_principal)]) -> dict[str, str | None]:
    return {
        "user_id": str(p.user_id),
        "tenant_id": str(p.tenant_id),
        "role": p.role,
        "via": p.via,
        "conversation_id": None if p.conversation_id is None else str(p.conversation_id),
    }


# Stands in for the real /assistant routes (not built yet) and carries the scope dependency
# itself: extra routers are mounted on the app, not on `api_router`. That `api_router`
# carries it is pinned by `test_scope_is_applied_to_the_api_router`.
recursion = APIRouter(
    prefix="/api/v1/assistant",
    dependencies=[Depends(require_assistant_scope)],
)


@recursion.get("/conversations")
async def conversations_probe() -> dict[str, str]:
    return {"ok": "yes"}


@pytest.fixture
def extra_routers() -> list[APIRouter]:
    return [probe, recursion]


async def _ids(client: httpx.AsyncClient) -> tuple[UUID, UUID]:
    me = (await client.get("/api/v1/me")).json()
    return UUID(me["id"]), UUID(me["tenant"]["id"])


def _headers(
    user_id: UUID,
    tenant_id: UUID,
    *,
    role: Role = "owner",
    ttl: int = 180,
    secret: bytes = SECRET,
) -> dict[str, str]:
    claims = DelegationClaims(user_id, tenant_id, role, CONVERSATION, int(time.time()) + ttl)
    return {"Authorization": f"Bearer {mint_token(claims, secret)}"}


@pytest.fixture
async def seed_user(client: httpx.AsyncClient) -> tuple[UUID, UUID]:
    return await _ids(client)


async def test_token_acts_as_user(client: httpx.AsyncClient, seed_user: tuple[UUID, UUID]) -> None:
    user_id, tenant_id = seed_user
    r = await client.get("/api/v1/me", headers=_headers(user_id, tenant_id))
    assert r.status_code == 200, r.text
    assert r.json()["id"] == str(user_id)
    p = (await client.get("/api/v1/_probe/principal", headers=_headers(user_id, tenant_id))).json()
    assert p["via"] == "assistant" and p["conversation_id"] == str(CONVERSATION)


async def test_token_works_in_session_mode(
    client_factory: ClientFactory, seed_user: tuple[UUID, UUID]
) -> None:
    user_id, tenant_id = seed_user
    session = client_factory(auth_mode="session")
    r = await session.get("/api/v1/me", headers=_headers(user_id, tenant_id))
    assert r.status_code == 200, r.text
    assert r.json()["id"] == str(user_id)


async def test_expired_token_401(client: httpx.AsyncClient, seed_user: tuple[UUID, UUID]) -> None:
    user_id, tenant_id = seed_user
    r = await client.get("/api/v1/me", headers=_headers(user_id, tenant_id, ttl=-5))
    assert_problem(r, 401, "assistant.token_invalid")


async def test_bad_signature_401(client: httpx.AsyncClient, seed_user: tuple[UUID, UUID]) -> None:
    user_id, tenant_id = seed_user
    r = await client.get("/api/v1/me", headers=_headers(user_id, tenant_id, secret=b"other-secret"))
    assert_problem(r, 401, "assistant.token_invalid")


async def test_unknown_user_401(client: httpx.AsyncClient, seed_user: tuple[UUID, UUID]) -> None:
    _, tenant_id = seed_user
    r = await client.get("/api/v1/me", headers=_headers(uuid7(), tenant_id))
    assert_problem(r, 401, "assistant.token_invalid")


async def test_deactivated_user_401(
    client: httpx.AsyncClient, migrator_engine: AsyncEngine, seed_user: tuple[UUID, UUID]
) -> None:
    user_id, tenant_id = seed_user
    headers = _headers(user_id, tenant_id)
    assert (await client.get("/api/v1/me", headers=headers)).status_code == 200
    async with migrator_engine.begin() as conn:
        await conn.execute(
            text("SELECT set_config('app.tenant_id', :t, true)"), {"t": str(tenant_id)}
        )
        await conn.execute(
            text('UPDATE "user" SET is_active = false WHERE id = :i'), {"i": user_id}
        )
    try:
        r = await client.get("/api/v1/me", headers=headers)
        assert_problem(r, 401, "assistant.token_invalid")
    finally:
        async with migrator_engine.begin() as conn:
            await conn.execute(
                text("SELECT set_config('app.tenant_id', :t, true)"), {"t": str(tenant_id)}
            )
            await conn.execute(
                text('UPDATE "user" SET is_active = true WHERE id = :i'), {"i": user_id}
            )


async def test_token_of_another_tenant_never_resolves_this_users(
    client: httpx.AsyncClient, seed_user: tuple[UUID, UUID]
) -> None:
    user_id, _ = seed_user
    r = await client.get("/api/v1/me", headers=_headers(user_id, uuid7()))
    assert_problem(r, 401, "assistant.token_invalid")


async def test_unconfigured_secret_rejects_tokens(
    client_factory: ClientFactory, seed_user: tuple[UUID, UUID]
) -> None:
    user_id, tenant_id = seed_user
    c = client_factory(assistant_token_secret="")
    r = await c.get("/api/v1/me", headers=_headers(user_id, tenant_id))
    assert_problem(r, 401, "assistant.token_invalid")


async def test_token_cannot_reach_admin(
    client: httpx.AsyncClient, seed_user: tuple[UUID, UUID]
) -> None:
    h = {**_headers(*seed_user), **key()}
    r = await client.post("/api/v1/admin/ledger/rebuild", headers=h)
    assert_problem(r, 403, "assistant.scope_denied")
    r = await client.post("/api/v1/admin/idempotency/purge", headers=h)
    assert_problem(r, 403, "assistant.scope_denied")
    # The ledger check is in the assistant's scope since WS5b, but the user's live role still
    # applies (B4): the seeded user is an owner, and /admin/* needs the admin role.
    r = await client.get("/api/v1/admin/ledger/checks", headers=_headers(*seed_user))
    assert_problem(r, 403, "auth.forbidden")


async def test_token_cannot_change_tenant_settings(
    client: httpx.AsyncClient, seed_user: tuple[UUID, UUID]
) -> None:
    r = await client.patch(
        "/api/v1/tenant/rules", json={}, headers={**_headers(*seed_user), **key()}
    )
    assert_problem(r, 403, "assistant.scope_denied")


async def test_token_cannot_delete(client: httpx.AsyncClient, seed_user: tuple[UUID, UUID]) -> None:
    item = await make_item(client)
    r = await client.delete(f"/api/v1/items/{item.id}", headers={**_headers(*seed_user), **key()})
    assert_problem(r, 403, "assistant.scope_denied")
    assert (await client.get(f"/api/v1/items/{item.id}")).status_code == 200


async def test_token_cannot_recurse(
    client: httpx.AsyncClient, seed_user: tuple[UUID, UUID]
) -> None:
    r = await client.get("/api/v1/assistant/conversations", headers=_headers(*seed_user))
    assert_problem(r, 403, "assistant.scope_denied")
    ok = await client.get("/api/v1/assistant/conversations")  # a plain user is not restricted
    assert ok.status_code == 200, ok.text


async def test_token_can_adjust(client: httpx.AsyncClient, seed_user: tuple[UUID, UUID]) -> None:
    item = await make_item(client)
    body = {
        "reason_code": "other",
        "notes": "x",
        "lines": [{"item_id": str(item.id), "qty": "3", "uom_code": "unit"}],
    }
    r = await client.post(
        "/api/v1/adjustments", json=body, headers={**_headers(*seed_user), **key()}
    )
    assert r.status_code == 201, r.text


async def test_token_can_read(client: httpx.AsyncClient, seed_user: tuple[UUID, UUID]) -> None:
    await make_item(client)
    r = await client.get("/api/v1/items", headers=_headers(*seed_user))
    assert r.status_code == 200, r.text


async def test_no_token_unchanged(client: httpx.AsyncClient) -> None:
    r = await client.get("/api/v1/me")
    assert r.status_code == 200
    p = (await client.get("/api/v1/_probe/principal")).json()
    assert p["via"] == "user" and p["conversation_id"] is None
    # A non-assistant bearer is not an assistant token and does not change dev mode.
    r = await client.get("/api/v1/me", headers={"Authorization": "Bearer something-else"})
    assert r.status_code == 200


async def test_role_from_db_not_claims(
    client: httpx.AsyncClient,
    second_user_client: httpx.AsyncClient,
    seed_user: tuple[UUID, UUID],
) -> None:
    _, tenant_id = seed_user
    second_id, _ = await _ids(second_user_client)  # role `admin` in the database
    h = _headers(second_id, tenant_id, role="owner")
    p = (await client.get("/api/v1/_probe/principal", headers=h)).json()
    assert p["user_id"] == str(second_id) and p["role"] == "admin"


def _real_operations() -> set[tuple[str, str]]:
    settings = Settings(
        _env_file=None,
        database_url="postgresql+asyncpg://x:x@127.0.0.1:1/x",
        migration_database_url="postgresql+asyncpg://x:x@127.0.0.1:1/x",
    )
    paths = create_app(settings).openapi()["paths"]
    return {
        (method.upper(), path.removeprefix("/api/v1"))
        for path, ops in paths.items()
        for method in ops
        if method != "parameters"
    }


def test_allow_list_matches_real_routes() -> None:
    assert _real_operations() >= ASSISTANT_ALLOWED


def test_every_readable_route_is_allowed_and_nothing_sensitive_is() -> None:
    real = _real_operations()
    excluded = ("/admin/", "/assistant/", "/audit", "/auth/", "/users", "/invitations")
    read_only_admin = {("GET", "/admin/ledger/checks"), ("GET", "/audit")}
    gets = {(m, p) for m, p in real if m == "GET" and not p.startswith(excluded)}
    assert gets <= ASSISTANT_ALLOWED
    allowed_writes = {(m, p) for m, p in ASSISTANT_ALLOWED if m != "GET"}
    dock = "/documents/{document_id}/trucks/{vehicle_id}/dock"
    assert {(m, p) for m, p in allowed_writes if m in ("DELETE", "PUT")} == {
        ("PUT", "/items/{item_id}/units"),
        ("PUT", dock),
        ("DELETE", dock),
    }
    assert {(m, p) for m, p in ASSISTANT_ALLOWED if p.startswith(excluded)} == read_only_admin
    assert not any(p.startswith(("/users", "/tenant/capabilities")) for _, p in allowed_writes)
    assert not any(p.startswith("/tenant") for m, p in allowed_writes)


def test_scope_is_applied_to_the_api_router() -> None:
    assert any(d.dependency is require_assistant_scope for d in api_router.dependencies)
