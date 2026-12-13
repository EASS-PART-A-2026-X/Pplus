"""EX3 hardening (WS3): recovery after a known failure, the heartbeat, and stopping a turn."""

from __future__ import annotations

import asyncio
from collections.abc import AsyncGenerator
from datetime import datetime, timedelta
from typing import Any
from uuid import UUID

import httpx
import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from app.ai_client.schemas import (
    AiEvent,
    ChatRequest,
    ErrorEvent,
    ResumeRequest,
    ToolEnd,
    ToolStart,
)
from app.platform.clock import set_clock
from app.platform.errors import ServiceUnavailable
from app.platform.messages import ASSISTANT_CANCELLED_TEXT, ASSISTANT_DENIED_TEXT, MESSAGES
from tests.conftest import FROZEN_T0, ClientFactory, key
from tests.helpers import assert_problem, assert_stream_error, fetch
from tests.integration.assistant_support import (
    app_of,
    assert_valid_history,
    decide,
    done,
    install,
    names,
    new_conversation,
    resume_done,
    resume_raising,
    send,
    sse,
)
from tests.integration.test_assistant_actions import (
    LEASE_LAPSED,
    _actions,
    _calls,
    _messages,
    _resume_started,
    _setup,
    _statuses,
    _turns,
)
from tests.integration.test_assistant_messages import _contents

BASE = "/api/v1/assistant/conversations"


@pytest.fixture(autouse=True)
def _frozen(frozen_clock: datetime) -> None:
    """Every test runs on the frozen clock so leases and the heartbeat window are exact."""


async def _detail(client: httpx.AsyncClient, cid: str) -> dict[str, Any]:
    r = await client.get(f"{BASE}/{cid}")
    assert r.status_code == 200, r.text
    body: dict[str, Any] = r.json()
    return body


# --- a known failure settles the card and unlocks the conversation ----------------------------


async def test_a_known_failure_settles_the_cards_and_unlocks_the_next_message(
    client: httpx.AsyncClient, migrator_engine: AsyncEngine
) -> None:
    cid, fake = await _setup(client, "c1", "c2")

    async def script(req: ResumeRequest) -> AsyncGenerator[AiEvent]:
        yield ErrorEvent(code="assistant.model_unavailable")

    fake.resume_script = script
    events = sse(await decide(client, cid, 1, {"c1": True, "c2": False}))
    assert_stream_error(events, "assistant.model_unavailable")

    rows = await _actions(migrator_engine, cid)
    assert _statuses(rows) == {"c1": "failed", "c2": "denied"}
    assert rows[0]["outcome"] == {
        "ok": False,
        "error_code": "assistant.model_unavailable",
        "document_number": None,
    }
    # The card shows as failed at once, with the reason in Hebrew; the denied one is gone.
    (card,) = (await _detail(client, cid))["pending"]
    assert card["status"] == "failed" and card["unknown"] is False
    assert card["error_code"] == "assistant.model_unavailable"
    assert card["error_message_he"] == MESSAGES["assistant.model_unavailable"][0]

    # No wait for the lease: the very next message goes through, on a valid history.
    assert names(await send(client, cid, "עוד"))[-1] == "done"
    assert_valid_history(fake.chats[-1].history)
    returns = [
        p["content"]
        for m in _contents(await _messages(migrator_engine, cid))
        for p in m["parts"]
        if p["part_kind"] == "tool-return"
    ]
    assert ASSISTANT_DENIED_TEXT in returns
    # A newer message hides the old failure.
    assert (await _detail(client, cid))["pending"] == []


