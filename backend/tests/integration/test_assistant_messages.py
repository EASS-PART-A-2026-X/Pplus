"""EX3 Task 13: conversations and the streaming message turn."""

from __future__ import annotations

import asyncio
from collections.abc import AsyncGenerator, Callable
from datetime import datetime, timedelta
from typing import Any
from uuid import UUID

import httpx
import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from app.ai_client.breaker import CircuitBreaker
from app.ai_client.client import AiServiceClient
from app.ai_client.schemas import (
    AiEvent,
    ChatRequest,
    ErrorEvent,
    Queued,
    TextDelta,
    ToolEnd,
    ToolStart,
    user_prompt,
)
from app.modules.assistant.models import PendingAction, Turn
from app.modules.assistant.repo import AssistantRepo
from app.platform.clock import set_clock
from app.platform.db import UnitOfWork
from app.platform.errors import ServiceUnavailable
from app.platform.ids import uuid7
from tests.conftest import FROZEN_T0, ClientFactory, key
from tests.helpers import assert_problem, assert_stream_error, fetch
from tests.integration.assistant_support import (
    META,
    SSE_HEADERS,
    app_of,
    approval,
    assert_valid_history,
    call_response,
    done,
    install,
    live_server,
    names,
    new_conversation,
    raising,
    reply,
    send,
    sse,
)

UowFactory = Callable[[UUID | None], UnitOfWork]
BASE = "/api/v1/assistant/conversations"


async def _rows(engine: AsyncEngine, table: str, conversation_id: str, order: str) -> list[Any]:
    return await fetch(
        engine,
        f"SELECT * FROM {table} WHERE conversation_id = :c ORDER BY {order}",
        c=UUID(conversation_id),
    )


async def _turns(engine: AsyncEngine, cid: str) -> list[dict[str, Any]]:
    return await _rows(engine, "assistant_turn", cid, "started_at, id")


async def _messages(engine: AsyncEngine, cid: str) -> list[dict[str, Any]]:
    return await _rows(engine, "assistant_message", cid, "turn, seq")


async def _actions(engine: AsyncEngine, cid: str) -> list[dict[str, Any]]:
    return await _rows(engine, "assistant_pending_action", cid, "created_at, id")


async def _calls(engine: AsyncEngine, cid: str) -> list[dict[str, Any]]:
    return await _rows(engine, "ai_call", cid, "created_at, id")


async def _tenant_id(client: httpx.AsyncClient) -> UUID:
    return UUID((await client.get("/api/v1/me")).json()["tenant"]["id"])


def _contents(rows: list[dict[str, Any]]) -> list[dict[str, Any]]:
    return [r["content"] for r in rows]


def prompts_of(messages: list[dict[str, Any]]) -> int:
    return sum(1 for m in messages for p in m["parts"] if p["part_kind"] == "user-prompt")


def _running(tenant_id: UUID, cid: str, text_: str, started_at: datetime) -> Turn:
    return Turn(
        tenant_id=tenant_id,
        conversation_id=UUID(cid),
        turn=1,
        kind="message",
        user_text=text_,
        client_key=uuid7(),
        status="running",
        started_at=started_at,
    )


# --- conversations ---------------------------------------------------------------------------


async def test_create_conversation_is_idempotent(client: httpx.AsyncClient) -> None:
    k = key()
    first = await client.post(BASE, headers=k)
    assert first.status_code == 201
    body = first.json()
    assert set(body) == {"id", "title", "created_at"}
    assert body["title"] is None
    replay = await client.post(BASE, headers=k)
    assert replay.headers["Idempotency-Replayed"] == "true"
    assert replay.json() == body
    assert_problem(await client.post(BASE), 428, "idempotency.required")


async def test_list_is_the_last_twenty_newest_first(client: httpx.AsyncClient) -> None:
    ids = [await new_conversation(client) for _ in range(22)]
    r = await client.get(BASE)
    assert r.status_code == 200
    assert [c["id"] for c in r.json()] == ids[::-1][:20]


async def test_detail_renders_text_only_and_pending_cards(client: httpx.AsyncClient) -> None:
    cid = await new_conversation(client)

    async def script(req: ChatRequest) -> AsyncGenerator[AiEvent]:
        if "מחק" in req.message:
            yield approval(req, ("adjust_stock", "call-1"))
        else:
            yield done(req, "יש 12 יחידות")

    install(client, script)
    await send(client, cid, "כמה יש?")
    await send(client, cid, "מחק הכול")
    detail = (await client.get(f"{BASE}/{cid}")).json()
    assert detail["title"] == "כמה יש?"
    assert [(m["role"], m["text"]) for m in detail["messages"]] == [
        ("user", "כמה יש?"),
        ("assistant", "יש 12 יחידות"),
        ("user", "מחק הכול"),
    ]
    assert "tool" not in str(detail["messages"])
    (card,) = detail["pending"]
    assert card["tool"] == "adjust_stock"
    assert card["status"] == "pending"
    assert isinstance(card["turn"], int)
    assert card["preview"]["title_he"] == "אישור"
    assert card["invalidates"] == ["items"]
    assert "bound_versions" not in card["preview"]
    assert datetime.fromisoformat(detail["messages"][0]["at"]).tzinfo is not None


