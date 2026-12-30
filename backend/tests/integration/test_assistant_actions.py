"""EX3 Task 14: deciding approval actions (batch, lease, resume)."""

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

from app.ai_client.client import AiServiceClient
from app.ai_client.schemas import (
    AiEvent,
    ChatRequest,
    ErrorEvent,
    ResumeRequest,
    ToolEnd,
    ToolResult,
)
from app.platform.clock import set_clock
from app.platform.messages import ASSISTANT_SUPERSEDED_TEXT, ASSISTANT_UNKNOWN_TEXT
from tests.conftest import FROZEN_T0, ClientFactory, key
from tests.helpers import assert_problem, assert_stream_error, fetch
from tests.integration.assistant_support import (
    SSE_HEADERS,
    FakeAi,
    app_of,
    approval,
    assert_valid_history,
    call_response,
    decide,
    done,
    install,
    names,
    new_conversation,
    resume_done,
    resume_raising,
    send,
    sse,
    tool_returns,
)
from tests.integration.test_assistant_messages import prompts_of

BASE = "/api/v1/assistant/conversations"
LEASE_LAPSED = FROZEN_T0 + timedelta(seconds=101)
EXPIRED = FROZEN_T0 + timedelta(seconds=601)


@pytest.fixture(autouse=True)
def _frozen(frozen_clock: datetime) -> None:
    """Every test runs on the frozen clock so leases and expiry are exact."""


def proposing(*ids: str) -> Any:
    """A chat script: "הצע" proposes one `adjust_stock` write per id, anything else answers."""

    async def script(req: ChatRequest) -> AsyncGenerator[AiEvent]:
        if req.message == "הצע":
            yield approval(req, *[("adjust_stock", i) for i in ids])
        else:
            yield done(req)

    return script


async def _actions(engine: AsyncEngine, cid: str) -> list[dict[str, Any]]:
    return await fetch(
        engine,
        "SELECT * FROM assistant_pending_action WHERE conversation_id = :c ORDER BY tool_call_id",
        c=UUID(cid),
    )


async def _turns(engine: AsyncEngine, cid: str) -> list[dict[str, Any]]:
    return await fetch(
        engine,
        "SELECT * FROM assistant_turn WHERE conversation_id = :c ORDER BY started_at, id",
        c=UUID(cid),
    )


async def _messages(engine: AsyncEngine, cid: str) -> list[dict[str, Any]]:
    return await fetch(
        engine,
        "SELECT * FROM assistant_message WHERE conversation_id = :c ORDER BY turn, seq",
        c=UUID(cid),
    )


async def _calls(engine: AsyncEngine, cid: str) -> list[dict[str, Any]]:
    return await fetch(
        engine,
        "SELECT * FROM ai_call WHERE conversation_id = :c ORDER BY created_at, id",
        c=UUID(cid),
    )


def _statuses(rows: list[dict[str, Any]]) -> dict[str, str]:
    return {r["tool_call_id"]: r["status"] for r in rows}


async def _resume_started(fake: FakeAi) -> None:
    async with asyncio.timeout(10):
        await fake.resume_called.wait()


async def _setup(client: httpx.AsyncClient, *ids: str) -> tuple[str, FakeAi]:
    cid = await new_conversation(client)
    fake = install(client, proposing(*ids))
    assert names(await send(client, cid, "הצע"))[-1] == "approval_required"
    return cid, fake


# --- the happy path ------------------------------------------------------------------------------


async def test_approving_streams_done_and_completes_the_row(
    client: httpx.AsyncClient, migrator_engine: AsyncEngine
) -> None:
    cid, fake = await _setup(client, "c1")
    r = await decide(client, cid, 1, {"c1": True})
    assert r.headers["content-type"].startswith("text/event-stream")
    events = sse(r)
    assert events[-1]["event"] == "done"
    assert events[-1]["data"] == {"type": "done", "text": "בוצע", "invalidates": ["items"]}

    (row,) = await _actions(migrator_engine, cid)
    assert (row["status"], row["decision"]) == ("completed", "approve")
    assert row["outcome"]["ok"] is True
    assert row["executing_until"] is not None
    (request,) = fake.resumes
    assert [(d.tool_call_id, d.approved, d.bound_versions) for d in request.decisions] == [
        ("c1", True, {"item": 3})
    ]
    assert request.decisions[0].conversation_id == UUID(cid)
    assert request.token.startswith("pda1.")
    last = request.history[-1]  # the paused tool call, answered by the decision
    assert [p["tool_call_id"] for p in last["parts"] if p["part_kind"] == "tool-call"] == ["c1"]

    *_, decision_turn = await _turns(migrator_engine, cid)
    assert (decision_turn["kind"], decision_turn["status"], decision_turn["turn"]) == (
        "decision",
        "done",
        1,
    )
    assert decision_turn["final_event"] == events[-1]["data"]
    assert [c["outcome"] for c in await _calls(migrator_engine, cid)] == ["ok", "ok"]
    detail = (await client.get(f"{BASE}/{cid}")).json()
    assert detail["pending"] == []
    assert detail["messages"][-1]["text"] == "בוצע"


