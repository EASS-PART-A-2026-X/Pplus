from __future__ import annotations

import httpx
import structlog


async def test_authenticated_request_logs_tenant_and_user(client: httpx.AsyncClient) -> None:
    with structlog.testing.capture_logs() as logs:
        r = await client.get("/api/v1/tenant/rules")
    assert r.status_code == 200
    [ev] = [e for e in logs if e["event"] == "request.completed"]
    assert ev["request_id"] == r.headers["X-Request-Id"]
    assert ev["path"] == "/api/v1/tenant/rules"
    assert ev["status"] == 200
    assert ev["tenant_id"]
    assert ev["user_id"]