async def test_detail_shows_the_prompt_of_a_running_turn(client: httpx.AsyncClient) -> None:
    cid = await new_conversation(client)
    started, release = asyncio.Event(), asyncio.Event()

    async def script(req: ChatRequest) -> AsyncGenerator[AiEvent]:
        started.set()
        await release.wait()
        yield done(req)

    install(client, script)
    task = asyncio.create_task(send(client, cid, "שאלה ארוכה"))
    await started.wait()
    detail = (await client.get(f"{BASE}/{cid}")).json()
    assert [(m["role"], m["text"]) for m in detail["messages"]] == [("user", "שאלה ארוכה")]
    release.set()
    await task


async def test_another_users_conversation_is_not_found(
    client: httpx.AsyncClient, second_user_client: httpx.AsyncClient
) -> None:
    cid = await new_conversation(client)
    missing = "assistant.conversation_not_found"
    assert_problem(await second_user_client.get(f"{BASE}/{cid}"), 404, missing)
    fake = install(second_user_client, reply)
    assert_problem(await send(second_user_client, cid), 404, missing)
    assert fake.chats == []
    assert (await second_user_client.get(BASE)).json() == []
    assert_problem(await client.get(f"{BASE}/{uuid7()}"), 404, missing)


# --- the happy turns --------------------------------------------------------------------------


async def test_read_turn_streams_and_persists(
    client: httpx.AsyncClient, migrator_engine: AsyncEngine
) -> None:
    cid = await new_conversation(client)
    install(client, reply)
    r = await send(client, cid)
    assert r.headers["content-type"].startswith("text/event-stream")
    assert r.headers.get("content-encoding") is None
    events = sse(r)
    assert [e["event"] for e in events] == ["tool_start", "tool_end", "done"]
    assert events[0]["data"] == {
        "type": "tool_start",
        "tool": "search_items",
        "label_he": "מחפש פריט",
    }
    assert events[1]["data"] == {"type": "tool_end", "tool": "search_items", "ok": True}
    assert events[2]["data"] == {"type": "done", "text": "תשובה", "invalidates": []}

    (turn,) = await _turns(migrator_engine, cid)
    assert (turn["turn"], turn["kind"], turn["status"]) == (1, "message", "done")
    assert turn["user_text"] == "כמה יש במלאי?"
    assert turn["final_event"] == events[2]["data"]
    assert turn["finished_at"] is not None
    messages = await _messages(migrator_engine, cid)
    assert [(m["turn"], m["seq"]) for m in messages] == [(1, 1), (1, 2)]
    (call,) = await _calls(migrator_engine, cid)
    assert (call["outcome"], call["agent"], call["model"]) == ("ok", "assistant", "qwen3:8b")
    assert (call["input_tokens"], call["output_tokens"], call["latency_ms"]) == (11, 7, 42)
    assert call["prompt_version"] == "assistant.v1"
    rows = await fetch(migrator_engine, "SELECT turn_count FROM assistant_conversation")
    assert rows[0]["turn_count"] == 1


async def test_text_delta_and_queued_are_relayed_unchanged_and_never_stored(
    client: httpx.AsyncClient, migrator_engine: AsyncEngine
) -> None:
    cid = await new_conversation(client)

    async def script(req: ChatRequest) -> AsyncGenerator[AiEvent]:
        yield Queued(position=2)
        yield TextDelta(text="תש")
        yield TextDelta(text="ובה")
        yield done(req)

    install(client, script)
    events = sse(await send(client, cid))
    assert [e["event"] for e in events] == ["queued", "text_delta", "text_delta", "done"]
    assert events[0]["data"] == {"type": "queued", "position": 2}
    assert events[1]["data"] == {"type": "text_delta", "text": "תש"}
    assert events[2]["data"] == {"type": "text_delta", "text": "ובה"}
    (turn,) = await _turns(migrator_engine, cid)
    assert turn["final_event"] == events[-1]["data"]
    assert turn["final_event"]["type"] == "done"
    messages = _contents(await _messages(migrator_engine, cid))
    assert all(p.get("content") != "תש" for m in messages for p in m["parts"])


async def test_done_relays_invalidates_but_not_new_messages(client: httpx.AsyncClient) -> None:
    cid = await new_conversation(client)

    async def script(req: ChatRequest) -> AsyncGenerator[AiEvent]:
        yield done(req, "בוצע", ["items", "stock"])

    install(client, script)
    (event,) = sse(await send(client, cid))
    assert event["data"] == {"type": "done", "text": "בוצע", "invalidates": ["items", "stock"]}


