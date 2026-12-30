"""Principal / TenantContext / UoW dependencies, through probe routes mounted only in tests.

The real protected routes arrive in Task 1.6; these probes exercise the same dependencies.
"""

from __future__ import annotations

from collections.abc import Callable
from types import SimpleNamespace
from typing import Annotated, Any, cast
from uuid import UUID

import httpx
import pytest
from fastapi import APIRouter, Depends, Request
from pydantic import ValidationError
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from app.api.deps import (
    UowDep,
    get_principal,
    get_tenant_ctx,
    require_capability,
)
from app.main import create_app
from app.modules.identity.schemas import Principal
from app.modules.tenant.capabilities import PROFILES, Capability, Profile
from app.modules.tenant.context import TenantContext
from app.modules.tenant.rules import Rules
from app.platform.db import UnitOfWork
from app.platform.errors import AppError
from app.platform.messages import DEFAULT_TERMINOLOGY
from app.platform.settings import Settings
from tests.conftest import PgUrls, app_settings
from tests.helpers import assert_problem

ClientFactory = Callable[..., httpx.AsyncClient]

probe = APIRouter(prefix="/api/v1/_probe")


@probe.get("/principal")
async def principal_probe(p: Annotated[Principal, Depends(get_principal)]) -> dict[str, str]:
    return {"user_id": str(p.user_id), "tenant_id": str(p.tenant_id), "role": p.role}


@probe.get("/ctx")
async def ctx_probe(ctx: Annotated[TenantContext, Depends(get_tenant_ctx)]) -> dict[str, Any]:
    return {
        "tenant_id": str(ctx.tenant_id),
        "profile": ctx.profile.value,
        "capabilities": sorted(c.value for c in ctx.capabilities),
        "rules": ctx.rules.model_dump(mode="json"),
        "terminology": ctx.terminology,
    }


@probe.get("/lots", dependencies=[Depends(require_capability(Capability.lots))])
async def lots_probe() -> dict[str, str]:
    return {"ok": "lots"}


@probe.get("/barcode", dependencies=[Depends(require_capability(Capability.barcode))])
async def barcode_probe() -> dict[str, str]:
    return {"ok": "barcode"}


@probe.post("/name")
async def rename_probe(uow: UowDep, name: str, fail: bool = False) -> dict[str, str]:
    await uow.session.execute(text("UPDATE tenant SET name_en = :n"), {"n": name})
    if fail:
        raise AppError("validation.failed", 422)
    return {"name_en": name}


@pytest.fixture
def extra_routers() -> list[APIRouter]:
    return [probe]


async def _pplus_id(app_engine: AsyncEngine) -> UUID:
    async with app_engine.connect() as c:
        tid = (await c.execute(text("SELECT tenant_id_by_slug('pplus')"))).scalar_one()
    assert isinstance(tid, UUID)
    return tid


async def test_dev_principal_resolves_seeded_admin(
    client: httpx.AsyncClient, app_engine: AsyncEngine
) -> None:
    r = await client.get("/api/v1/_probe/principal")
    assert r.status_code == 200
    body = r.json()
    assert body["role"] == "owner"
    assert body["tenant_id"] == str(await _pplus_id(app_engine))


async def test_session_auth_mode_without_cookie_is_401(client_factory: ClientFactory) -> None:
    c = client_factory(auth_mode="session")
    r = await c.get("/api/v1/_probe/principal")
    assert_problem(r, 401, "auth.unauthenticated")


@pytest.mark.parametrize(
    "overrides",
    [{"dev_user_email": "nobody@pplus.local"}, {"dev_tenant_slug": "nope"}],
)
async def test_unknown_dev_principal_is_503_not_ready(
    client_factory: ClientFactory, overrides: dict[str, str]
) -> None:
    r = await client_factory(**overrides).get("/api/v1/_probe/principal")
    assert_problem(r, 503, "not_ready")
    assert r.json()["check"] == "dev_principal"


async def test_inactive_dev_user_is_503(
    client: httpx.AsyncClient,
    uow_factory: Callable[[UUID | None], UnitOfWork],
    app_engine: AsyncEngine,
) -> None:
    async with uow_factory(await _pplus_id(app_engine)) as uow:
        await uow.session.execute(text('UPDATE "user" SET is_active = false'))
    r = await client.get("/api/v1/_probe/principal")
    assert r.status_code == 503


