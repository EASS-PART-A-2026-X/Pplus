from __future__ import annotations

import asyncio
import json
from collections.abc import AsyncIterator, Callable
from contextlib import asynccontextmanager
from typing import Any

import httpx
import pytest

from app.ai_client.breaker import CircuitBreaker, Permit
from app.ai_client.client import AiServiceClient
from app.ai_client.schemas import (
    ApprovalRequired,
    ChatRequest,
    Decision,
    Done,
    ErrorEvent,
    Queued,
    ResumeRequest,
    ToolEnd,
    ToolStart,
)
from app.platform.errors import ServiceUnavailable

META: dict[str, Any] = {
    "agent": "assistant",
    "prompt_version": "assistant.v1",
    "model": "m",
    "input_tokens": 1,
    "output_tokens": 2,
    "latency_ms": 3,
}
PREVIEW = {
    "title_he": "ת",
    "title_en": "t",
    "lines": [{"label_he": "כמות", "before": "1", "after": "2"}],
    "bound_versions": {"a": 1},
    "invalidates": ["items"],
    "confirm_label_he": "אשר",
}
EVENTS: list[dict[str, Any]] = [
    {"type": "tool_start", "tool": "search_items", "label_he": "מחפש"},
    {"type": "tool_end", "tool": "search_items", "ok": True},
    {
        "type": "approval_required",
        "new_messages": [{"kind": "response"}],
        "actions": [{"tool_call_id": "c1", "tool": "adjust_stock", "args": {}, "preview": PREVIEW}],
        "meta": META,
    },
    {
        "type": "done",
        "new_messages": [],
        "text": "שלום",
        "invalidates": [],
        "results": [{"tool_call_id": "c1", "ok": True, "document_number": "A-1"}],
        "meta": META,
    },
    {"type": "error", "code": "assistant.turn_limit", "meta": None},
]


def frame(event: dict[str, Any]) -> str:
    return f"event: {event['type']}\r\ndata: {json.dumps(event, ensure_ascii=False)}\r\n\r\n"


def sse(events: list[dict[str, Any]], *, ping: bool = False) -> httpx.Response:
    body = (": ping\r\n\r\n" if ping else "") + "".join(frame(e) for e in events)
    return httpx.Response(
        200, headers={"content-type": "text/event-stream"}, content=body.encode("utf-8")
    )


CHAT = ChatRequest(history=[], message="hi", token="tok")
RESUME = ResumeRequest(
    history=[],
    decisions=[
        Decision(
            tool_call_id="c1",
            approved=True,
            conversation_id="0192f0e0-0000-7000-8000-000000000001",
            bound_versions={"a": 1},
        )
    ],
    token="tok",
)


def make(
    handler: Callable[[httpx.Request], Any],
    *,
    breaker: CircuitBreaker | None = None,
    timeout: int = 90,
    secret: str = "s3cret",
) -> AiServiceClient:
    return AiServiceClient(
        "http://ai",
        secret,
        timeout,
        breaker=breaker,
        transport=httpx.MockTransport(handler),
    )


async def collect(it: AsyncIterator[Any]) -> list[Any]:
    return [e async for e in it]


@pytest.mark.parametrize(
    ("index", "kind"),
    [(0, ToolStart), (1, ToolEnd), (2, ApprovalRequired), (3, Done), (4, ErrorEvent)],
)
async def test_chat_parses_each_event_type_and_sends_secret(index: int, kind: type) -> None:
    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        # Non-terminal events are followed by a terminal one; the stream ends at the terminal.
        tail = [] if index >= 2 else [EVENTS[3]]
        return sse([EVENTS[index], *tail], ping=True)

    events = await collect(make(handler).chat(CHAT))
    assert isinstance(events[0], kind)
    assert seen[0].url.path == "/v1/chat"
    assert seen[0].headers["X-Service-Secret"] == "s3cret"
    assert json.loads(seen[0].content)["message"] == "hi"