async def test_the_request_to_the_ai_service(client: httpx.AsyncClient) -> None:
    cid = await new_conversation(client)
    fake = install(client, reply)
    page = {"route": "/items/1", "entity": "item", "entity_id": str(uuid7())}
    r = await client.post(
        f"{BASE}/{cid}/messages",
        json={"text": "שלום", "page": page},
        headers={**key(), **SSE_HEADERS},
    )
    assert names(r)[-1] == "done"
    (req,) = fake.chats
    assert req.message == "שלום"
    assert req.page is not None
    assert req.page.route == "/items/1"
    assert req.history == []
    assert req.token.startswith("pda1.")


async def test_approval_turn_persists_pending_actions(
    client: httpx.AsyncClient, frozen_clock: datetime, migrator_engine: AsyncEngine
) -> None:
    cid = await new_conversation(client)

    async def script(req: ChatRequest) -> AsyncGenerator[AiEvent]:
        yield approval(req, ("adjust_stock", "c1"), ("create_item", "c2"))

    install(client, script)
    events = sse(await send(client, cid))
    assert [e["event"] for e in events] == ["approval_required"]
    streamed = events[0]["data"]["actions"]
    assert [a["tool"] for a in streamed] == ["adjust_stock", "create_item"]
    assert [a["turn"] for a in streamed] == [1, 1]
    assert "new_messages" not in events[0]["data"]

    actions = await _actions(migrator_engine, cid)
    assert {a["id"] for a in actions} == {UUID(a["id"]) for a in streamed}
    assert {a["expires_at"] for a in actions} == {frozen_clock + timedelta(seconds=600)}
    first = next(a for a in actions if a["tool_call_id"] == "c1")
    assert (first["status"], first["turn"], first["tool"]) == ("pending", 1, "adjust_stock")
    assert first["bound_versions"] == {"item": 3}
    assert first["invalidates"] == ["items"]
    assert first["args"] == {"a": 1}
    assert first["preview"]["title_he"] == "אישור"
    (turn,) = await _turns(migrator_engine, cid)
    assert turn["status"] == "awaiting_approval"
    assert turn["final_event"] == events[0]["data"]
    assert len(await _messages(migrator_engine, cid)) == 2


async def test_the_prompt_is_stored_once_and_never_twice_in_a_row(
    client: httpx.AsyncClient, migrator_engine: AsyncEngine
) -> None:
    cid = await new_conversation(client)
    fake = install(client, reply)
    await send(client, cid, "ראשונה")
    await send(client, cid, "שנייה")
    messages = _contents(await _messages(migrator_engine, cid))
    assert prompts_of(messages) == 2
    assert_valid_history(messages)
    assert len(fake.chats[1].history) == 2  # the first turn travels as history
    assert_valid_history(fake.chats[1].history)


async def test_history_is_trimmed_to_whole_turns(client_factory: ClientFactory) -> None:
    client = client_factory(assistant_history_turns=2)
    cid = await new_conversation(client)
    fake = install(client, reply)
    for i in range(4):
        await send(client, cid, f"שאלה {i}")
    history = fake.chats[3].history
    assert [m["parts"][0]["content"] for m in history[::2]] == ["שאלה 1", "שאלה 2"]
    assert_valid_history(history)


# --- idempotency, serialisation, limits ---------------------------------------------------------


async def test_same_key_after_completion_replays_one_event(
    client: httpx.AsyncClient, migrator_engine: AsyncEngine
) -> None:
    cid = await new_conversation(client)
    fake = install(client, reply)
    headers = {**key(), **SSE_HEADERS}
    first = sse(await send(client, cid, headers=headers))
    again = await send(client, cid, headers=headers)
    assert sse(again) == [first[-1]]
    assert len(fake.chats) == 1
    assert len(await _turns(migrator_engine, cid)) == 1
    mismatch = await send(client, cid, "אחר לגמרי", headers=headers)
    assert_problem(mismatch, 422, "idempotency.mismatch")


async def test_failed_turn_replays_its_error(client: httpx.AsyncClient) -> None:
    cid = await new_conversation(client)

    fake = install(client, raising(httpx.ReadTimeout("slow")))
    headers = {**key(), **SSE_HEADERS}
    assert_stream_error(sse(await send(client, cid, headers=headers)), "assistant.unavailable")
    assert_stream_error(sse(await send(client, cid, headers=headers)), "assistant.unavailable")
    assert len(fake.chats) == 1


