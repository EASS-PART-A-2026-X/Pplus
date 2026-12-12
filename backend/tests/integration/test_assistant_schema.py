"""EX3 Task 3: assistant tables (migration 0012) and the audit `via` / `conversation_id`."""

from __future__ import annotations

import time
from collections.abc import Callable
from uuid import UUID

import httpx
import pytest
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncEngine

from app.modules.assistant.token import DelegationClaims, mint_token
from app.platform.db import UnitOfWork
from app.platform.ids import uuid7
from tests.conftest import SeededTenant, key
from tests.factories import make_item
from tests.helpers import fetch

UowFactory = Callable[[UUID | None], UnitOfWork]
ASSISTANT_TABLES = (
    "assistant_conversation",
    "assistant_message",
    "assistant_turn",
    "assistant_pending_action",
    "ai_call",
)
SECRET = b"test-assistant-secret-0123456789"
_T = "NULLIF(current_setting('app.tenant_id', true), '')::uuid"


def _token(user_id: UUID, tenant_id: UUID, conversation_id: UUID) -> dict[str, str]:
    claims = DelegationClaims(user_id, tenant_id, "owner", conversation_id, int(time.time()) + 180)
    return {"Authorization": f"Bearer {mint_token(claims, SECRET)}"}


async def _audit_rows(engine: AsyncEngine, item_id: str) -> list[dict[str, object]]:
    return await fetch(
        engine,
        "SELECT action, via, conversation_id, diff FROM audit_log"
        " WHERE entity = 'item' AND entity_id = :i ORDER BY at, id",
        i=UUID(item_id),
    )


async def test_audit_row_records_assistant(
    client: httpx.AsyncClient, migrator_engine: AsyncEngine
) -> None:
    item = await make_item(client)
    me = (await client.get("/api/v1/me")).json()
    conversation = uuid7()
    headers = {**_token(UUID(me["id"]), UUID(me["tenant"]["id"]), conversation), **key()}
    r = await client.patch(
        f"/api/v1/items/{item.id}", json={"version": 1, "name_en": "Via assistant"}, headers=headers
    )
    assert r.status_code == 200, r.text
    r = await client.patch(
        f"/api/v1/items/{item.id}", json={"version": 2, "name_en": "Via user"}, headers=key()
    )
    assert r.status_code == 200, r.text

    rows = await _audit_rows(migrator_engine, str(item.id))
    by_assistant, by_user = rows[-2], rows[-1]
    assert by_assistant["via"] == "assistant"
    assert by_assistant["conversation_id"] == conversation
    assert by_assistant["diff"] == {"name_en": {"from": None, "to": "Via assistant"}}
    assert by_user["via"] == "user" and by_user["conversation_id"] is None
    assert rows[0]["via"] == "user"

    audit = await client.get("/api/v1/audit", params={"entity": "item", "entity_id": str(item.id)})
    newest_first = audit.json()["items"]
    assert [(a["via"], a["conversation_id"]) for a in newest_first[:2]] == [
        ("user", None),
        ("assistant", str(conversation)),
    ]


async def test_audit_via_check_rejects_unknown_value(
    uow_factory: UowFactory, seeded_tenant: SeededTenant
) -> None:
    with pytest.raises(IntegrityError, match="ck_audit_log_via"):
        async with uow_factory(seeded_tenant.tenant_id) as uow:
            await uow.session.execute(
                text(
                    "INSERT INTO audit_log (id, tenant_id, entity, entity_id, action, diff, via,"
                    f" at) VALUES (:id, {_T}, 'item', :e, 'update', '{{}}', 'bogus', now())"
                ),
                {"id": uuid7(), "e": uuid7()},
            )