async def test_a_failed_result_marks_the_row_failed(
    client: httpx.AsyncClient, migrator_engine: AsyncEngine
) -> None:
    cid, fake = await _setup(client, "c1", "c2")

    async def script(req: ResumeRequest) -> AsyncGenerator[AiEvent]:
        yield resume_done(req, ok={"c1": True, "c2": False})

    fake.resume_script = script
    assert names(await decide(client, cid, 1, {"c1": True, "c2": True}))[-1] == "done"
    rows = await _actions(migrator_engine, cid)
    assert _statuses(rows) == {"c1": "completed", "c2": "failed"}
    assert rows[1]["outcome"]["ok"] is False


async def test_a_denied_action_is_denied_only_after_done(
    client: httpx.AsyncClient, migrator_engine: AsyncEngine
) -> None:
    cid, fake = await _setup(client, "c1")
    seen: list[Any] = []

    async def script(req: ResumeRequest) -> AsyncGenerator[AiEvent]:
        seen.append(await _actions(migrator_engine, cid))
        yield ToolEnd(tool="adjust_stock", ok=True)
        yield resume_done(req)

    fake.resume_script = script
    assert names(await decide(client, cid, 1, {"c1": False}))[-1] == "done"
    (during,) = seen
    assert [(a["status"], a["decision"]) for a in during] == [("executing", "deny")]
    (request,) = fake.resumes
    assert [(d.tool_call_id, d.approved, d.bound_versions) for d in request.decisions] == [
        ("c1", False, {})
    ]
    (row,) = await _actions(migrator_engine, cid)
    assert (row["status"], row["decision"]) == ("denied", "deny")


async def test_decision_messages_are_stored_under_the_actions_turn(
    client: httpx.AsyncClient, migrator_engine: AsyncEngine
) -> None:
    cid, _ = await _setup(client, "c1")
    assert names(await decide(client, cid, 1, {"c1": True}))[-1] == "done"
    assert names(await send(client, cid, "עוד"))[-1] == "done"
    stored = await _messages(migrator_engine, cid)
    assert [m["turn"] for m in stored] == [1, 1, 1, 1, 2, 2]
    assert_valid_history([m["content"] for m in stored])


async def test_history_trim_keeps_a_call_and_its_return_together(
    client_factory: ClientFactory, migrator_engine: AsyncEngine
) -> None:
    """With `assistant_history_turns=1` only the last logical turn is sent, whole."""
    client = client_factory(assistant_history_turns=1)
    cid = await new_conversation(client)
    fake = install(client, proposing("c1"))
    assert names(await send(client, cid, "ראשון"))[-1] == "done"
    assert names(await send(client, cid, "הצע"))[-1] == "approval_required"
    assert names(await decide(client, cid, 2, {"c1": True}))[-1] == "done"
    (resume,) = fake.resumes
    # Turn 1 is trimmed away; turn 2 arrives as its prompt and the paused call.
    assert prompts_of(resume.history) == 1
    assert resume.history[0]["parts"][0]["content"] == "הצע"
    assert resume.history[-1]["parts"][0]["tool_call_id"] == "c1"
    assert names(await send(client, cid, "אחרון"))[-1] == "done"
    history = fake.chats[-1].history  # turn 2 whole: prompt, call, return, answer
    assert_valid_history(history)
    assert prompts_of(history) == 1
    assert [p["part_kind"] for m in history for p in m["parts"]] == [
        "user-prompt",
        "tool-call",
        "tool-return",
        "text",
    ]