async def test_same_key_while_running_is_in_progress(client: httpx.AsyncClient) -> None:
    cid = await new_conversation(client)
    started, release = asyncio.Event(), asyncio.Event()

    async def script(req: ChatRequest) -> AsyncGenerator[AiEvent]:
        started.set()
        await release.wait()
        yield done(req)

    install(client, script)
    headers = {**key(), **SSE_HEADERS}
    first = asyncio.create_task(send(client, cid, headers=headers))
    await started.wait()
    assert_problem(await send(client, cid, headers=headers), 409, "assistant.turn_in_progress")
    release.set()
    assert names(await first) == ["done"]


async def test_two_tabs_one_stream_one_conflict(
    client: httpx.AsyncClient, migrator_engine: AsyncEngine
) -> None:
    cid = await new_conversation(client)
    started, release = asyncio.Event(), asyncio.Event()

    async def script(req: ChatRequest) -> AsyncGenerator[AiEvent]:
        started.set()
        await release.wait()
        yield done(req)

    fake = install(client, script)
    tasks = [asyncio.create_task(send(client, cid, f"טאב {i}")) for i in range(2)]
    await started.wait()
    finished, running = await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
    (loser,) = finished
    assert_problem(loser.result(), 409, "assistant.turn_in_progress")
    release.set()
    (winner,) = running
    assert names(await winner) == ["done"]
    assert len(fake.chats) == 1
    assert len(await _turns(migrator_engine, cid)) == 1
    assert [m["seq"] for m in await _messages(migrator_engine, cid)] == [1, 2]


async def test_missing_or_malformed_key_is_428(client: httpx.AsyncClient) -> None:
    cid = await new_conversation(client)
    fake = install(client, reply)
    for headers in ({}, {"Idempotency-Key": "not-a-uuid"}):
        assert_problem(await send(client, cid, headers=headers), 428, "idempotency.required")
    assert fake.chats == []


async def test_body_validation(client: httpx.AsyncClient) -> None:
    cid = await new_conversation(client)
    install(client, reply)
    for body in ({"text": ""}, {"text": "x" * 4001}, {}):
        r = await client.post(f"{BASE}/{cid}/messages", json=body, headers=key())
        assert_problem(r, 422, "validation.failed")


async def test_stale_running_turn_is_failed_and_sealed(
    client: httpx.AsyncClient,
    frozen_clock: datetime,
    migrator_engine: AsyncEngine,
    uow_factory: UowFactory,
) -> None:
    cid = await new_conversation(client)
    tenant_id = await _tenant_id(client)
    async with uow_factory(tenant_id) as uow:
        uow.session.add(_running(tenant_id, cid, "התקועה", frozen_clock - timedelta(seconds=121)))
        await uow.session.execute(text("UPDATE assistant_conversation SET turn_count = 1"))
    fake = install(client, reply)
    assert names(await send(client, cid, "החדשה"))[-1] == "done"

    old, new = await _turns(migrator_engine, cid)
    assert old["status"] == "failed"
    assert (new["status"], new["turn"]) == ("done", 2)
    messages = await _messages(migrator_engine, cid)
    assert [m["turn"] for m in messages] == [1, 1, 2, 2]
    assert messages[0]["content"]["parts"][0]["content"] == "התקועה"
    assert_valid_history(_contents(messages))
    assert len(fake.chats[0].history) == 2
    assert_valid_history(fake.chats[0].history)
    calls = await _calls(migrator_engine, cid)
    assert [c["outcome"] for c in calls] == ["error", "ok"]


async def test_a_turn_inside_the_heartbeat_window_is_not_stale(
    client: httpx.AsyncClient, frozen_clock: datetime, uow_factory: UowFactory
) -> None:
    cid = await new_conversation(client)
    tenant_id = await _tenant_id(client)
    async with uow_factory(tenant_id) as uow:
        uow.session.add(_running(tenant_id, cid, "עדיין רץ", frozen_clock - timedelta(seconds=8)))
    install(client, reply)
    assert_problem(await send(client, cid), 409, "assistant.turn_in_progress")


async def test_a_long_running_turn_with_a_fresh_heartbeat_is_not_stale(
    client: httpx.AsyncClient, frozen_clock: datetime, uow_factory: UowFactory
) -> None:
    """Liveness is the heartbeat, not the age: a turn that still beats runs on."""
    cid = await new_conversation(client)
    tenant_id = await _tenant_id(client)
    async with uow_factory(tenant_id) as uow:
        turn = _running(tenant_id, cid, "ארוך", frozen_clock - timedelta(seconds=300))
        turn.heartbeat_at = frozen_clock - timedelta(seconds=2)
        uow.session.add(turn)
    install(client, reply)
    assert_problem(await send(client, cid), 409, "assistant.turn_in_progress")


