"""EX3 Task 17: the ERP keeps working while the ai-service is down (outage independence)."""

from __future__ import annotations

import httpx

from app.ai_client.breaker import CircuitBreaker
from app.ai_client.client import AiServiceClient
from tests.conftest import ClientFactory, key
from tests.factories import make_item, on_hand, stock_in
from tests.helpers import assert_stream_error
from tests.integration.assistant_support import app_of, new_conversation, send, sse

FAILURES = 5  # the breaker threshold (spec: 5 failures open it for 60 s)


class _DownAiService:
    """A transport on which every request to the ai-service fails to connect."""

    def __init__(self) -> None:
        self.calls = 0

    def handler(self, request: httpx.Request) -> httpx.Response:
        self.calls += 1
        raise httpx.ConnectError("ai-service is down", request=request)


def _install_down(client: httpx.AsyncClient) -> _DownAiService:
    down = _DownAiService()
    app_of(client).state.ai_client = AiServiceClient(
        "http://ai.test",
        "s",
        90,
        breaker=CircuitBreaker(threshold=FAILURES, open_seconds=60),
        transport=httpx.MockTransport(down.handler),
    )
    return down


async def test_crud_and_posting_work_while_the_ai_service_is_down(
    client: httpx.AsyncClient,
) -> None:
    _install_down(client)
    cid = await new_conversation(client)
    assert_stream_error(sse(await send(client, cid)), "assistant.unavailable")

    item = await make_item(client)
    await stock_in(client, item.id, "1", "carton")
    assert await on_hand(client, item.id) == "250"
    assert (await client.get("/api/v1/items")).status_code == 200
    r = await client.post(
        "/api/v1/adjustments",
        json={
            "reason_code": "count_error",
            "lines": [{"item_id": str(item.id), "qty": "1", "uom_code": "unit"}],
        },
        headers=key(),
    )
    assert r.status_code == 201, r.text
    posted = await client.post(
        f"/api/v1/documents/{r.json()['id']}/post",
        json={"version": r.json()["version"]},
        headers=key(),
    )
    assert posted.status_code == 200, posted.text
    assert await on_hand(client, item.id) == "251"


async def test_readyz_is_200_and_reports_the_ai_service_down(
    client: httpx.AsyncClient,
) -> None:
    _install_down(client)
    r = await client.get("/api/v1/readyz")
    assert r.status_code == 200
    assert r.json()["checks"] == {"ai_service": "down"}


async def test_the_sixth_message_hits_the_open_breaker_without_calling_the_service(
    client_factory: ClientFactory,
) -> None:
    client = client_factory()
    down = _install_down(client)
    cid = await new_conversation(client)
    for n in range(FAILURES):
        assert_stream_error(sse(await send(client, cid, f"שאלה {n}")), "assistant.unavailable")
    calls_when_open = down.calls
    assert calls_when_open >= FAILURES  # a failed connect is retried once, so 2 per message

    assert_stream_error(sse(await send(client, cid, "השישית")), "assistant.unavailable")
    assert down.calls == calls_when_open  # the breaker refused it: the stub was not called
