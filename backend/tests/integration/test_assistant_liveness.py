"""EX3 hardening (WS3, fix round 1): liveness on the database clock, reaping, purge safety."""

from __future__ import annotations

import asyncio
from collections.abc import AsyncGenerator
from datetime import timedelta
from uuid import UUID

import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine, async_sessionmaker

from app.ai_client.schemas import AiEvent, ChatRequest
from app.modules.assistant.purge import purge
from app.modules.assistant.repo import AssistantRepo
from app.modules.assistant.service import AssistantService
from app.platform.clock import utcnow
from app.platform.db import UnitOfWork
from app.platform.ids import uuid7
from tests.conftest import ClientFactory, PgUrls, SeededTenant, app_settings
from tests.helpers import fetch
from tests.integration.assistant_support import done, install, new_conversation, send, sse
from tests.integration.test_assistant_privacy import NOW, _seed_conversation


async def _running_turn(engine: AsyncEngine, tenant_id: UUID, user_id: UUID) -> tuple[UUID, UUID]:
    cid, tid = uuid7(), uuid7()
    async with engine.begin() as conn:
        await conn.execute(
            text(
                "INSERT INTO assistant_conversation (id, tenant_id, user_id, turn_count,"
                " created_at, updated_at) VALUES (:c, :t, :u, 1, now(), now())"
            ),
            {"c": cid, "t": tenant_id, "u": user_id},
        )
        await conn.execute(
            text(
                "INSERT INTO assistant_turn (id, tenant_id, conversation_id, turn, kind,"
                " client_key, status, started_at, created_at, updated_at, heartbeat_at)"
                " VALUES (:i, :t, :c, 1, 'message', :k, 'running', now(), now(), now(),"
                " now() - interval '1 hour')"
            ),
            {"i": tid, "t": tenant_id, "c": cid, "k": uuid7()},
        )
    return cid, tid


async def test_the_beat_is_stamped_with_the_database_clock(
    app_engine: AsyncEngine, migrator_engine: AsyncEngine, seeded_tenant: SeededTenant
) -> None:
    _, tid = await _running_turn(migrator_engine, seeded_tenant.tenant_id, seeded_tenant.user_id)
    async with UnitOfWork(
        async_sessionmaker(app_engine, expire_on_commit=False), seeded_tenant.tenant_id
    ) as uow:
        assert await AssistantRepo.beat(uow.session, tid) is False
        # One transaction: `now()` is the same instant the UPDATE stamped.
        same = await uow.session.scalar(
            text("SELECT heartbeat_at = now() FROM assistant_turn WHERE id = :i"), {"i": tid}
        )
    assert same is True


async def test_failing_a_stale_turn_is_conditional_on_the_last_beat(
    app_engine: AsyncEngine, migrator_engine: AsyncEngine, seeded_tenant: SeededTenant
) -> None:
    _, tid = await _running_turn(migrator_engine, seeded_tenant.tenant_id, seeded_tenant.user_id)
    sessions = async_sessionmaker(app_engine, expire_on_commit=False)
    async with UnitOfWork(sessions, seeded_tenant.tenant_id) as uow:
        beat = utcnow() - timedelta(hours=1)
        # A beat newer than the cutoff means the producer is alive: nothing is failed.
        assert not await AssistantRepo.fail_if_stale(uow.session, tid, beat - timedelta(minutes=1))
        assert await AssistantRepo.fail_if_stale(uow.session, tid, beat + timedelta(minutes=1))
        assert not await AssistantRepo.fail_if_stale(uow.session, tid, beat + timedelta(minutes=1))
    rows = await fetch(migrator_engine, "SELECT status FROM assistant_turn WHERE id = :i", i=tid)
    assert rows[0]["status"] == "failed"


async def test_a_message_turn_failed_as_stale_while_alive_stops_its_duplicate_run(
    client_factory: ClientFactory, migrator_engine: AsyncEngine
) -> None:
    client = client_factory(assistant_heartbeat_seconds=1, assistant_heartbeat_stale_seconds=3)
    cid = await new_conversation(client)
    started, stopped = asyncio.Event(), asyncio.Event()

    async def script(req: ChatRequest) -> AsyncGenerator[AiEvent]:
        started.set()
        try:
            await asyncio.Event().wait()
            yield done(req)  # pragma: no cover
        finally:
            stopped.set()

    install(client, script)
    first = asyncio.create_task(send(client, cid))
    await started.wait()
    async with migrator_engine.begin() as conn:  # another worker reaped it
        await conn.execute(text("UPDATE assistant_turn SET status = 'failed'"))
    async with asyncio.timeout(10):
        await stopped.wait()  # the next beat saw it and stopped the run
        events = sse(await first)
    assert events[-1]["event"] == "error"


async def test_the_purge_skips_a_conversation_a_turn_is_starting_on(
    app_engine: AsyncEngine, migrator_engine: AsyncEngine, seeded_tenant: SeededTenant
) -> None:
    t, u = seeded_tenant.tenant_id, seeded_tenant.user_id
    busy = await _seed_conversation(migrator_engine, t, u, 100)
    sessions = async_sessionmaker(app_engine, expire_on_commit=False)
    async with migrator_engine.begin() as conn:  # start_turn holds this lock while it works
        await conn.execute(
            text("SELECT 1 FROM assistant_conversation WHERE id = :c FOR UPDATE"), {"c": busy}
        )
        result = await AssistantService.purge_older_than(sessions, t, now=NOW, days=90)
        assert result.conversations == 0
    assert len(await fetch(migrator_engine, "SELECT 1 FROM assistant_conversation")) == 1
    result = await AssistantService.purge_older_than(sessions, t, now=NOW, days=90)
    assert result.conversations == 1


@pytest.mark.parametrize("days", [0, -1])
async def test_the_purge_command_refuses_a_retention_below_one_day(
    migrated_db: PgUrls, days: int
) -> None:
    with pytest.raises(SystemExit):
        await purge(app_settings(migrated_db), ["pplus"], days)


async def test_the_feedback_user_fk_is_indexed(migrator_engine: AsyncEngine) -> None:
    rows = await fetch(
        migrator_engine,
        "SELECT 1 FROM pg_indexes WHERE indexname = 'ix_assistant_feedback_tenant_id_user_id'",
    )
    assert rows