async def test_a_decision_turn_may_propose_more_actions(
    client: httpx.AsyncClient, migrator_engine: AsyncEngine
) -> None:
    cid, fake = await _setup(client, "c1")

    async def script(req: ResumeRequest) -> AsyncGenerator[AiEvent]:
        more = approval(ChatRequest(history=[], message="x", token="t"), ("adjust_stock", "c9"))
        yield more.model_copy(
            update={
                "new_messages": [tool_returns(["c1"]), call_response(("adjust_stock", "c9"))],
                "results": [ToolResult(tool_call_id="c1", ok=True)],
                "invalidates": ["items"],
            }
        )

    fake.resume_script = script
    events = sse(await decide(client, cid, 1, {"c1": True}))
    assert events[-1]["event"] == "approval_required"
    assert events[-1]["data"]["invalidates"] == ["items"]  # R39: the executed write's screens
    rows = await _actions(migrator_engine, cid)
    assert _statuses(rows) == {"c1": "completed", "c9": "pending"}
    assert rows[1]["turn"] == 1
    # The new card is decided in its own batch.
    fake.resume_script = None
    assert names(await decide(client, cid, 1, {"c9": True}))[-1] == "done"
    assert _statuses(await _actions(migrator_engine, cid)) == {"c1": "completed", "c9": "completed"}


async def test_the_same_key_after_completion_replays(
    client: httpx.AsyncClient, migrator_engine: AsyncEngine
) -> None:
    cid, fake = await _setup(client, "c1")
    headers = {**key(), **SSE_HEADERS}
    first = sse(await decide(client, cid, 1, {"c1": True}, headers=headers))
    again = sse(await decide(client, cid, 1, {"c1": True}, headers=headers))
    assert [e["event"] for e in again] == ["done"]
    assert again[0]["data"] == first[-1]["data"]
    assert len(fake.resumes) == 1
    assert len(await _turns(migrator_engine, cid)) == 2


async def test_a_key_of_a_message_turn_is_a_mismatch(client: httpx.AsyncClient) -> None:
    cid, _ = await _setup(client, "c1")
    message_key = {"Idempotency-Key": "00000000-0000-7000-8000-000000000001"}
    await send(client, cid, "אחרת", headers={**message_key, **SSE_HEADERS})
    r = await decide(client, cid, 2, {"c1": True}, headers={**message_key, **SSE_HEADERS})
    assert r.status_code == 422


# --- batch rules ---------------------------------------------------------------------------------


async def test_a_partial_batch_is_incomplete(
    client: httpx.AsyncClient, migrator_engine: AsyncEngine
) -> None:
    cid, fake = await _setup(client, "c1", "c2")
    assert_problem(await decide(client, cid, 1, {"c1": True}), 422, "assistant.batch_incomplete")
    assert fake.resumes == []
    assert _statuses(await _actions(migrator_engine, cid)) == {"c1": "pending", "c2": "pending"}


@pytest.mark.parametrize(
    "decisions",
    [{"c1": True, "zzz": True}, {"zzz": True}, {}],
)
async def test_unknown_or_missing_decisions_are_incomplete(
    client: httpx.AsyncClient, decisions: dict[str, bool]
) -> None:
    cid, _ = await _setup(client, "c1")
    assert_problem(await decide(client, cid, 1, decisions), 422, "assistant.batch_incomplete")


async def test_a_duplicated_decision_is_incomplete(client: httpx.AsyncClient) -> None:
    cid, _ = await _setup(client, "c1", "c2")
    r = await client.post(
        f"{BASE}/{cid}/actions",
        json={
            "turn": 1,
            "decisions": [
                {"tool_call_id": "c1", "approved": True},
                {"tool_call_id": "c1", "approved": True},
            ],
        },
        headers={**key(), **SSE_HEADERS},
    )
    assert_problem(r, 422, "assistant.batch_incomplete")


async def test_the_wrong_turn_is_incomplete(client: httpx.AsyncClient) -> None:
    cid, _ = await _setup(client, "c1")
    assert_problem(await decide(client, cid, 7, {"c1": True}), 422, "assistant.batch_incomplete")


async def test_deciding_a_finished_action_again_is_not_pending(client: httpx.AsyncClient) -> None:
    cid, fake = await _setup(client, "c1")
    assert names(await decide(client, cid, 1, {"c1": True}))[-1] == "done"
    assert_problem(await decide(client, cid, 1, {"c1": True}), 409, "assistant.action_not_pending")
    assert len(fake.resumes) == 1