async def test_text_delta_and_queued_events_are_parsed() -> None:
    wire: list[dict[str, Any]] = [
        {"type": "queued", "position": 2},
        {"type": "text_delta", "text": "של"},
        {"type": "text_delta", "text": "ום"},
        EVENTS[3],
    ]
    events = await collect(make(lambda _r: sse(wire)).chat(CHAT))
    assert [e.type for e in events] == ["queued", "text_delta", "text_delta", "done"]
    assert events[0].position == 2
    assert events[1].text == "של"


@pytest.mark.parametrize("position", [0, -1])
def test_queued_position_must_be_at_least_one(position: int) -> None:
    with pytest.raises(ValueError, match="greater than or equal to 1"):
        Queued(position=position)


async def test_a_whole_turn_streams_in_order_and_stops_at_the_terminal_event() -> None:
    events = await collect(make(lambda _r: sse(EVENTS)).chat(CHAT))
    assert [type(e) for e in events] == [ToolStart, ToolEnd, ApprovalRequired]
    assert events[2].actions[0].preview.lines[0].after == "2"


async def test_resume_posts_to_resume_path() -> None:
    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return sse(EVENTS[3:4])

    events = await collect(make(handler).resume(RESUME))
    assert isinstance(events[0], Done)
    assert seen[0].url.path == "/v1/chat/resume"


async def test_multiline_data_comments_and_other_fields_are_tolerated() -> None:
    # Multiple `data:` lines join with a newline, which is insignificant JSON whitespace here.
    body = (
        'id: 7\nretry: 1000\nevent: tool_end\ndata: {"type": "tool_end",\n'
        'data: "tool": "t", "ok": true}\n\n' + frame(EVENTS[3])
    )
    events = await collect(make(lambda _r: httpx.Response(200, content=body.encode())).chat(CHAT))
    assert isinstance(events[0], ToolEnd)
    assert isinstance(events[1], Done)


async def test_chat_retries_once_on_connect_error() -> None:
    calls = 0

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal calls
        calls += 1
        if calls == 1:
            raise httpx.ConnectError("refused", request=request)
        return sse(EVENTS[3:4])

    assert isinstance((await collect(make(handler).chat(CHAT)))[0], Done)
    assert calls == 2


async def test_chat_retries_once_on_connect_timeout_then_gives_up() -> None:
    calls = 0

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal calls
        calls += 1
        raise httpx.ConnectTimeout("slow", request=request)

    breaker = CircuitBreaker()
    with pytest.raises(ServiceUnavailable) as exc:
        await collect(make(handler, breaker=breaker).chat(CHAT))
    assert exc.value.code == "assistant.unavailable"
    assert calls == 2


async def test_chat_does_not_retry_read_timeout() -> None:
    calls = 0

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal calls
        calls += 1
        raise httpx.ReadTimeout("slow", request=request)

    with pytest.raises(ServiceUnavailable):
        await collect(make(handler).chat(CHAT))
    assert calls == 1


async def test_resume_retries_connect_error_but_not_connect_timeout() -> None:
    calls = 0

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal calls
        calls += 1
        if calls == 1:
            raise httpx.ConnectError("refused", request=request)
        return sse(EVENTS[3:4])

    assert isinstance((await collect(make(handler).resume(RESUME)))[0], Done)
    assert calls == 2

    calls = 0

    def timeout_handler(request: httpx.Request) -> httpx.Response:
        nonlocal calls
        calls += 1
        raise httpx.ConnectTimeout("slow", request=request)

    with pytest.raises(ServiceUnavailable):
        await collect(make(timeout_handler).resume(RESUME))
    assert calls == 1


@pytest.mark.parametrize("exc", [httpx.ReadTimeout, httpx.RemoteProtocolError])
async def test_resume_never_retries_read_timeout_or_protocol_error(
    exc: type[httpx.TransportError],
) -> None:
    calls = 0

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal calls
        calls += 1
        raise exc("boom", request=request)

    with pytest.raises(ServiceUnavailable):
        await collect(make(handler).resume(RESUME))
    assert calls == 1


async def test_breaker_opens_after_five_failures_and_stops_calling() -> None:
    calls = 0

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal calls
        calls += 1
        return httpx.Response(503)

    client = make(handler)
    for _ in range(5):
        with pytest.raises(ServiceUnavailable):
            await collect(client.chat(CHAT))
    assert calls == 5
    with pytest.raises(ServiceUnavailable) as exc:
        await collect(client.chat(CHAT))
    assert exc.value.code == "assistant.unavailable"
    assert calls == 5