async def test_tenant_ctx_reflects_seeded_tenant(
    client: httpx.AsyncClient, app_engine: AsyncEngine
) -> None:
    r = await client.get("/api/v1/_probe/ctx")
    assert r.status_code == 200
    body = r.json()
    assert body["tenant_id"] == str(await _pplus_id(app_engine))
    assert body["profile"] == "business"
    assert body["capabilities"] == sorted(c.value for c in PROFILES[Profile.business])
    assert body["rules"] == Rules().model_dump(mode="json")
    assert body["terminology"] == DEFAULT_TERMINOLOGY


async def test_require_capability_off_is_404(client: httpx.AsyncClient) -> None:
    r = await client.get("/api/v1/_probe/lots")
    assert_problem(r, 404, "capability.off")
    assert r.json()["detail"] == "lots"


async def test_require_capability_on_passes(client: httpx.AsyncClient) -> None:
    r = await client.get("/api/v1/_probe/barcode")
    assert r.status_code == 200


async def test_uow_commits_on_success_and_rolls_back_on_error(
    client: httpx.AsyncClient,
    uow_factory: Callable[[UUID | None], UnitOfWork],
    app_engine: AsyncEngine,
) -> None:
    assert (await client.post("/api/v1/_probe/name", params={"name": "Kept"})).status_code == 200
    r = await client.post("/api/v1/_probe/name", params={"name": "Lost", "fail": "true"})
    assert r.status_code == 422
    async with uow_factory(await _pplus_id(app_engine)) as uow:
        name = (await uow.session.execute(text("SELECT name_en FROM tenant"))).scalar_one()
    assert name == "Kept"


async def test_second_user_client_is_another_user_of_the_same_tenant(
    client: httpx.AsyncClient, second_user_client: httpx.AsyncClient
) -> None:
    first = (await client.get("/api/v1/_probe/principal")).json()
    second = (await second_user_client.get("/api/v1/_probe/principal")).json()
    assert second["tenant_id"] == first["tenant_id"]
    assert second["user_id"] != first["user_id"]
    assert second["role"] == "admin"


async def test_second_tenant_client_is_isolated(
    client: httpx.AsyncClient,
    second_tenant_client: httpx.AsyncClient,
    uow_factory: Callable[[UUID | None], UnitOfWork],
) -> None:
    first = (await client.get("/api/v1/_probe/ctx")).json()
    other = (await second_tenant_client.get("/api/v1/_probe/ctx")).json()
    assert other["tenant_id"] != first["tenant_id"]
    # The probe's UPDATE has no WHERE clause: RLS confines each one to its own tenant.
    assert (await client.post("/api/v1/_probe/name", params={"name": "Mine"})).status_code == 200
    r = await second_tenant_client.post("/api/v1/_probe/name", params={"name": "Other"})
    assert r.status_code == 200
    for tenant_id, expected in ((first["tenant_id"], "Mine"), (other["tenant_id"], "Other")):
        async with uow_factory(UUID(tenant_id)) as uow:
            names = (await uow.session.execute(text("SELECT name_en FROM tenant"))).scalars()
            assert list(names) == [expected]


async def test_principal_and_ctx_are_cached_per_request(migrated_db: PgUrls) -> None:
    principal = Principal(user_id=UUID(int=1), tenant_id=UUID(int=2), role="owner")
    ctx = TenantContext(
        tenant_id=UUID(int=2),
        profile=Profile.basic,
        capabilities=frozenset(),
        rules=Rules(),
        terminology={},
    )
    request = cast(Request, SimpleNamespace(state=SimpleNamespace(principal=principal)))
    settings = app_settings(migrated_db, auth_mode="session")
    # A cached principal wins even over session mode: resolution ran earlier in this request.
    assert await get_principal(request, settings) is principal

    request = cast(Request, SimpleNamespace(state=SimpleNamespace(tenant_ctx=ctx)))
    uow = cast(UnitOfWork, object())
    assert await get_tenant_ctx(request, uow) is ctx


def test_app_refuses_dev_auth_in_production(migrated_db: PgUrls) -> None:
    with pytest.raises(ValidationError, match="AUTH_MODE=dev"):
        create_app(
            Settings(
                _env_file=None,
                app_env="production",
                auth_mode="dev",
                database_url=migrated_db.app_url,
                migration_database_url=migrated_db.migrator_url,
            )
        )
