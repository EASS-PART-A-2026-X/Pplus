from __future__ import annotations

import httpx
import structlog


def _completed(logs: list[structlog.typing.EventDict]) -> list[structlog.typing.EventDict]:
    return [e for e in logs if e["event"] == "request.completed"]


async def test_one_completed_line_with_context(client_nodb: httpx.AsyncClient) -> None:
    with structlog.testing.capture_logs() as logs:
        r = await client_nodb.get("/api/v1/health?token=s3cret")
    [ev] = _completed(logs)
    assert ev["request_id"] == r.headers["X-Request-Id"]
    assert ev["method"] == "GET"
    assert ev["path"] == "/api/v1/health"
    assert ev["status"] == 200
    assert isinstance(ev["duration_ms"], int)
    assert "tenant_id" not in ev
    assert "user_id" not in ev
    assert "s3cret" not in repr(logs)


async def test_sensitive_headers_never_logged(client_nodb: httpx.AsyncClient) -> None:
    with structlog.testing.capture_logs() as logs:
        await client_nodb.get(
            "/api/v1/health",
            headers={
                "Authorization": "Bearer hunter2",
                "Cookie": "sid=hunter2",
                "Idempotency-Key": "k-hunter2",
            },
        )
    assert "hunter2" not in repr(logs)


async def test_unknown_route_logged_with_404(client_nodb: httpx.AsyncClient) -> None:
    with structlog.testing.capture_logs() as logs:
        await client_nodb.get("/api/v1/does-not-exist")
    [ev] = _completed(logs)
    assert ev["status"] == 404


async def test_unhandled_error_logged_once_as_500(client_boom: httpx.AsyncClient) -> None:
    with structlog.testing.capture_logs() as logs:
        r = await client_boom.get("/api/v1/boom")
    assert r.status_code == 500
    [ev] = _completed(logs)
    assert ev["status"] == 500
    assert ev["request_id"] == r.headers["X-Request-Id"]
    assert len([e for e in logs if e.get("exc_info")]) <= 1
