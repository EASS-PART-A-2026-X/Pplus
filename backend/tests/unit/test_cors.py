from __future__ import annotations

import httpx

ORIGIN = "http://localhost:3000"


async def test_preflight_allows_configured_origin(client_nodb: httpx.AsyncClient) -> None:
    r = await client_nodb.options(
        "/api/v1/items", headers={"Origin": ORIGIN, "Access-Control-Request-Method": "POST"}
    )
    assert r.status_code == 200
    assert r.headers["access-control-allow-origin"] == ORIGIN


async def test_preflight_rejects_other_origin(client_nodb: httpx.AsyncClient) -> None:
    r = await client_nodb.options(
        "/api/v1/items",
        headers={"Origin": "http://evil.test", "Access-Control-Request-Method": "POST"},
    )
    assert "access-control-allow-origin" not in r.headers


async def test_exposes_custom_headers(client_nodb: httpx.AsyncClient) -> None:
    r = await client_nodb.get("/api/v1/health", headers={"Origin": ORIGIN})
    exposed = {h.strip().lower() for h in r.headers["access-control-expose-headers"].split(",")}
    assert {"x-request-id", "idempotency-replayed", "x-total-count", "location"} <= exposed


async def test_500_carries_cors_and_request_id(client_boom: httpx.AsyncClient) -> None:
    r = await client_boom.get("/api/v1/boom", headers={"Origin": ORIGIN})
    assert r.status_code == 500
    assert r.headers["access-control-allow-origin"] == ORIGIN
    assert "X-Request-Id" in r.headers
