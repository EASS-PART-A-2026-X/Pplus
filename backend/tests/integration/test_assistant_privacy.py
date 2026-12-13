"""EX3 hardening (WS3): deleting a conversation, the retention purge, and no text in logs."""

from __future__ import annotations

import asyncio
from collections.abc import AsyncGenerator, Callable
from datetime import UTC, datetime, timedelta
from uuid import UUID

import httpx
import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine, async_sessionmaker

from app.ai_client.schemas import (
    AiEvent,
    ApprovalRequired,
    ChatRequest,
    PendingOut,
    ResumeRequest,
    ToolEnd,
    ToolStart,
    user_prompt,
)
from app.modules.assistant.purge import main as purge_main
from app.modules.assistant.purge import purge
from app.modules.assistant.service import AssistantService
from app.platform.db import UnitOfWork
from app.platform.ids import uuid7
from tests.conftest import PgUrls, SeededTenant, app_settings, key
from tests.helpers import assert_problem, fetch
from tests.integration.assistant_support import (
    AT,
    META,
    call_response,
    decide,
    done,
    install,
    names,
    new_conversation,
    preview,
    send,
    sse,
)
from tests.integration.test_assistant_actions import _resume_started, _setup

UowFactory = Callable[[UUID | None], UnitOfWork]
BASE = "/api/v1/assistant/conversations"
NOW = datetime(2026, 12, 13, 12, 0, tzinfo=UTC)


async def _answer(req: ChatRequest) -> AsyncGenerator[AiEvent]:
    yield done(req)


# --- deleting a conversation ----------------------------------------------------------------------


async def test_deleting_a_conversation_removes_everything_and_is_audited(
    client: httpx.AsyncClient, migrator_engine: AsyncEngine
) -> None:
    cid = await new_conversation(client)
    install(client, _answer)
    assert names(await send(client, cid, "טקסט פרטי"))[-1] == "done"
    mid = next(
        m["id"]
        for m in (await client.get(f"{BASE}/{cid}")).json()["messages"]
        if m["role"] == "assistant"
    )
    await client.put(f"{BASE}/{cid}/messages/{mid}/feedback", json={"rating": "up"}, headers=key())

    assert (await client.delete(f"{BASE}/{cid}", headers=key())).status_code == 204
    for table in (
        "assistant_conversation",
        "assistant_message",
        "assistant_turn",
        "assistant_feedback",
    ):
        assert await fetch(migrator_engine, f"SELECT 1 FROM {table}") == [], table
    # The call log keeps its numbers (it holds no text) without the conversation.
    (call,) = await fetch(migrator_engine, "SELECT conversation_id FROM ai_call")
    assert call["conversation_id"] is None
    (audit,) = await fetch(migrator_engine, "SELECT * FROM audit_log WHERE entity = 'conversation'")
    assert (audit["action"], audit["entity_id"]) == ("delete", UUID(cid))
    assert audit["diff"] == {"turn_count": {"from": 1, "to": None}}
    assert "טקסט פרטי" not in str(audit)
    assert_problem(await client.get(f"{BASE}/{cid}"), 404, "assistant.conversation_not_found")
    again = await client.delete(f"{BASE}/{cid}", headers=key())
    assert_problem(again, 404, "assistant.conversation_not_found")


async def test_another_user_cannot_delete_it(
    client: httpx.AsyncClient, second_user_client: httpx.AsyncClient
) -> None:
    cid = await new_conversation(client)
    r = await second_user_client.delete(f"{BASE}/{cid}", headers=key())
    assert_problem(r, 404, "assistant.conversation_not_found")
    assert (await client.get(f"{BASE}/{cid}")).status_code == 200


async def test_a_running_turn_blocks_deleting(client: httpx.AsyncClient) -> None:
    cid = await new_conversation(client)
    started, release = asyncio.Event(), asyncio.Event()

    async def script(req: ChatRequest) -> AsyncGenerator[AiEvent]:
        started.set()
        await release.wait()
        yield done(req)

    install(client, script)
    first = asyncio.create_task(send(client, cid))
    await started.wait()
    r = await client.delete(f"{BASE}/{cid}", headers=key())
    assert_problem(r, 409, "assistant.turn_in_progress")
    release.set()
    await first
    assert (await client.delete(f"{BASE}/{cid}", headers=key())).status_code == 204


async def test_an_executing_write_blocks_deleting(client: httpx.AsyncClient) -> None:
    cid, fake = await _setup(client, "c1")
    gate = asyncio.Event()

    async def script(req: ResumeRequest) -> AsyncGenerator[AiEvent]:
        await gate.wait()
        yield ToolEnd(tool="adjust_stock", ok=True)

    fake.resume_script = script
    hung = asyncio.create_task(decide(client, cid, 1, {"c1": True}))
    await _resume_started(fake)
    assert_problem(
        await client.delete(f"{BASE}/{cid}", headers=key()), 409, "assistant.turn_in_progress"
    )
    gate.set()
    await hung


# --- the retention purge ---------------------------------------------------------