async def test_a_silent_turn_is_failed_within_ten_seconds_of_its_last_beat(
    client: httpx.AsyncClient,
    frozen_clock: datetime,
    migrator_engine: AsyncEngine,
    uow_factory: UowFactory,
) -> None:
    """A crashed producer is found 10 s after its last beat, not after the whole AI budget."""
    cid = await new_conversation(client)
    tenant_id = await _tenant_id(client)
    async with uow_factory(tenant_id) as uow:
        turn = _running(tenant_id, cid, "התרסקה", frozen_clock - timedelta(seconds=60))
        turn.heartbeat_at = frozen_clock - timedelta(seconds=10)
        uow.session.add(turn)
        await uow.session.execute(text("UPDATE assistant_conversation SET turn_count = 1"))
    install(client, reply)
    assert names(await send(client, cid, "החדשה"))[-1] == "done"
    old, new = await _turns(migrator_engine, cid)
    assert (old["status"], new["status"]) == ("failed", "done")
    assert_valid_history(_contents(await _messages(migrator_engine, cid)))


async def test_daily_cap_counts_message_turns_only(
    client_factory: ClientFactory, uow_factory: UowFactory
) -> None:
    client = client_factory(assistant_max_turns_per_day=2)
    cid = await new_conversation(client)
    tenant_id = await _tenant_id(client)
    async with uow_factory(tenant_id) as uow:
        for _ in range(3):  # decision batches never count
            uow.session.add(
                Turn(
                    tenant_id=tenant_id,
                    conversation_id=UUID(cid),
                    turn=0,
                    kind="decision",
                    client_key=uuid7(),
                    status="done",
                )
            )
    fake = install(client, reply)
    assert names(await send(client, cid))[-1] == "done"
    assert names(await send(client, cid))[-1] == "done"
    assert_problem(await send(client, cid), 429, "assistant.daily_limit")
    assert len(fake.chats) == 2
    # Yesterday's messages do not count: move every turn back past UTC midnight.
    async with uow_factory(tenant_id) as uow:
        await uow.session.execute(
            text("UPDATE assistant_turn SET started_at = started_at - interval '2 days'")
        )
    assert names(await send(client, cid))[-1] == "done"


# --- supersede -------------------------------------------------------------------------------


async def test_new_message_supersedes_open_actions_before_calling_the_ai(
    client: httpx.AsyncClient, migrator_engine: AsyncEngine
) -> None:
    cid = await new_conversation(client)
    seen: list[Any] = []

    async def script(req: ChatRequest) -> AsyncGenerator[AiEvent]:
        if req.message == "הצע":
            yield approval(req, ("adjust_stock", "c1"), ("create_item", "c2"))
            return
        seen.append(await _actions(migrator_engine, cid))
        seen.append(await _messages(migrator_engine, cid))
        seen.append(req.history)
        yield done(req)

    install(client, script)
    await send(client, cid, "הצע")
    assert names(await send(client, cid, "עזוב"))[-1] == "done"

    actions, stored, history = seen
    assert {a["status"] for a in actions} == {"superseded"}
    returns = [m for m in stored if m["content"]["parts"][0]["part_kind"] == "tool-return"]
    assert {(m["content"]["parts"][0]["tool_call_id"], m["turn"]) for m in returns} == {
        ("c1", 1),
        ("c2", 1),
    }
    assert {m["content"]["parts"][0]["tool_name"] for m in returns} == {
        "adjust_stock",
        "create_item",
    }
    assert_valid_history(history)


async def test_supersede_then_fail_leaves_a_valid_history(
    client: httpx.AsyncClient, migrator_engine: AsyncEngine
) -> None:
    cid = await new_conversation(client)
    histories: list[Any] = []

    async def script(req: ChatRequest) -> AsyncGenerator[AiEvent]:
        if req.message == "הצע":
            yield approval(req, ("adjust_stock", "c1"))
        elif req.message == "נכשל":
            raise httpx.ReadTimeout("slow")
        else:
            histories.append(req.history)
            yield done(req)

    install(client, script)
    await send(client, cid, "הצע")
    assert_stream_error(sse(await send(client, cid, "נכשל")), "assistant.unavailable")
    assert names(await send(client, cid, "שוב"))[-1] == "done"
    (history,) = histories
    assert_valid_history(history)
    assert prompts_of(history) == 2  # "הצע" and "נכשל"
    assert_valid_history(_contents(await _messages(migrator_engine, cid))[:-2])


