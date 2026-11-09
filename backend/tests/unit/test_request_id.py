from __future__ import annotations

from uuid import UUID

import httpx


async def test_valid_incoming_request_id_is_echoed(client_nodb: httpx.AsyncClient) -> None:
    rid = "0190f5a0-0000-7000-8000-000000000001"
    r = await client_nodb.get("/api/v1/health", headers={"X-Request-Id": rid})
    assert r.headers["X-Request-Id"] == rid


async def test_invalid_incoming_request_id_is_replaced(client_nodb: httpx.AsyncClient) -> None:
    r = await client_nodb.get("/api/v1/health", headers={"X-Request-Id": "nope"})
    assert UUID(r.headers["X-Request-Id"]).version == 7


async def test_missing_request_id_is_generated(client_nodb: httpx.AsyncClient) -> None:
    r = await client_nodb.get("/api/v1/health")
    assert UUID(r.headers["X-Request-Id"]).version == 7


async def test_error_response_carries_request_id(client_nodb: httpx.AsyncClient) -> None:
    rid = "0190f5a0-0000-7000-8000-000000000002"
    r = await client_nodb.get("/api/v1/does-not-exist", headers={"X-Request-Id": rid})
    assert r.headers["X-Request-Id"] == rid
