from __future__ import annotations

import httpx
from sqlalchemy.ext.asyncio import AsyncEngine

from app.platform.readiness import check_ready, expected_head
from tests.conftest import ClientFactory, PgUrls
from tests.helpers import assert_problem

URL = "/api/v1/readyz"


async def test_readyz_ok_at_head(client: httpx.AsyncClient) -> None:
    r = await client.get(URL)
    assert r.status_code == 200
    assert r.json() == {"status": "ready"}


async def test_readyz_503_when_migrations_behind(
    client_factory: ClientFactory, fresh_db_url: PgUrls
) -> None:
    async with client_factory(database_url=fresh_db_url.app_url) as c:
        r = await c.get(URL)
    # A brand-new database has no alembic_version table (or no access to it).
    body = assert_problem(r, 503, "not_ready")
    assert "migrations" in body["detail"]
    assert "postgresql" not in r.text


async def test_readyz_503_when_db_unreachable(client_nodb: httpx.AsyncClient) -> None:
    r = await client_nodb.get(URL)
    body = assert_problem(r, 503, "not_ready")
    assert "database" in body["detail"]
    assert "127.0.0.1" not in r.text


async def test_health_200_without_db(client_nodb: httpx.AsyncClient) -> None:
    assert (await client_nodb.get("/api/v1/health")).status_code == 200


async def test_check_ready_reports_stale_version(
    migrated_db: PgUrls, app_engine: AsyncEngine
) -> None:
    assert await check_ready(app_engine, expected_head()) == []
    assert await check_ready(app_engine, "0000_not_the_head") == ["migrations"]