async def test_stale_decision_turn_is_failed_not_sealed_and_its_approved_action_is_unknown(
    client: httpx.AsyncClient,
    frozen_clock: datetime,
    migrator_engine: AsyncEngine,
    uow_factory: UowFactory,
) -> None:
    cid = await new_conversation(client)
    tenant_id = await _tenant_id(client)
    async with uow_factory(tenant_id) as uow:
        session = uow.session
        conv = await AssistantRepo.get_conversation(session, UUID(cid))
        assert conv is not None
        conv.turn_count = 1
        await AssistantRepo.add_messages(
            session,
            tenant_id=tenant_id,
            conversation_id=UUID(cid),
            turn=1,
            contents=[user_prompt("הצע", frozen_clock), call_response(("adjust_stock", "c1"))],
        )
        session.add(
            PendingAction(
                tenant_id=tenant_id,
                conversation_id=UUID(cid),
                turn=1,
                tool_call_id="c1",
                tool="adjust_stock",
                args={},
                preview={},
                bound_versions={},
                invalidates=[],
                status="executing",
                decision="approve",
                expires_at=frozen_clock + timedelta(minutes=5),
                executing_until=frozen_clock - timedelta(seconds=1),
            )
        )
        session.add(
            Turn(
                tenant_id=tenant_id,
                conversation_id=UUID(cid),
                turn=1,
                kind="decision",
                client_key=uuid7(),
                status="running",
                started_at=frozen_clock - timedelta(seconds=121),
            )
        )
    fake = install(client, reply)
    assert names(await send(client, cid, "המשך"))[-1] == "done"

    decision, new = await _turns(migrator_engine, cid)
    assert (decision["kind"], decision["status"]) == ("decision", "failed")
    assert new["turn"] == 2
    (action,) = await _actions(migrator_engine, cid)
    # R38: it was approved and may have run: failed with an unknown outcome, not "cancelled".
    assert (action["status"], action["outcome"]) == ("failed", {"unknown": True})
    stored = await _messages(migrator_engine, cid)
    # Turn 1 gained only the unknown-outcome return: a failed decision turn is never sealed.
    assert [m["turn"] for m in stored] == [1, 1, 1, 2, 2]
    assert prompts_of(_contents(stored)) == 2
    assert_valid_history(fake.chats[0].history)
    assert_valid_history(_contents(stored))


async def test_a_message_during_a_live_lease_is_refused_and_leaves_the_action(
    client: httpx.AsyncClient,
    frozen_clock: datetime,
    migrator_engine: AsyncEngine,
    uow_factory: UowFactory,
) -> None:
    cid = await new_conversation(client)
    tenant_id = await _tenant_id(client)
    async with uow_factory(tenant_id) as uow:
        uow.session.add(
            PendingAction(
                tenant_id=tenant_id,
                conversation_id=UUID(cid),
                turn=1,
                tool_call_id="c1",
                tool="adjust_stock",
                args={},
                preview={},
                bound_versions={},
                invalidates=[],
                status="executing",
                decision="approve",
                expires_at=frozen_clock + timedelta(minutes=5),
                executing_until=frozen_clock + timedelta(seconds=50),
            )
        )
    fake = install(client, reply)
    assert_problem(await send(client, cid), 409, "assistant.turn_in_progress")
    assert fake.chats == []
    (action,) = await _actions(migrator_engine, cid)
    assert action["status"] == "executing"


# --- failures ------------------------------------------------------------------------------------


async def test_read_timeout_fails_the_turn_and_seals_the_history(
    client: httpx.AsyncClient, migrator_engine: AsyncEngine
) -> None:
    cid = await new_conversation(client)

    async def script(req: ChatRequest) -> AsyncGenerator[AiEvent]:
        yield ToolStart(tool="search_items", label_he="מחפש")
        raise httpx.ReadTimeout("slow")

    install(client, script)
    events = sse(await send(client, cid))
    assert [e["event"] for e in events] == ["tool_start", "error"]
    assert_stream_error(events, "assistant.unavailable")
    (turn,) = await _turns(migrator_engine, cid)
    assert turn["status"] == "failed"
    assert turn["final_event"] == events[-1]["data"]
    (call,) = await _calls(migrator_engine, cid)
    assert (call["outcome"], call["error_code"]) == ("timeout", "assistant.unavailable")
    messages = _contents(await _messages(migrator_engine, cid))
    assert len(messages) == 2
    assert prompts_of(messages) == 1
    assert_valid_history(messages)


@pytest.mark.parametrize(
    ("raised", "outcome"),
    [
        (httpx.ConnectError("down"), "error"),
        (RuntimeError("boom"), "error"),
        (ServiceUnavailable("assistant.unavailable", check="ai_service"), "circuit_open"),
    ],
)
async def test_other_failures_are_logged_by_kind(
    client: httpx.AsyncClient, migrator_engine: AsyncEngine, raised: Exception, outcome: str
) -> None:
    cid = await new_conversation(client)

    install(client, raising(raised))
    assert_stream_error(sse(await send(client, cid)), "assistant.unavailable")
    (call,) = await _calls(migrator_engine, cid)
    assert call["outcome"] == outcome