async def test_error_event_and_4xx_do_not_count_as_breaker_failures() -> None:
    responses = [sse(EVENTS[4:5]), httpx.Response(422)]

    def handler(request: httpx.Request) -> httpx.Response:
        return responses.pop(0)

    breaker = CircuitBreaker(threshold=1)
    client = make(handler, breaker=breaker)
    events = await collect(client.chat(CHAT))
    assert isinstance(events[0], ErrorEvent)
    with pytest.raises(ServiceUnavailable):
        await collect(client.chat(CHAT))
    assert breaker.allow()


async def test_stream_ending_without_terminal_event_is_a_failure() -> None:
    breaker = CircuitBreaker(threshold=1)
    client = make(lambda _r: sse(EVENTS[:2]), breaker=breaker)
    with pytest.raises(ServiceUnavailable):
        await collect(client.chat(CHAT))
    assert not breaker.allow()


async def test_unparseable_event_is_a_failure() -> None:
    body = b"event: done\ndata: {not json}\n\n"
    breaker = CircuitBreaker(threshold=1)
    client = make(lambda _r: httpx.Response(200, content=body), breaker=breaker)
    with pytest.raises(ServiceUnavailable):
        await collect(client.chat(CHAT))
    assert not breaker.allow()


async def test_consumer_leaving_before_a_terminal_event_gives_no_verdict_and_frees_the_probe() -> (
    None
):
    clock = [0]
    breaker = CircuitBreaker(threshold=1, open_seconds=60, now=lambda: clock[0])
    breaker.record_failure()
    clock[0] = 60  # half-open: the next call is the probe
    client = make(lambda _r: sse(EVENTS), breaker=breaker)
    stream = client.chat(CHAT)
    assert isinstance(await anext(stream), ToolStart)
    await stream.aclose()
    assert breaker.allow()  # the probe slot was released, the circuit is still open


async def test_breaking_right_after_the_terminal_event_records_success() -> None:
    clock = [0]
    breaker = CircuitBreaker(threshold=2, open_seconds=60, now=lambda: clock[0])
    breaker.record_failure()
    client = make(lambda _r: sse(EVENTS[3:4]), breaker=breaker)
    async for event in client.chat(CHAT):
        if isinstance(event, Done):
            break
    breaker.record_failure()  # the streak was reset, so one more failure does not open it
    assert breaker.allow()

    # Half-open: a probe that stops at its terminal event closes the circuit.
    breaker = CircuitBreaker(threshold=1, open_seconds=60, now=lambda: clock[0])
    breaker.record_failure()
    clock[0] = 60
    client = make(lambda _r: sse(EVENTS[3:4]), breaker=breaker)
    async for event in client.chat(CHAT):
        if isinstance(event, Done):
            break
    assert breaker.allow()
    assert breaker.allow()  # closed, not a single-probe state


@pytest.mark.parametrize("terminal", [EVENTS[2], EVENTS[4]])
async def test_every_terminal_event_type_records_success(terminal: dict[str, Any]) -> None:
    breaker = CircuitBreaker(threshold=2)
    breaker.record_failure()
    client = make(lambda _r: sse([terminal]), breaker=breaker)
    stream = client.chat(CHAT)
    await anext(stream)
    await stream.aclose()
    breaker.record_failure()
    assert breaker.allow()


async def test_events_after_the_terminal_event_are_ignored() -> None:
    body = frame(EVENTS[3]) + "event: done\ndata: {garbage\n\n"
    events = await collect(make(lambda _r: httpx.Response(200, content=body.encode())).chat(CHAT))
    assert len(events) == 1


async def test_no_repost_after_an_event_was_yielded() -> None:
    calls = 0

    class _CutAfterFirst(httpx.AsyncByteStream):
        async def __aiter__(self) -> AsyncIterator[bytes]:
            yield frame(EVENTS[0]).encode("utf-8")
            raise httpx.ConnectError("reset")

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal calls
        calls += 1
        return httpx.Response(200, stream=_CutAfterFirst())

    stream = make(handler).chat(CHAT)
    assert isinstance(await anext(stream), ToolStart)
    with pytest.raises(ServiceUnavailable):
        await anext(stream)
    assert calls == 1