async def test_a_write_still_in_flight_keeps_its_lease_and_stays_unknown(
    client: httpx.AsyncClient, migrator_engine: AsyncEngine
) -> None:
    """The service started the write and never said it ended: it may have run (the unknown rule)."""
    cid, fake = await _setup(client, "c1")

    async def script(req: ResumeRequest) -> AsyncGenerator[AiEvent]:
        yield ToolStart(tool="adjust_stock", label_he="מעדכן")
        yield ErrorEvent(code="assistant.turn_limit")

    fake.resume_script = script
    assert_stream_error(sse(await decide(client, cid, 1, {"c1": True})), "assistant.turn_limit")
    assert _statuses(await _actions(migrator_engine, cid)) == {"c1": "executing"}
    assert_problem(await send(client, cid, "עוד"), 409, "assistant.turn_in_progress")

    set_clock(lambda: LEASE_LAPSED)
    assert names(await send(client, cid, "עוד"))[-1] == "done"
    (row,) = await _actions(migrator_engine, cid)
    assert (row["status"], row["outcome"]) == ("failed", {"unknown": True})
    assert_valid_history(fake.chats[-1].history)


async def test_a_write_that_ended_is_not_in_flight(
    client: httpx.AsyncClient, migrator_engine: AsyncEngine
) -> None:
    cid, fake = await _setup(client, "c1")

    async def script(req: ResumeRequest) -> AsyncGenerator[AiEvent]:
        yield ToolStart(tool="adjust_stock", label_he="מעדכן")
        yield ToolEnd(tool="adjust_stock", ok=False)
        yield ErrorEvent(code="assistant.unavailable")

    fake.resume_script = script
    sse(await decide(client, cid, 1, {"c1": True}))
    assert _statuses(await _actions(migrator_engine, cid)) == {"c1": "failed"}
    assert names(await send(client, cid, "עוד"))[-1] == "done"


async def test_an_open_circuit_settles_the_batch_because_nothing_was_sent(
    client: httpx.AsyncClient, migrator_engine: AsyncEngine
) -> None:
    cid, fake = await _setup(client, "c1", "c2")

    # The breaker refused the call: no cause, nothing reached the service.
    fake.resume_script = resume_raising(ServiceUnavailable("assistant.unavailable", "ai_service"))
    assert_stream_error(
        sse(await decide(client, cid, 1, {"c1": True, "c2": False})), "assistant.unavailable"
    )
    assert _statuses(await _actions(migrator_engine, cid)) == {"c1": "failed", "c2": "denied"}
    assert (await _calls(migrator_engine, cid))[-1]["outcome"] == "circuit_open"
    assert names(await send(client, cid, "עוד"))[-1] == "done"


# --- the heartbeat -----------------------------------------------------------------------------


async def test_the_producer_beats_while_it_runs(
    client_factory: ClientFactory, migrator_engine: AsyncEngine
) -> None:
    client = client_factory(assistant_heartbeat_seconds=1, assistant_heartbeat_stale_seconds=3)
    cid = await new_conversation(client)
    started, release = asyncio.Event(), asyncio.Event()

    async def script(req: ChatRequest) -> AsyncGenerator[AiEvent]:
        started.set()
        await release.wait()
        yield done(req)

    install(client, script)
    first = asyncio.create_task(send(client, cid))
    await started.wait()
    beat_at = FROZEN_T0 + timedelta(seconds=5)
    set_clock(lambda: beat_at)  # what the next beat writes
    async with asyncio.timeout(10):
        while True:
            (turn,) = await _turns(migrator_engine, cid)
            if turn["heartbeat_at"] == beat_at:
                break
            await asyncio.sleep(0.2)
    release.set()
    assert names(await first)[-1] == "done"


# --- stopping a turn ---------------------------------------------------------------------------


