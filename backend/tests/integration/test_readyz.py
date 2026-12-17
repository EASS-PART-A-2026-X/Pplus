from __future__ import annotations

import asyncio
import time
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

import httpx
from sqlalchemy.ext.asyncio import AsyncEngine

from app.platform.readiness import check_ready, expected_head
from tests.conftest import ClientFactory, PgUrls
from tests.helpers import assert_problem

URL = "/api/v1/readyz"


async def test_readyz_ok_at_head(client: httpx.AsyncClient) -> None:
    r = await client.get(URL)
    assert r.status_code == 200
    assert r.json()["status"] == "ready"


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


@asynccontextmanager
async def _stub_ai_service(*, hang: bool) -> AsyncIterator[str]:
    """A local TCP stub: answers GET /health with 200, or accepts and never replies."""

    async def handle(reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
        try:
            await reader.readuntil(b"\r\n\r\n")
            if hang:
                await asyncio.sleep(30)
            writer.write(b"HTTP/1.1 200 OK\r\ncontent-length: 2\r\nconnection: close\r\n\r\n{}")
            await writer.drain()
        except (asyncio.CancelledError, ConnectionError):
            pass
        finally:
            writer.close()

    server = await asyncio.start_server(handle, "127.0.0.1", 0)
    port = server.sockets[0].getsockname()[1]
    try:
        yield f"http://127.0.0.1:{port}"
    finally:
        server.close()


async def test_readyz_reports_ai_service_ok(client_factory: ClientFactory) -> None:
    async with _stub_ai_service(hang=False) as url, client_factory(ai_service_url=url) as c:
        r = await c.get(URL)
    assert r.status_code == 200
    assert r.json() == {"status": "ready", "checks": {"ai_service": "ok"}}


async def test_readyz_stays_200_within_2s_when_ai_service_hangs(
    client_factory: ClientFactory,
) -> None:
    async with _stub_ai_service(hang=True) as url, client_factory(ai_service_url=url) as c:
        started = time.monotonic()
        r = await c.get(URL)
        elapsed = time.monotonic() - started
    assert r.status_code == 200
    assert r.json()["checks"] == {"ai_service": "down"}
    assert elapsed < 2


async def test_readyz_ai_service_unreachable_is_down_not_unready(
    client_factory: ClientFactory,
) -> None:
    async with client_factory(ai_service_url="http://127.0.0.1:9") as c:
        r = await c.get(URL)
    assert r.status_code == 200
    assert r.json()["checks"] == {"ai_service": "down"}


async def test_ready_reports_database_and_disabled_ai(client: httpx.AsyncClient) -> None:
    r = await client.get("/api/v1/ready")
    assert r.status_code == 200
    assert r.json() == {
        "status": "ready",
        "checks": {"database": "ok", "ai_service": "disabled"},
    }


async def test_ready_ai_ok(client_factory: ClientFactory) -> None:
    async with (
        _stub_ai_service(hang=False) as url,
        client_factory(ai_service_url=url, ai_service_secret="s" * 32) as c,
    ):
        r = await c.get("/api/v1/ready")
    assert r.status_code == 200
    assert r.json()["checks"] == {"database": "ok", "ai_service": "ok"}


async def test_ready_ai_degraded_is_still_200(client_factory: ClientFactory) -> None:
    async with client_factory(ai_service_url="http://127.0.0.1:9", ai_service_secret="s" * 32) as c:
        r = await c.get("/api/v1/ready")
    assert r.status_code == 200
    assert r.json()["checks"] == {"database": "ok", "ai_service": "degraded"}


async def test_ready_503_when_db_unreachable(client_nodb: httpx.AsyncClient) -> None:
    body = assert_problem(await client_nodb.get("/api/v1/ready"), 503, "not_ready")
    assert "database" in body["detail"]