async def test_two_concurrent_batches_one_wins(
    client: httpx.AsyncClient, migrator_engine: AsyncEngine
) -> None:
    cid, fake = await _setup(client, "c1")
    gate = asyncio.Event()

    async def script(req: ResumeRequest) -> AsyncGenerator[AiEvent]:
        await gate.wait()
        yield resume_done(req)

    fake.resume_script = script
    first = asyncio.create_task(decide(client, cid, 1, {"c1": True}))
    await _resume_started(fake)
    second = await decide(client, cid, 1, {"c1": True})
    assert_problem(second, 409, "assistant.action_not_pending")
    gate.set()
    assert names(await first)[-1] == "done"
    assert len(fake.resumes) == 1
    assert _statuses(await _actions(migrator_engine, cid)) == {"c1": "completed"}


async def test_another_users_or_missing_conversation_is_not_found(
    client: httpx.AsyncClient,
) -> None:
    r = await decide(client, "00000000-0000-7000-8000-000000000009", 1, {"c1": True})
    assert_problem(r, 404, "assistant.conversation_not_found")


async def test_a_batch_needs_its_key_and_a_valid_body(client: httpx.AsyncClient) -> None:
    cid, _ = await _setup(client, "c1")
    no_key = await client.post(
        f"{BASE}/{cid}/actions",
        json={"turn": 1, "decisions": [{"tool_call_id": "c1", "approved": True}]},
        headers=SSE_HEADERS,
    )
    assert no_key.status_code == 428
    bad = await client.post(
        f"{BASE}/{cid}/actions",
        json={"turn": 1, "decisions": [{"tool_call_id": "c1"}]},
        headers={**key(), **SSE_HEADERS},
    )
    assert bad.status_code == 422


# --- the lease -----------------------------------------------------------------------------------


async def test_a_resume_timeout_leaves_the_row_executing_and_a_retry_works(
    client: httpx.AsyncClient, migrator_engine: AsyncEngine
) -> None:
    cid, fake = await _setup(client, "c1")
    fake.resume_script = resume_raising(httpx.ReadTimeout("slow"))
    assert_stream_error(sse(await decide(client, cid, 1, {"c1": True})), "assistant.unavailable")
    (row,) = await _actions(migrator_engine, cid)
    assert row["status"] == "executing"
    assert row["executing_until"] == FROZEN_T0 + timedelta(seconds=100)
    assert [t["status"] for t in await _turns(migrator_engine, cid)] == [
        "awaiting_approval",
        "failed",
    ]
    # Nothing was sealed: the paused tool call is still unanswered, by design.
    assert len(await _messages(migrator_engine, cid)) == 2
    (_, call) = await _calls(migrator_engine, cid)
    assert call["outcome"] == "timeout"
    # The lease is still live: a second try is refused ...
    assert_problem(await decide(client, cid, 1, {"c1": True}), 409, "assistant.action_not_pending")
    # ... and works once it has lapsed, with the same tool_call_id (so the MCP keys repeat).
    set_clock(lambda: LEASE_LAPSED)
    fake.resume_script = None
    assert names(await decide(client, cid, 1, {"c1": True}))[-1] == "done"
    first, second = fake.resumes
    assert [d.tool_call_id for d in first.decisions] == [d.tool_call_id for d in second.decisions]
    assert first.token != "" and second.token != ""
    (row,) = await _actions(migrator_engine, cid)
    assert row["status"] == "completed"


async def test_an_error_event_with_nothing_in_flight_settles_the_rows_at_once(
    client: httpx.AsyncClient, migrator_engine: AsyncEngine
) -> None:
    """No write was reported started, so the outcome is known: failed now, not after the lease."""
    cid, fake = await _setup(client, "c1")

    async def script(req: ResumeRequest) -> AsyncGenerator[AiEvent]:
        yield ErrorEvent(code="assistant.model_unavailable")

    fake.resume_script = script
    assert_stream_error(
        sse(await decide(client, cid, 1, {"c1": True})), "assistant.model_unavailable"
    )
    (row,) = await _actions(migrator_engine, cid)
    assert row["status"] == "failed"
    assert row["outcome"]["error_code"] == "assistant.model_unavailable"
    assert len(await _messages(migrator_engine, cid)) == 3  # the call's return was stored