async def test_stop_cancels_a_running_turn_and_seals_it(
    client: httpx.AsyncClient, migrator_engine: AsyncEngine
) -> None:
    cid = await new_conversation(client)
    started = asyncio.Event()

    async def script(req: ChatRequest) -> AsyncGenerator[AiEvent]:
        yield ToolStart(tool="search_items", label_he="מחפש")
        started.set()
        await asyncio.Event().wait()  # never ends on its own
        yield done(req)  # pragma: no cover

    fake = install(client, script)
    first = asyncio.create_task(send(client, cid, "שאלה ארוכה"))
    await started.wait()

    stop = await client.post(f"{BASE}/{cid}/cancel", headers=key())
    assert stop.status_code == 200, stop.text
    assert stop.json() == {"status": "cancelling"}
    events = sse(await first)
    assert events[-1] == {"event": "cancelled", "data": {"type": "cancelled"}}

    (turn,) = await _turns(migrator_engine, cid)
    assert (turn["status"], turn["final_event"]) == ("cancelled", {"type": "cancelled"})
    stored = _contents(await _messages(migrator_engine, cid))
    assert [m["parts"][0]["content"] for m in stored] == ["שאלה ארוכה", ASSISTANT_CANCELLED_TEXT]
    assert_valid_history(stored)
    assert [c["outcome"] for c in await _calls(migrator_engine, cid)] == ["cancelled"]

    # The conversation is free at once, and the stopped answer offers no thumbs.
    detail = await _detail(client, cid)
    assert [m["id"] for m in detail["messages"] if m["role"] == "assistant"] == [None]
    fake.script = _answer
    assert names(await send(client, cid, "עוד"))[-1] == "done"
    assert_valid_history(fake.chats[-1].history)


async def _answer(req: ChatRequest) -> AsyncGenerator[AiEvent]:
    yield done(req)


async def test_stop_with_nothing_running_is_idle(client: httpx.AsyncClient) -> None:
    cid = await new_conversation(client)
    r = await client.post(f"{BASE}/{cid}/cancel", headers=key())
    assert (r.status_code, r.json()) == (200, {"status": "idle"})


async def test_stop_is_keyed_and_scoped(
    client: httpx.AsyncClient, second_user_client: httpx.AsyncClient
) -> None:
    cid = await new_conversation(client)
    assert_problem(await client.post(f"{BASE}/{cid}/cancel"), 428, "idempotency.required")
    idem = key()
    first = await client.post(f"{BASE}/{cid}/cancel", headers=idem)
    again = await client.post(f"{BASE}/{cid}/cancel", headers=idem)
    assert again.headers["Idempotency-Replayed"] == "true" and again.json() == first.json()
    other = await second_user_client.post(f"{BASE}/{cid}/cancel", headers=key())
    assert_problem(other, 404, "assistant.conversation_not_found")


async def test_stop_never_cancels_an_approved_write_that_is_executing(
    client: httpx.AsyncClient, migrator_engine: AsyncEngine
) -> None:
    cid, fake = await _setup(client, "c1")
    gate = asyncio.Event()

    async def script(req: ResumeRequest) -> AsyncGenerator[AiEvent]:
        await gate.wait()
        yield resume_done(req)

    fake.resume_script = script
    hung = asyncio.create_task(decide(client, cid, 1, {"c1": True}))
    await _resume_started(fake)
    refused = await client.post(f"{BASE}/{cid}/cancel", headers=key())
    assert_problem(refused, 409, "assistant.cancel_not_allowed")
    gate.set()
    assert names(await hung)[-1] == "done"
    assert _statuses(await _actions(migrator_engine, cid)) == {"c1": "completed"}


async def test_a_stop_requested_in_the_database_is_seen_on_the_next_beat(
    client_factory: ClientFactory, migrator_engine: AsyncEngine
) -> None:
    """The cancel may land on another worker: the flag in the database reaches the producer."""
    client = client_factory(assistant_heartbeat_seconds=1, assistant_heartbeat_stale_seconds=3)
    cid = await new_conversation(client)
    started = asyncio.Event()

    async def script(req: ChatRequest) -> AsyncGenerator[AiEvent]:
        started.set()
        await asyncio.Event().wait()
        yield done(req)  # pragma: no cover

    install(client, script)
    first = asyncio.create_task(send(client, cid))
    await started.wait()
    async with migrator_engine.begin() as conn:
        await conn.execute(
            text("UPDATE assistant_turn SET cancel_requested = true WHERE conversation_id = :c"),
            {"c": UUID(cid)},
        )
    async with asyncio.timeout(10):
        events = sse(await first)
    assert events[-1]["event"] == "cancelled"
    rows = await fetch(
        migrator_engine, "SELECT status FROM assistant_turn WHERE conversation_id = :c", c=UUID(cid)
    )
    assert [r["status"] for r in rows] == ["cancelled"]