class _SlowStream(httpx.AsyncByteStream):
    """Holds the response back before the first event, like an Ollama model loading."""

    def __init__(self, delay: float) -> None:
        self.delay = delay

    async def __aiter__(self) -> AsyncIterator[bytes]:
        await asyncio.sleep(self.delay)
        yield frame(EVENTS[3]).encode("utf-8")


def test_http_client_timeouts_are_the_configured_ones() -> None:
    t = make(lambda _r: httpx.Response(200), timeout=90)._http.timeout
    assert (t.connect, t.read, t.write, t.pool) == (5, 90, 90, 90)


class _CountingBreaker(CircuitBreaker):
    def __init__(self) -> None:
        super().__init__()
        self.failures = 0
        self.successes = 0

    def record_failure(self, permit: Permit | None = None) -> None:
        self.failures += 1
        super().record_failure(permit)

    def record_success(self, permit: Permit | None = None) -> None:
        self.successes += 1
        super().record_success(permit)


@asynccontextmanager
async def _slow_ai_service(delay: float) -> AsyncIterator[str]:
    """A real socket that answers a turn only after `delay` seconds (model loading)."""

    async def handle(reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
        try:
            head = (await reader.readuntil(b"\r\n\r\n")).decode("latin-1").lower()
            length = int(head.split("content-length:")[1].split("\r\n")[0])
            await reader.readexactly(length)
            await asyncio.sleep(delay)
            body = frame(EVENTS[3]).encode("utf-8")
            writer.write(
                b"HTTP/1.1 200 OK\r\ncontent-type: text/event-stream\r\n"
                b"connection: close\r\ncontent-length: " + str(len(body)).encode() + b"\r\n\r\n"
            )
            writer.write(body)
            await writer.drain()
        except (asyncio.CancelledError, ConnectionError, asyncio.IncompleteReadError):
            pass
        finally:
            writer.close()

    server = await asyncio.start_server(handle, "127.0.0.1", 0)
    try:
        yield f"http://127.0.0.1:{server.sockets[0].getsockname()[1]}"
    finally:
        server.close()


async def test_slow_first_event_within_the_read_timeout_succeeds_without_a_failure() -> None:
    # Review Focus 5 (scaled: read timeout 1 s, first frame after 0.5 s).
    breaker = _CountingBreaker()
    async with _slow_ai_service(0.5) as url:
        client = AiServiceClient(url, "s", 1, breaker=breaker)
        events = await collect(client.chat(CHAT))
        await client.aclose()
    assert isinstance(events[0], Done)
    assert (breaker.failures, breaker.successes) == (0, 1)
    assert breaker.allow()


async def test_first_event_after_the_read_timeout_fails_with_exactly_one_breaker_failure() -> None:
    breaker = _CountingBreaker()
    async with _slow_ai_service(1.5) as url:
        client = AiServiceClient(url, "s", 1, breaker=breaker)
        with pytest.raises(ServiceUnavailable):
            await collect(client.chat(CHAT))
        await client.aclose()
    assert (breaker.failures, breaker.successes) == (1, 0)


async def test_secret_header_omitted_when_unset() -> None:
    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return sse(EVENTS[3:4])

    await collect(make(handler, secret="").chat(CHAT))
    assert "X-Service-Secret" not in seen[0].headers


async def test_health_ok_and_down() -> None:
    assert await make(lambda _r: httpx.Response(200, json={"status": "ok"})).health() is True
    assert await make(lambda _r: httpx.Response(500)).health() is False

    def refuse(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("refused", request=request)

    assert await make(refuse).health() is False


async def test_health_gives_up_after_its_timeout_when_the_service_hangs() -> None:
    async def hang(request: httpx.Request) -> httpx.Response:
        await asyncio.sleep(30)
        return httpx.Response(200)

    client = make(hang)
    client.health_timeout = 0.05
    assert await client.health() is False


async def test_aclose_closes_the_http_client() -> None:
    client = make(lambda _r: httpx.Response(200))
    await client.aclose()
    assert await client.health() is False