async def test_mixed_batch_retry(client: httpx.AsyncClient, migrator_engine: AsyncEngine) -> None:
    cid, fake = await _setup(client, "c1", "c2")
    fake.resume_script = resume_raising(httpx.ReadTimeout("slow"))
    decisions = {"c1": True, "c2": False}
    assert_stream_error(sse(await decide(client, cid, 1, decisions)), "assistant.unavailable")
    rows = await _actions(migrator_engine, cid)
    assert _statuses(rows) == {"c1": "executing", "c2": "executing"}
    assert [r["decision"] for r in rows] == ["approve", "deny"]
    set_clock(lambda: LEASE_LAPSED)
    fake.resume_script = None
    assert names(await decide(client, cid, 1, decisions))[-1] == "done"
    retry = fake.resumes[-1]
    assert {d.tool_call_id: (d.approved, d.bound_versions) for d in retry.decisions} == {
        "c1": (True, {"item": 3}),
        "c2": (False, {}),
    }
    assert _statuses(await _actions(migrator_engine, cid)) == {"c1": "completed", "c2": "denied"}


async def test_a_retry_that_changes_a_decision_is_refused(
    client: httpx.AsyncClient, migrator_engine: AsyncEngine
) -> None:
    cid, fake = await _setup(client, "c1", "c2")
    fake.resume_script = resume_raising(httpx.ReadTimeout("slow"))
    sse(await decide(client, cid, 1, {"c1": True, "c2": False}))
    set_clock(lambda: LEASE_LAPSED)
    r = await decide(client, cid, 1, {"c1": False, "c2": False})
    assert_problem(r, 409, "assistant.action_not_pending")
    assert len(fake.resumes) == 1
    assert _statuses(await _actions(migrator_engine, cid)) == {"c1": "executing", "c2": "executing"}


async def test_all_denied_retry_does_not_wedge_the_conversation(
    client: httpx.AsyncClient, migrator_engine: AsyncEngine
) -> None:
    cid, fake = await _setup(client, "c1", "c2")
    fake.resume_script = resume_raising(httpx.ReadTimeout("slow"))
    decisions = {"c1": False, "c2": False}
    assert_stream_error(sse(await decide(client, cid, 1, decisions)), "assistant.unavailable")
    assert _statuses(await _actions(migrator_engine, cid)) == {"c1": "executing", "c2": "executing"}
    set_clock(lambda: LEASE_LAPSED)
    fake.resume_script = None
    assert names(await decide(client, cid, 1, decisions))[-1] == "done"
    assert _statuses(await _actions(migrator_engine, cid)) == {"c1": "denied", "c2": "denied"}
    assert names(await send(client, cid, "המשך"))[-1] == "done"
    assert_valid_history(fake.chats[-1].history)


async def test_a_new_message_waits_for_a_live_lease_then_supersedes(
    client: httpx.AsyncClient, migrator_engine: AsyncEngine
) -> None:
    cid, fake = await _setup(client, "c1")
    fake.resume_script = resume_raising(httpx.ReadTimeout("slow"))
    sse(await decide(client, cid, 1, {"c1": True}))
    assert_problem(await send(client, cid, "עוד"), 409, "assistant.turn_in_progress")
    assert len(fake.chats) == 1
    set_clock(lambda: LEASE_LAPSED)
    assert names(await send(client, cid, "עוד"))[-1] == "done"
    # R38: the write was approved and may have run, so not "cancelled": its outcome is unknown.
    (row,) = await _actions(migrator_engine, cid)
    assert (row["status"], row["decision"], row["outcome"]) == (
        "failed",
        "approve",
        {"unknown": True},
    )
    returns = [
        p["content"]
        for m in fake.chats[-1].history
        for p in m["parts"]
        if p["part_kind"] == "tool-return"
    ]
    assert returns == [ASSISTANT_UNKNOWN_TEXT]
    assert_valid_history(fake.chats[-1].history)
    assert_valid_history([m["content"] for m in await _messages(migrator_engine, cid)])