async def test_a_stop_after_the_answer_was_stored_changes_nothing(
    client: httpx.AsyncClient, migrator_engine: AsyncEngine
) -> None:
    cid = await new_conversation(client)

    async def script(req: ChatRequest) -> AsyncGenerator[AiEvent]:
        yield done(req)

    install(client, script)
    assert names(await send(client, cid))[-1] == "done"
    r = await client.post(f"{BASE}/{cid}/cancel", headers=key())
    assert r.json() == {"status": "idle"}
    assert [t["status"] for t in await _turns(migrator_engine, cid)] == ["done"]


# --- fix round 1: a decision turn with a live lease is never failed as stale --------------------


async def _silence_decision_beat(engine: AsyncEngine) -> None:
    async with engine.begin() as conn:
        await conn.execute(
            text(
                "UPDATE assistant_turn SET heartbeat_at = :t, started_at = :t"
                " WHERE kind = 'decision'"
            ),
            {"t": FROZEN_T0 - timedelta(seconds=20)},
        )


async def test_a_decision_turn_with_a_live_lease_is_never_failed_as_stale(
    client: httpx.AsyncClient, migrator_engine: AsyncEngine
) -> None:
    cid, fake = await _setup(client, "c1")
    gate = asyncio.Event()

    async def script(req: ResumeRequest) -> AsyncGenerator[AiEvent]:
        await gate.wait()
        yield resume_done(req)

    fake.resume_script = script
    idem = {**key(), "Accept": "text/event-stream"}
    hung = asyncio.create_task(decide(client, cid, 1, {"c1": True}, headers=idem))
    await _resume_started(fake)
    await _silence_decision_beat(migrator_engine)  # 20 s without a beat, the producer is alive

    # The same key resent (a network blip) must not fail the turn ...
    again = await decide(client, cid, 1, {"c1": True}, headers=idem)
    assert_problem(again, 409, "assistant.turn_in_progress")
    # ... and a stop must not either.
    assert_problem(
        await client.post(f"{BASE}/{cid}/cancel", headers=key()),
        409,
        "assistant.cancel_not_allowed",
    )
    assert [t["status"] for t in await _turns(migrator_engine, cid) if t["kind"] == "decision"] == [
        "running"
    ]

    gate.set()
    assert names(await hung)[-1] == "done"
    assert _statuses(await _actions(migrator_engine, cid)) == {"c1": "completed"}


async def test_a_late_outcome_settles_rows_of_a_turn_that_was_failed_anyway(
    client: httpx.AsyncClient, migrator_engine: AsyncEngine
) -> None:
    """The lease lapsed and the turn was failed as stale; the producer then reports results."""
    cid, fake = await _setup(client, "c1")
    gate = asyncio.Event()

    async def script(req: ResumeRequest) -> AsyncGenerator[AiEvent]:
        await gate.wait()
        yield resume_done(req)

    fake.resume_script = script
    hung = asyncio.create_task(decide(client, cid, 1, {"c1": True}))
    await _resume_started(fake)
    await _silence_decision_beat(migrator_engine)
    async with migrator_engine.begin() as conn:  # the lease ran out, the turn is reaped
        await conn.execute(
            text("UPDATE assistant_pending_action SET executing_until = :t"),
            {"t": FROZEN_T0 - timedelta(seconds=1)},
        )
        await conn.execute(
            text("UPDATE assistant_turn SET status = 'failed' WHERE kind='decision'")
        )
    gate.set()
    await hung
    await app_of(client).state.turn_runner.drain(5)
    assert _statuses(await _actions(migrator_engine, cid)) == {"c1": "completed"}
    assert names(await send(client, cid, "עוד"))[-1] == "done"
    assert_valid_history(_contents(await _messages(migrator_engine, cid)))