async def _seed_conversation(
    engine: AsyncEngine,
    tenant_id: UUID,
    user_id: UUID,
    age_days: int,
    *,
    turn_age_days: int | None = None,
) -> UUID:
    cid = uuid7()
    at = NOW - timedelta(days=age_days)
    async with engine.begin() as conn:
        await conn.execute(
            text(
                "INSERT INTO assistant_conversation (id, tenant_id, user_id, turn_count,"
                " created_at, updated_at) VALUES (:c, :t, :u, 1, :a, :a)"
            ),
            {"c": cid, "t": tenant_id, "u": user_id, "a": at},
        )
        await conn.execute(
            text(
                "INSERT INTO assistant_message (id, tenant_id, conversation_id, turn, seq,"
                " content, created_at, updated_at) VALUES (:i, :t, :c, 1, 1, '{}', :a, :a)"
            ),
            {"i": uuid7(), "t": tenant_id, "c": cid, "a": at},
        )
        turn_at = NOW - timedelta(days=turn_age_days if turn_age_days is not None else age_days)
        await conn.execute(
            text(
                "INSERT INTO assistant_turn (id, tenant_id, conversation_id, turn, kind,"
                " client_key, status, started_at, created_at, updated_at)"
                " VALUES (:i, :t, :c, 1, 'message',"
                " :k, 'done', :s, :a, :a)"
            ),
            {"i": uuid7(), "t": tenant_id, "c": cid, "k": uuid7(), "s": turn_at, "a": at},
        )
        await conn.execute(
            text(
                "INSERT INTO ai_call (id, tenant_id, conversation_id, agent, latency_ms, outcome,"
                " created_at, updated_at) VALUES (:i, :t, :c, 'assistant', 1, 'ok', :a, :a)"
            ),
            {"i": uuid7(), "t": tenant_id, "c": cid, "a": at},
        )
    return cid


async def test_the_purge_deletes_only_conversations_idle_past_the_retention(
    migrator_engine: AsyncEngine, app_engine: AsyncEngine, seeded_tenant: SeededTenant
) -> None:
    t, u = seeded_tenant.tenant_id, seeded_tenant.user_id
    old = await _seed_conversation(migrator_engine, t, u, 100)
    fresh = await _seed_conversation(migrator_engine, t, u, 10)
    revived = await _seed_conversation(migrator_engine, t, u, 100, turn_age_days=5)

    sessions = async_sessionmaker(app_engine, expire_on_commit=False)
    result = await AssistantService.purge_older_than(sessions, t, now=NOW, days=90)
    assert (result.conversations, result.messages, result.ai_calls) == (1, 1, 2)
    left = {r["id"] for r in await fetch(migrator_engine, "SELECT id FROM assistant_conversation")}
    assert left == {fresh, revived}
    assert old not in left
    # Nothing left to do: a second run is a no-op.
    again = await AssistantService.purge_older_than(sessions, t, now=NOW, days=90)
    assert again.conversations == 0


async def test_the_purge_command_reports_counts_only(
    migrated_db: PgUrls, migrator_engine: AsyncEngine, seeded_tenant: SeededTenant
) -> None:
    await _seed_conversation(migrator_engine, seeded_tenant.tenant_id, seeded_tenant.user_id, 400)
    settings = app_settings(migrated_db, assistant_retention_days=90)
    (line,) = await purge(settings, [seeded_tenant.slug])
    assert line == (f"purged tenant {seeded_tenant.slug}: 1 conversations, 1 messages, 1 ai calls")
    with pytest.raises(SystemExit):
        await purge(settings, ["no-such-tenant"])
    assert callable(purge_main)


# --- no assistant text in the logs -------------------------------------------------


async def test_no_message_text_or_tool_args_reach_the_logs(
    client: httpx.AsyncClient, capsys: pytest.CaptureFixture[str], caplog: pytest.LogCaptureFixture
) -> None:
    secret_msg, secret_arg, secret_err = "SECRETMSG-שלום", "SECRETARG-4711", "SECRETERR-boom"
    cid = await new_conversation(client)

    async def propose(req: ChatRequest) -> AsyncGenerator[AiEvent]:
        yield ToolStart(tool="search_items", label_he="מחפש")
        yield ToolEnd(tool="search_items", ok=True)
        if req.message == "crash":
            raise RuntimeError(secret_err + req.message)
        yield ApprovalRequired(
            new_messages=[user_prompt(req.message, AT), call_response(("adjust_stock", "c1"))],
            actions=[
                PendingOut(
                    tool_call_id="c1",
                    tool="adjust_stock",
                    args={"note": secret_arg},
                    preview=preview(secret_arg),
                )
            ],
            meta=META,
        )

    fake = install(client, propose)
    assert names(await send(client, cid, secret_msg))[-1] == "approval_required"
    assert names(await decide(client, cid, 1, {"c1": True}))[-1] == "done"
    # An unexpected crash whose exception message quotes text must not be logged either.
    crash = await send(client, cid, "crash")
    assert sse(crash)[-1]["event"] == "error"
    assert fake.chats

    seen = capsys.readouterr().out + caplog.text
    assert "request.completed" in seen  # the capture works
    for secret in (secret_msg, secret_arg, secret_err):
        assert secret not in seen