async def test_a_lapsed_denied_row_keeps_the_superseded_text(
    client: httpx.AsyncClient, migrator_engine: AsyncEngine
) -> None:
    cid, fake = await _setup(client, "c1", "c2")
    fake.resume_script = resume_raising(httpx.ReadTimeout("slow"))
    sse(await decide(client, cid, 1, {"c1": True, "c2": False}))
    set_clock(lambda: LEASE_LAPSED)
    assert names(await send(client, cid, "עוד"))[-1] == "done"
    rows = {r["tool_call_id"]: r for r in await _actions(migrator_engine, cid)}
    assert (rows["c1"]["status"], rows["c1"]["outcome"]) == ("failed", {"unknown": True})
    assert (rows["c2"]["status"], rows["c2"]["outcome"]) == ("superseded", None)
    returns = {
        p["tool_call_id"]: p["content"]
        for m in fake.chats[-1].history
        for p in m["parts"]
        if p["part_kind"] == "tool-return"
    }
    assert returns == {"c1": ASSISTANT_UNKNOWN_TEXT, "c2": ASSISTANT_SUPERSEDED_TEXT}
    assert_valid_history(fake.chats[-1].history)


async def test_an_error_after_an_executed_write_settles_it_from_the_results(
    client: httpx.AsyncClient, migrator_engine: AsyncEngine
) -> None:
    cid, fake = await _setup(client, "c1")

    async def script(req: ResumeRequest) -> AsyncGenerator[AiEvent]:
        yield ErrorEvent(
            code="assistant.turn_limit",
            results=[ToolResult(tool_call_id="c1", ok=True, document_number="D-1")],
        )

    fake.resume_script = script
    assert_stream_error(sse(await decide(client, cid, 1, {"c1": True})), "assistant.turn_limit")
    (row,) = await _actions(migrator_engine, cid)
    assert (row["status"], row["outcome"]["ok"], row["outcome"]["document_number"]) == (
        "completed",
        True,
        "D-1",
    )
    # The settled row is no longer open, yet its tool call is answered: the history stays valid.
    assert names(await send(client, cid, "עוד"))[-1] == "done"
    assert_valid_history(fake.chats[-1].history)


async def test_a_stale_failed_decision_turn_is_retried_after_the_lease(
    client: httpx.AsyncClient, migrator_engine: AsyncEngine
) -> None:
    """A crashed decision producer: the turn is still `running`, its rows executing."""
    cid, fake = await _setup(client, "c1")
    gate = asyncio.Event()

    async def script(req: ResumeRequest) -> AsyncGenerator[AiEvent]:
        await gate.wait()
        yield resume_done(req)

    fake.resume_script = script
    hung = asyncio.create_task(decide(client, cid, 1, {"c1": True}))
    await _resume_started(fake)
    # 101 s: the lease has lapsed but the producer still beats (its last beat is now): in progress.
    set_clock(lambda: LEASE_LAPSED)
    async with migrator_engine.begin() as conn:
        await conn.execute(
            text("UPDATE assistant_turn SET heartbeat_at = :t WHERE kind = 'decision'"),
            {"t": LEASE_LAPSED},
        )
    assert_problem(await decide(client, cid, 1, {"c1": True}), 409, "assistant.turn_in_progress")
    # 125 s: no beat for 24 s: the producer is presumed dead; its turn is failed (never sealed).
    set_clock(lambda: FROZEN_T0 + timedelta(seconds=125))
    fake.resume_script = None
    assert names(await decide(client, cid, 1, {"c1": True}))[-1] == "done"
    turns = await _turns(migrator_engine, cid)
    assert [(t["kind"], t["status"]) for t in turns] == [
        ("message", "awaiting_approval"),
        ("decision", "failed"),
        ("decision", "done"),
    ]
    gate.set()
    await hung
    assert _statuses(await _actions(migrator_engine, cid)) == {"c1": "completed"}


# --- expiry and the daily cap --------------------------------------------------------------------


async def test_approving_an_old_card_is_expired(
    client: httpx.AsyncClient, migrator_engine: AsyncEngine
) -> None:
    cid, fake = await _setup(client, "c1")
    set_clock(lambda: EXPIRED)
    assert_problem(await decide(client, cid, 1, {"c1": True}), 409, "assistant.action_expired")
    assert fake.resumes == []
    assert _statuses(await _actions(migrator_engine, cid)) == {"c1": "pending"}
    assert len(await _turns(migrator_engine, cid)) == 1
    # The card is not a pending one for the next message: it is superseded, history stays valid.
    assert names(await send(client, cid, "עוד"))[-1] == "done"
    assert_valid_history(fake.chats[-1].history)


async def test_approving_does_not_count_toward_the_daily_cap(
    client_factory: ClientFactory,
) -> None:
    client = client_factory(assistant_max_turns_per_day=1)
    cid, _ = await _setup(client, "c1")
    assert names(await decide(client, cid, 1, {"c1": True}))[-1] == "done"
    assert_problem(await send(client, cid, "עוד"), 429, "assistant.daily_limit")


