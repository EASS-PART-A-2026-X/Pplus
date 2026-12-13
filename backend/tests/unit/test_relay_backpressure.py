"""The browser relay never blocks the producer: text deltas are merged while the browser lags."""

from __future__ import annotations

import asyncio
import math

import anyio

from app.modules.assistant.runner import _BUFFER, _Relay
from app.modules.assistant.schemas import RelayEvent


def delta(text: str) -> RelayEvent:
    return RelayEvent("text_delta", {"type": "text_delta", "text": text})


def tool(name: str) -> RelayEvent:
    return RelayEvent("tool_start", {"type": "tool_start", "tool": name, "label_he": name})


def make() -> tuple[_Relay, anyio.abc.ObjectReceiveStream[RelayEvent]]:
    send, receive = anyio.create_memory_object_stream[RelayEvent](math.inf)
    return _Relay(send), receive


def drain(receive: anyio.abc.ObjectReceiveStream[RelayEvent]) -> list[RelayEvent]:
    out: list[RelayEvent] = []
    while True:
        try:
            out.append(receive.receive_nowait())  # type: ignore[attr-defined]
        except (anyio.WouldBlock, anyio.EndOfStream):
            return out


async def test_a_reader_that_keeps_up_gets_every_delta_unmerged() -> None:
    relay, receive = make()
    for piece in ("a", "b", "c"):
        await relay.push(delta(piece))
    relay.close()
    assert [e.data["text"] for e in drain(receive)] == ["a", "b", "c"]


async def test_a_stalled_reader_never_blocks_the_producer_and_loses_no_text() -> None:
    relay, receive = make()
    pieces = [f"w{i} " for i in range(20_000)]

    async def produce() -> None:
        for piece in pieces:
            await relay.push(delta(piece))
        await relay.push(RelayEvent("done", {"type": "done"}))
        relay.close()

    await asyncio.wait_for(produce(), timeout=5)  # nobody reads meanwhile
    events = drain(receive)
    assert events[-1].event == "done"
    deltas = [e for e in events if e.event == "text_delta"]
    assert len(deltas) <= _BUFFER + 2  # merged, not one event per piece
    assert "".join(str(e.data["text"]) for e in deltas) == "".join(pieces)


async def test_other_events_keep_their_order_relative_to_the_text() -> None:
    relay, receive = make()
    for i in range(_BUFFER + 10):  # fill past the bound so deltas start merging
        await relay.push(tool(f"t{i}"))
    await relay.push(delta("before "))
    await relay.push(delta("tool"))
    await relay.push(tool("last"))
    await relay.push(delta("after"))
    relay.close()
    events = drain(receive)
    names = [e.event for e in events]
    assert names[-2:] == ["tool_start", "text_delta"]
    assert events[-2].data["tool"] == "last"
    tail = "".join(str(e.data["text"]) for e in events if e.event == "text_delta")
    assert tail == "before toolafter"
    assert names.index("text_delta") > names.index("tool_start")


async def test_the_merged_text_is_sent_once_the_reader_catches_up() -> None:
    relay, receive = make()
    for i in range(_BUFFER):
        await relay.push(tool(f"t{i}"))
    await relay.push(delta("held"))  # buffer is full: kept back
    assert all(e.event != "text_delta" for e in drain(receive))
    await relay.push(delta(" back"))  # the reader drained: both go out together
    (event,) = drain(receive)
    assert event.data["text"] == "held back"


async def test_a_gone_reader_is_ignored() -> None:
    relay, receive = make()
    await receive.aclose()
    await relay.push(delta("x"))
    await relay.push(tool("t"))
    relay.close()