async def test_breaker_open_is_logged_as_circuit_open(
    client: httpx.AsyncClient, migrator_engine: AsyncEngine
) -> None:
    cid = await new_conversation(client)
    app_of(client).state.ai_client = AiServiceClient(
        "http://ai.test",
        "s",
        90,
        breaker=CircuitBreaker(threshold=1, open_seconds=60),
        transport=httpx.MockTransport(lambda request: httpx.Response(500)),
    )
    assert_stream_error(sse(await send(client, cid, "אחת")), "assistant.unavailable")
    assert_stream_error(sse(await send(client, cid, "שתיים")), "assistant.unavailable")
    calls = await _calls(migrator_engine, cid)
    assert [c["outcome"] for c in calls] == ["error", "circuit_open"]
    assert [t["status"] for t in await _turns(migrator_engine, cid)] == ["failed", "failed"]
    messages = _contents(await _messages(migrator_engine, cid))
    assert prompts_of(messages) == 2
    assert_valid_history(messages)


@pytest.mark.parametrize(
    ("code", "outcome"),
    [("assistant.model_unavailable", "model_unavailable"), ("assistant.turn_limit", "error")],
)
async def test_error_events_of_the_ai_service_are_relayed(
    client: httpx.AsyncClient, migrator_engine: AsyncEngine, code: str, outcome: str
) -> None:
    cid = await new_conversation(client)

    async def script(req: ChatRequest) -> AsyncGenerator[AiEvent]:
        yield ToolStart(tool="search_items", label_he="מחפש")
        yield ToolEnd(tool="search_items", ok=True)
        yield ErrorEvent(code=code, meta=META)

    install(client, script)
    events = sse(await send(client, cid))
    assert [e["event"] for e in events] == ["tool_start", "tool_end", "error"]
    assert_stream_error(events, code)
    (turn,) = await _turns(migrator_engine, cid)
    assert turn["status"] == "failed"
    (call,) = await _calls(migrator_engine, cid)
    assert (call["outcome"], call["error_code"], call["model"]) == (outcome, code, "qwen3:8b")
    assert len(await _messages(migrator_engine, cid)) == 2  # sealed: prompt + "couldn't answer"


async def test_the_turn_budget_is_enforced_by_the_producer(
    client_factory: ClientFactory, migrator_engine: AsyncEngine
) -> None:
    client = client_factory(ai_service_timeout_seconds=6, ai_turn_budget_seconds=1)
    cid = await new_conversation(client)

    async def script(req: ChatRequest) -> AsyncGenerator[AiEvent]:
        await asyncio.sleep(30)
        yield done(req)

    install(client, script)
    assert_stream_error(sse(await send(client, cid)), "assistant.turn_limit")
    (turn,) = await _turns(migrator_engine, cid)
    assert turn["status"] == "failed"
    (call,) = await _calls(migrator_engine, cid)
    assert (call["outcome"], call["error_code"]) == ("timeout", "assistant.turn_limit")
    assert len(await _messages(migrator_engine, cid)) == 2


async def test_a_stream_without_a_terminal_event_fails_the_turn(
    client: httpx.AsyncClient, migrator_engine: AsyncEngine
) -> None:
    cid = await new_conversation(client)

    async def script(req: ChatRequest) -> AsyncGenerator[AiEvent]:
        yield ToolStart(tool="search_items", label_he="מחפש")

    install(client, script)
    assert_stream_error(sse(await send(client, cid)), "assistant.unavailable")
    (call,) = await _calls(migrator_engine, cid)
    assert call["outcome"] == "error"


async def test_no_assistant_secret_means_unavailable(
    client_factory: ClientFactory, migrator_engine: AsyncEngine
) -> None:
    client = client_factory(assistant_token_secret="")
    cid = await new_conversation(client)
    install(client, reply)
    assert_problem(await send(client, cid), 503, "assistant.unavailable")
    assert await _turns(migrator_engine, cid) == []  # rolled back


async def test_no_database_connection_is_held_while_streaming(client: httpx.AsyncClient) -> None:
    cid = await new_conversation(client)
    engine = app_of(client).state.engine
    checked_out: list[int] = []

    async def script(req: ChatRequest) -> AsyncGenerator[AiEvent]:
        yield ToolStart(tool="search_items", label_he="מחפש")
        checked_out.append(engine.pool.checkedout())
        await asyncio.sleep(0.05)
        checked_out.append(engine.pool.checkedout())
        yield done(req)

    install(client, script)
    assert names(await send(client, cid))[-1] == "done"
    assert checked_out == [0, 0]


# --- decoupled producer ---------------------------------------------------------