async def test_a_message_turn_timeout_with_the_real_client_is_logged(
    client: httpx.AsyncClient, migrator_engine: AsyncEngine
) -> None:
    def refuse(request: httpx.Request) -> httpx.Response:
        raise httpx.ReadTimeout("slow", request=request)

    cid = await new_conversation(client)
    app_of(client).state.ai_client = AiServiceClient(
        "http://ai.test", "s", 90, transport=httpx.MockTransport(refuse)
    )
    assert_stream_error(sse(await send(client, cid, "שלום")), "assistant.unavailable")
    (call,) = await _calls(migrator_engine, cid)
    assert call["outcome"] == "timeout"


# --- R37: boundaries, visibility and the key contract ------------------------------------------


async def test_a_message_at_exactly_the_lease_end_keeps_the_history_valid(
    client: httpx.AsyncClient, migrator_engine: AsyncEngine
) -> None:
    cid, fake = await _setup(client, "c1")
    fake.resume_script = resume_raising(httpx.ReadTimeout("slow"))
    sse(await decide(client, cid, 1, {"c1": True}))
    set_clock(lambda: FROZEN_T0 + timedelta(seconds=99))
    assert_problem(await send(client, cid, "עוד"), 409, "assistant.turn_in_progress")
    set_clock(lambda: FROZEN_T0 + timedelta(seconds=100))  # `executing_until <= now`: lapsed
    assert names(await send(client, cid, "עוד"))[-1] == "done"
    # R38: the write was approved and may have run, so not "cancelled": its outcome is unknown.
    assert _statuses(await _actions(migrator_engine, cid)) == {"c1": "failed"}
    assert_valid_history(fake.chats[-1].history)
    assert_valid_history([m["content"] for m in await _messages(migrator_engine, cid)])


async def test_the_detail_shows_leased_cards_and_a_resend_with_a_new_key_runs(
    client: httpx.AsyncClient,
) -> None:
    cid, fake = await _setup(client, "c1", "c2")
    fake.resume_script = resume_raising(httpx.ReadTimeout("slow"))
    sse(await decide(client, cid, 1, {"c1": True, "c2": False}))
    cards = {c["tool_call_id"]: c for c in (await client.get(f"{BASE}/{cid}")).json()["pending"]}
    assert {i: (c["status"], c["decision"], c["turn"]) for i, c in cards.items()} == {
        "c1": ("executing", "approve", 1),
        "c2": ("executing", "deny", 1),
    }
    lease_end = (FROZEN_T0 + timedelta(seconds=100)).isoformat().replace("+00:00", "Z")
    assert cards["c1"]["executing_until"] == lease_end
    # Both before and after the lease lapses the cards stay visible; the same decisions then run.
    set_clock(lambda: FROZEN_T0 + timedelta(seconds=121))
    again = (await client.get(f"{BASE}/{cid}")).json()["pending"]
    assert [c["decision"] for c in again] == ["approve", "deny"]
    fake.resume_script = None
    sent = {c["tool_call_id"]: c["decision"] == "approve" for c in again}
    assert names(await decide(client, cid, again[0]["turn"], sent))[-1] == "done"
    assert (await client.get(f"{BASE}/{cid}")).json()["pending"] == []


async def test_a_pending_card_has_no_decision_yet(client: httpx.AsyncClient) -> None:
    cid, _ = await _setup(client, "c1")
    (card,) = (await client.get(f"{BASE}/{cid}")).json()["pending"]
    assert (card["status"], card["decision"], card["executing_until"]) == ("pending", None, None)