@pytest.mark.parametrize(
    ("sql", "constraint"),
    [
        ("UPDATE assistant_turn SET kind = 'bogus'", "ck_assistant_turn_kind"),
        ("UPDATE assistant_turn SET status = 'bogus'", "ck_assistant_turn_status"),
        (
            "UPDATE assistant_pending_action SET status = 'bogus'",
            "ck_assistant_pending_action_status",
        ),
        (
            "UPDATE assistant_pending_action SET decision = 'bogus'",
            "ck_assistant_pending_action_decision",
        ),
        ("UPDATE ai_call SET outcome = 'bogus'", "ck_ai_call_outcome"),
    ],
)
async def test_check_constraints_reject_unknown_values(
    uow_factory: UowFactory, seeded_tenant: SeededTenant, sql: str, constraint: str
) -> None:
    async with uow_factory(seeded_tenant.tenant_id) as uow:
        await _insert_all(uow, seeded_tenant.user_id)
    with pytest.raises(IntegrityError, match=constraint):
        async with uow_factory(seeded_tenant.tenant_id) as uow:
            await uow.session.execute(text(sql))


_CHILD_INSERTS = {
    "assistant_message": (
        "INSERT INTO assistant_message (id, tenant_id, conversation_id, turn, seq, content,"
        f" created_at, updated_at) VALUES (:id, {_T}, :c, 1, 2, '{{}}', now(), now())"
    ),
    "assistant_turn": (
        "INSERT INTO assistant_turn (id, tenant_id, conversation_id, turn, kind, client_key,"
        f" status, started_at, created_at, updated_at)"
        f" VALUES (:id, {_T}, :c, 1, 'message', gen_random_uuid(), 'running', now(), now(), now())"
    ),
    "assistant_pending_action": (
        "INSERT INTO assistant_pending_action (id, tenant_id, conversation_id, turn,"
        " tool_call_id, tool, args, preview, bound_versions, invalidates, status, expires_at,"
        f" created_at, updated_at) VALUES (:id, {_T}, :c, 1, 'x', 'adjust', '{{}}', '{{}}',"
        " '{}', '[]', 'pending', now(), now(), now())"
    ),
    "ai_call": (
        "INSERT INTO ai_call (id, tenant_id, conversation_id, agent, latency_ms, outcome,"
        f" created_at, updated_at) VALUES (:id, {_T}, :c, 'assistant', 1, 'ok', now(), now())"
    ),
}


@pytest.mark.parametrize("table", list(_CHILD_INSERTS))
async def test_child_cannot_reference_another_tenants_conversation(
    uow_factory: UowFactory, seeded_tenant: SeededTenant, app_engine: AsyncEngine, table: str
) -> None:
    async with uow_factory(seeded_tenant.tenant_id) as uow:
        conv = await _insert_all(uow, seeded_tenant.user_id)
    async with app_engine.connect() as conn:
        other = (
            await conn.execute(text("SELECT tenant_id_by_slug(:s)"), {"s": "pplus"})
        ).scalar_one()
    assert other != seeded_tenant.tenant_id
    with pytest.raises(IntegrityError, match="fk_"):
        async with uow_factory(other) as uow:
            await uow.session.execute(text(_CHILD_INSERTS[table]), {"id": uuid7(), "c": conv})


async def test_conversation_delete_cascades_and_nulls_ai_call(
    uow_factory: UowFactory, seeded_tenant: SeededTenant
) -> None:
    async with uow_factory(seeded_tenant.tenant_id) as uow:
        conv = await _insert_all(uow, seeded_tenant.user_id)
    async with uow_factory(seeded_tenant.tenant_id) as uow:
        await uow.session.execute(
            text("DELETE FROM assistant_conversation WHERE id = :c"), {"c": conv}
        )
    async with uow_factory(seeded_tenant.tenant_id) as uow:
        for table in ASSISTANT_TABLES[1:4]:
            n = (await uow.session.execute(text(f"SELECT count(*) FROM {table}"))).scalar_one()
            assert n == 0, table
        row = (
            await uow.session.execute(text("SELECT tenant_id, conversation_id FROM ai_call"))
        ).one()
    assert row.tenant_id == seeded_tenant.tenant_id and row.conversation_id is None