async def test_a_disconnected_client_still_gets_its_turn_persisted(
    client: httpx.AsyncClient, migrator_engine: AsyncEngine
) -> None:
    cid = await new_conversation(client)
    app = app_of(client)
    release = asyncio.Event()

    async def script(req: ChatRequest) -> AsyncGenerator[AiEvent]:
        yield ToolStart(tool="search_items", label_he="מחפש")
        await release.wait()
        yield ToolEnd(tool="search_items", ok=True)
        yield done(req, "התשובה נשמרה")

    install(client, script)
    async with live_server(app) as url, httpx.AsyncClient(base_url=url) as live:
        async with live.stream(
            "POST",
            f"{BASE}/{cid}/messages",
            json={"text": "שאלה"},
            headers={**key(), **SSE_HEADERS},
        ) as response:
            seen = ""
            async for line in response.aiter_lines():
                seen += line + "\n"
                if "tool_start" in seen and line == "":
                    break
        await asyncio.sleep(0.3)  # the server notices the closed connection
        (turn,) = await _turns(migrator_engine, cid)
        assert turn["status"] == "running"
        release.set()
        await app.state.turn_runner.drain(5)

    (turn,) = await _turns(migrator_engine, cid)
    assert turn["status"] == "done"
    assert turn["final_event"]["text"] == "התשובה נשמרה"
    assert len(await _messages(migrator_engine, cid)) == 2
    (call,) = await _calls(migrator_engine, cid)
    assert call["outcome"] == "ok"
    detail = (await client.get(f"{BASE}/{cid}")).json()
    assert detail["messages"][-1]["text"] == "התשובה נשמרה"


async def test_events_are_not_gzipped_and_arrive_while_the_ai_is_still_working(
    client: httpx.AsyncClient,
) -> None:
    cid = await new_conversation(client)
    release = asyncio.Event()

    async def script(req: ChatRequest) -> AsyncGenerator[AiEvent]:
        yield ToolStart(tool="search_items", label_he="מחפש")
        await release.wait()
        yield done(req)

    install(client, script)
    async with live_server(app_of(client)) as url, httpx.AsyncClient(base_url=url) as live:
        async with live.stream(
            "POST",
            f"{BASE}/{cid}/messages",
            json={"text": "שאלה"},
            headers={**key(), **SSE_HEADERS, "Accept-Encoding": "gzip"},
        ) as response:
            assert response.status_code == 200
            assert "content-encoding" not in response.headers
            lines = response.aiter_lines()
            first = ""
            async with asyncio.timeout(5):
                async for line in lines:
                    first += line + "\n"
                    if line == "" and "tool_start" in first:
                        break
            assert not release.is_set()  # tool_start arrived before the stub finished
            release.set()
            rest = "".join([line + "\n" async for line in lines])
        assert "event: done" in rest


async def test_json_responses_are_still_compressed(client: httpx.AsyncClient) -> None:
    r = await client.get("/api/v1/openapi.json", headers={"Accept-Encoding": "gzip"})
    assert r.headers["content-encoding"] == "gzip"


async def test_shutdown_cancels_a_stuck_producer_and_closes_the_client(
    client: httpx.AsyncClient, migrator_engine: AsyncEngine
) -> None:
    cid = await new_conversation(client)
    started = asyncio.Event()

    async def script(req: ChatRequest) -> AsyncGenerator[AiEvent]:
        started.set()
        await asyncio.sleep(3600)
        yield done(req)

    fake = install(client, script)
    pending = asyncio.create_task(send(client, cid))
    await started.wait()
    runner = app_of(client).state.turn_runner
    await runner.drain(0)  # nothing finishes: the producer is stuck
    assert runner._tasks
    await runner.shutdown(drain_timeout=0)
    assert not runner._tasks
    assert fake.closed
    r = await pending
    assert r.status_code == 200
    assert "event: done" not in r.text
    (turn,) = await _turns(migrator_engine, cid)
    assert turn["status"] == "failed"
    assert len(await _messages(migrator_engine, cid)) == 2
    (call,) = await _calls(migrator_engine, cid)
    assert call["outcome"] == "error"


async def test_drain_returns_when_nothing_runs(client: httpx.AsyncClient) -> None:
    await app_of(client).state.turn_runner.drain(1)


async def test_a_late_producer_does_not_overwrite_a_turn_failed_as_stale(
    client: httpx.AsyncClient, frozen_clock: datetime, migrator_engine: AsyncEngine
) -> None:
    cid = await new_conversation(client)
    started, release = asyncio.Event(), asyncio.Event()

    async def script(req: ChatRequest) -> AsyncGenerator[AiEvent]:
        if req.message == "תקוע":
            started.set()
            await release.wait()
        yield done(req, "מאוחר" if req.message == "תקוע" else "בזמן")

    install(client, script)
    first = asyncio.create_task(send(client, cid, "תקוע"))
    await started.wait()
    set_clock(lambda: FROZEN_T0 + timedelta(seconds=500))  # the first turn is now stale
    assert names(await send(client, cid, "חדש"))[-1] == "done"
    set_clock(lambda: frozen_clock)
    release.set()
    await first
    await app_of(client).state.turn_runner.drain(5)
    old, new = await _turns(migrator_engine, cid)
    assert (old["status"], new["status"]) == ("failed", "done")
    assert old["final_event"]["code"] == "assistant.unavailable"
    messages = _contents(await _messages(migrator_engine, cid))
    assert prompts_of(messages) == 2
    assert_valid_history(messages)