async def test_the_key_contract_after_a_failed_batch(
    client: httpx.AsyncClient, migrator_engine: AsyncEngine
) -> None:
    cid, fake = await _setup(client, "c1")
    fake.resume_script = resume_raising(httpx.ReadTimeout("slow"))
    headers = {**key(), **SSE_HEADERS}
    assert_stream_error(
        sse(await decide(client, cid, 1, {"c1": True}, headers=headers)), "assistant.unavailable"
    )
    # The same key replays the stored error without calling the ai-service ...
    set_clock(lambda: LEASE_LAPSED)
    replay = sse(await decide(client, cid, 1, {"c1": True}, headers=headers))
    assert_stream_error(replay, "assistant.unavailable")
    assert len(fake.resumes) == 1
    # ... another decision under it is a mismatch ...
    assert_problem(
        await decide(client, cid, 1, {"c1": False}, headers=headers), 422, "idempotency.mismatch"
    )
    assert_problem(
        await decide(client, cid, 2, {"c1": True}, headers=headers), 422, "idempotency.mismatch"
    )
    # ... and a new key runs, with the same tool_call_ids (so the MCP keys repeat).
    fake.resume_script = None
    assert names(await decide(client, cid, 1, {"c1": True}))[-1] == "done"
    first, second = fake.resumes
    assert [d.tool_call_id for d in first.decisions] == [d.tool_call_id for d in second.decisions]
    assert _statuses(await _actions(migrator_engine, cid)) == {"c1": "completed"}


async def test_the_decision_order_does_not_matter_for_a_reused_key(
    client: httpx.AsyncClient,
) -> None:
    cid, fake = await _setup(client, "c1", "c2")
    headers = {**key(), **SSE_HEADERS}
    first = sse(await decide(client, cid, 1, {"c1": True, "c2": False}, headers=headers))
    again = sse(await decide(client, cid, 1, {"c2": False, "c1": True}, headers=headers))
    assert again[0]["data"] == first[-1]["data"]
    assert len(fake.resumes) == 1


async def test_a_422_from_the_ai_service_fails_the_turn_and_never_trips_the_breaker(
    client: httpx.AsyncClient, migrator_engine: AsyncEngine
) -> None:
    """An unreadable stored history is refused (422) by the ai-service: our bug, not an outage."""
    seen: list[str] = []

    def refuse(request: httpx.Request) -> httpx.Response:
        seen.append(request.url.path)
        return httpx.Response(422, json={"detail": "invalid history"})

    cid = await new_conversation(client)
    app_of(client).state.ai_client = AiServiceClient(
        "http://ai.test", "s", 90, transport=httpx.MockTransport(refuse)
    )
    for i in range(7):  # more than the breaker's failure threshold
        assert_stream_error(sse(await send(client, cid, f"שלום {i}")), "assistant.unavailable")
    assert len(seen) == 7  # every turn reached the service: the breaker never opened
    assert {t["status"] for t in await _turns(migrator_engine, cid)} == {"failed"}
    assert {c["outcome"] for c in await _calls(migrator_engine, cid)} == {"error"}


async def test_the_conversation_reports_the_ai_mode(client: httpx.AsyncClient) -> None:
    cid = await new_conversation(client)
    r = await client.get(f"{BASE}/{cid}")
    assert r.json()["mode"] == app_of(client).state.settings.ai_mode


# --- the ai-service's own metadata on a stored response ----------------------------------

STAMP = {"tool_groups": ["stock", "documents"], "tool_groups_carried": ["stock"]}


async def test_response_metadata_survives_the_store_and_comes_back_in_the_history(
    client: httpx.AsyncClient, migrator_engine: AsyncEngine
) -> None:
    """The ai-service stamps the tool groups it offered on the response (`metadata`): a resume
    reuses them and the next turn starts from them, so the backend must hand them back unchanged
    (review R5; a silent loss would only degrade routing)."""

    async def script(req: ChatRequest) -> AsyncGenerator[AiEvent]:
        event = approval(req, ("adjust_stock", "c1")) if req.message == "הצע" else done(req)
        event.new_messages[-1]["metadata"] = STAMP
        yield event

    async def resume(req: ResumeRequest) -> AsyncGenerator[AiEvent]:
        event = resume_done(req)
        event.new_messages[-1]["metadata"] = STAMP
        yield event

    cid = await new_conversation(client)
    fake = FakeAi(script, resume)
    app_of(client).state.ai_client = fake
    assert names(await send(client, cid, "הצע"))[-1] == "approval_required"
    await decide(client, cid, 1, {"c1": True})
    await send(client, cid, "המשך")

    (resume_request,) = fake.resumes
    assert [m["metadata"] for m in resume_request.history if m["kind"] == "response"] == [STAMP]
    next_history = fake.chats[-1].history
    assert [m.get("metadata") for m in next_history if m["kind"] == "response"] == [STAMP, STAMP]
    stored = await _messages(migrator_engine, cid)
    assert [m["content"]["metadata"] for m in stored if m["content"]["kind"] == "response"] == [
        STAMP,
        STAMP,
        STAMP,
    ]