async def test_tables_force_rls(migrator_engine: AsyncEngine) -> None:
    rows = await fetch(
        migrator_engine,
        "SELECT relname, relrowsecurity AS rls, relforcerowsecurity AS forced FROM pg_class"
        " WHERE relname = ANY(:names)",
        names=list(ASSISTANT_TABLES),
    )
    assert {r["relname"] for r in rows} == set(ASSISTANT_TABLES)
    assert all(r["rls"] and r["forced"] for r in rows)


async def _insert_all(uow: UnitOfWork, user_id: UUID) -> UUID:
    s = uow.session
    conv, turn, action = uuid7(), uuid7(), uuid7()
    await s.execute(
        text(
            "INSERT INTO assistant_conversation (id, tenant_id, user_id, created_at, updated_at)"
            f" VALUES (:id, {_T}, :u, now(), now())"
        ),
        {"id": conv, "u": user_id},
    )
    await s.execute(
        text(
            "INSERT INTO assistant_message (id, tenant_id, conversation_id, turn, seq, content,"
            f" created_at, updated_at) VALUES (:id, {_T}, :c, 1, 1, '{{}}', now(), now())"
        ),
        {"id": uuid7(), "c": conv},
    )
    await s.execute(
        text(
            "INSERT INTO assistant_turn (id, tenant_id, conversation_id, turn, kind, client_key,"
            f" status, started_at, created_at, updated_at)"
            f" VALUES (:id, {_T}, :c, 1, 'message', :k, 'running', now(), now(), now())"
        ),
        {"id": turn, "c": conv, "k": uuid7()},
    )
    await s.execute(
        text(
            "INSERT INTO assistant_pending_action (id, tenant_id, conversation_id, turn,"
            " tool_call_id, tool, args, preview, bound_versions, invalidates, status, expires_at,"
            f" created_at, updated_at) VALUES (:id, {_T}, :c, 1, 'call-1', 'adjust',"
            " '{}', '{}', '{}', '[]', 'pending', now(), now(), now())"
        ),
        {"id": action, "c": conv},
    )
    await s.execute(
        text(
            "INSERT INTO ai_call (id, tenant_id, conversation_id, agent, latency_ms, outcome,"
            f" created_at, updated_at) VALUES (:id, {_T}, :c, 'assistant', 12, 'ok', now(), now())"
        ),
        {"id": uuid7(), "c": conv},
    )
    return conv


async def test_rows_invisible_to_another_tenant(
    uow_factory: UowFactory, seeded_tenant: SeededTenant
) -> None:
    async with uow_factory(seeded_tenant.tenant_id) as uow:
        await _insert_all(uow, seeded_tenant.user_id)
    for table in ASSISTANT_TABLES:
        async with uow_factory(seeded_tenant.tenant_id) as uow:
            n = (await uow.session.execute(text(f"SELECT count(*) FROM {table}"))).scalar_one()
        assert n == 1, table
        async with uow_factory(uuid7()) as uow:
            n = (await uow.session.execute(text(f"SELECT count(*) FROM {table}"))).scalar_one()
        assert n == 0, table


async def test_duplicate_client_key_rejected(
    uow_factory: UowFactory, seeded_tenant: SeededTenant
) -> None:
    async with uow_factory(seeded_tenant.tenant_id) as uow:
        conv = await _insert_all(uow, seeded_tenant.user_id)
        client_key = (
            await uow.session.execute(
                text("SELECT client_key FROM assistant_turn WHERE conversation_id = :c"),
                {"c": conv},
            )
        ).scalar_one()
    with pytest.raises(IntegrityError, match="uq_assistant_turn"):
        async with uow_factory(seeded_tenant.tenant_id) as uow:
            await uow.session.execute(
                text(
                    "INSERT INTO assistant_turn (id, tenant_id, conversation_id, turn, kind,"
                    " client_key, status, started_at, created_at, updated_at)"
                    f" VALUES (:id, {_T}, :c, 2, 'message', :k, 'running', now(), now(), now())"
                ),
                {"id": uuid7(), "c": conv, "k": client_key},
            )
