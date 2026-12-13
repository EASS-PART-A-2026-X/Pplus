"""The browser relay never stalls the producer: deltas merge, stale text drops, waits bound."""

from __future__ import annotations

import asyncio
from collections.abc import AsyncGenerator
from typing import Any

import anyio
import pytest

from app.ai_client.schemas import (
    AiEvent,
    CallMeta,
    ChatRequest,
    Done,
    ErrorEvent,
    ResumeRequest,
    TextDelta,
    ToolStart,
)
from app.modules.assistant import runner as runner_mod
from app.modules.assistant.runner import _BUFFER, TurnRunner, _Relay
from app.modules.assistant.schemas import RelayEvent, Started
from app.modules.assistant.service import AssistantService


def delta(text: str) -> RelayEvent:
    return RelayEvent("text_delta", {"type": "text_delta", "text": text})


def tool(name: str) -> RelayEvent:
    return RelayEvent("tool_start", {"type": "tool_start", "tool": name, "label_he": name})


def make() -> tuple[_Relay, Any]:
    send, receive = anyio.create_memory_object_stream[RelayEvent](_BUFFER)
    return _Relay(send), receive


def drain(receive: Any) -> list[RelayEvent]:
    out: list[RelayEvent] = []
    while True:
        try:
            out.append(receive.receive_nowait())
        except (anyio.WouldBlock, anyio.EndOfStream):
            return out


@pytest.fixture(autouse=True)
def _fast_push(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(runner_mod, "_PUSH_TIMEOUT_S", 0.05)


async def test_a_reader_that_keeps_up_gets_every_delta_unmerged() -> None:
    relay, receive = make()
    for piece in ("a", "b", "c"):
        await relay.push(delta(piece))
    assert [e.data["text"] for e in drain(receive)] == ["a", "b", "c"]


async def test_a_stalled_reader_never_blocks_deltas() -> None:
    relay, receive = make()
    await asyncio.wait_for(_push_all(relay, [f"w{i} " for i in range(20_000)]), timeout=2)
    assert len(drain(receive)) == _BUFFER  # the rest is merged, not queued


async def _push_all(relay: _Relay, pieces: list[str]) -> None:
    for piece in pieces:
        await relay.push(delta(piece))


async def test_merged_text_goes_out_with_the_next_delta_once_the_reader_catches_up() -> None:
    relay, receive = make()
    for i in range(_BUFFER):
        await relay.push(delta(f"{i},"))
    await relay.push(delta("held"))
    drain(receive)
    await relay.push(delta(" back"))
    (event,) = drain(receive)
    assert event.data["text"] == "held back"


async def test_stale_text_is_dropped_before_a_tool_step_or_the_final_event() -> None:
    relay, receive = make()
    for _ in range(_BUFFER):
        await relay.push(delta("x"))
    await relay.push(delta("stale"))
    drain(receive)
    await relay.push(tool("t"))
    await relay.push(delta("fresh"))
    events = drain(receive)
    assert [e.event for e in events] == ["tool_start", "text_delta"]
    assert events[1].data["text"] == "fresh"


async def test_queued_is_dropped_while_the_buffer_is_full() -> None:
    relay, receive = make()
    for _ in range(_BUFFER):
        await relay.push(delta("x"))
    await asyncio.wait_for(relay.push(RelayEvent("queued", {"type": "queued", "position": 2})), 1)
    assert all(e.event != "queued" for e in drain(receive))


async def test_other_events_wait_a_bounded_time_then_the_browser_is_treated_as_gone() -> None:
    relay, receive = make()
    for _ in range(_BUFFER):
        await relay.push(delta("x"))
    await asyncio.wait_for(relay.push(tool("t")), 1)  # waits ~0.05 s, then gives up
    drain(receive)
    await relay.push(tool("later"))  # ignored: the browser is gone
    assert drain(receive) == []


async def test_a_gone_reader_is_ignored() -> None:
    relay, receive = make()
    await receive.aclose()
    await relay.push(delta("x"))
    await relay.push(tool("t"))
    relay.close()


# ---- the turn is stored whatever the browser does ---------------------------------------------

META = CallMeta(
    agent="assistant", prompt_version="v", model="m", input_tokens=1, output_tokens=1, latency_ms=1
)


class _Ai:
    def __init__(self, events: list[AiEvent]) -> None:
        self._events = events

    async def chat(self, req: ChatRequest) -> AsyncGenerator[AiEvent]:
        for event in self._events:
            yield event

    async def resume(self, req: ResumeRequest) -> AsyncGenerator[AiEvent]:
        for event in self._events:
            yield event

    async def aclose(self) -> None:
        return None


async def _run(events: list[AiEvent], monkeypatch: pytest.MonkeyPatch) -> list[Any]:
    stored: list[Any] = []

    async def finish_turn(*args: Any, **_kw: Any) -> dict[str, Any]:
        stored.append(args[3])  # the outcome
        return {"type": "done", "text": "t", "invalidates": []}

    monkeypatch.setattr(AssistantService, "finish_turn", finish_turn)
    runner = TurnRunner(None, lambda: _Ai(events), _Settings())  # type: ignore[arg-type]
    started = Started.__new__(Started)
    object.__setattr__(started, "turn_id", None)
    object.__setattr__(started, "principal", None)
    object.__setattr__(started, "request", ChatRequest(history=[], message="x", token="t"))
    runner.start(started)  # nobody reads the stream
    await runner.drain(10)
    return stored


class _Settings:
    ai_service_timeout_seconds = 5


async def test_a_browser_that_never_reads_cannot_turn_a_done_turn_into_a_timeout(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    events: list[AiEvent] = [ToolStart(tool="t", label_he="t")]
    events += [TextDelta(text=f"w{i} ") for i in range(1000)]
    final = Done(new_messages=[], text="all", invalidates=[], results=[], meta=META)
    stored = await _run([*events, final], monkeypatch)
    assert stored == [final]  # stored as completed, not interrupted


async def test_an_error_event_is_stored_as_is_with_a_stalled_browser(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    error = ErrorEvent(code="assistant.busy", meta=META)
    stored = await _run([*[TextDelta(text="x") for _ in range(500)], error], monkeypatch)
    assert stored == [error]
