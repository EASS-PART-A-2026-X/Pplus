"""EX3 hardening (WS3): thumbs up/down with an optional comment on assistant answers."""

from __future__ import annotations

from collections.abc import AsyncGenerator
from typing import Any
from uuid import UUID

import httpx
import pytest
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncEngine

from app.ai_client.schemas import AiEvent, ChatRequest
from app.platform.ids import uuid7
from tests.conftest import SeededTenant, key
from tests.helpers import assert_problem, fetch
from tests.integration.assistant_support import done, install, names, new_conversation, send
from tests.integration.test_assistant_privacy import UowFactory

BASE = "/api/v1/assistant/conversations"


async def _answer(req: ChatRequest) -> AsyncGenerator[AiEvent]:
    yield done(req, "יש 12 יחידות")


async def _with_answer(client: httpx.AsyncClient) -> tuple[str, str]:
    cid = await new_conversation(client)
    install(client, _answer)
    assert names(await send(client, cid))[-1] == "done"
    detail = (await client.get(f"{BASE}/{cid}")).json()
    answer = next(m for m in detail["messages"] if m["role"] == "assistant")
    assert answer["feedback"] is None
    return cid, str(answer["id"])


def _url(cid: str, mid: str) -> str:
    return f"{BASE}/{cid}/messages/{mid}/feedback"


async def test_rate_change_comment_and_take_back(
    client: httpx.AsyncClient, migrator_engine: AsyncEngine
) -> None:
    cid, mid = await _with_answer(client)
    r = await client.put(_url(cid, mid), json={"rating": "up"}, headers=key())
    assert (r.status_code, r.json()) == (200, {"rating": "up", "comment": None})
    (row,) = await fetch(migrator_engine, "SELECT * FROM assistant_feedback")
    # Stored with what produced the answer (the scripted ai call's prompt version and model).
    assert (row["rating"], row["prompt_version"], row["model"]) == (
        "up",
        "assistant.v1",
        "qwen3:8b",
    )

    r = await client.put(
        _url(cid, mid), json={"rating": "down", "comment": "  שגוי  "}, headers=key()
    )
    assert r.json() == {"rating": "down", "comment": "שגוי"}
    assert len(await fetch(migrator_engine, "SELECT 1 FROM assistant_feedback")) == 1
    detail = (await client.get(f"{BASE}/{cid}")).json()
    shown = next(m for m in detail["messages"] if m["id"] == mid)
    assert shown["feedback"] == {"rating": "down", "comment": "שגוי"}

    assert (await client.delete(_url(cid, mid), headers=key())).status_code == 204
    assert (await client.delete(_url(cid, mid), headers=key())).status_code == 204  # none left
    assert await fetch(migrator_engine, "SELECT 1 FROM assistant_feedback") == []


async def test_only_an_answer_of_this_users_conversation_can_be_rated(
    client: httpx.AsyncClient, second_user_client: httpx.AsyncClient
) -> None:
    cid, mid = await _with_answer(client)
    detail = (await client.get(f"{BASE}/{cid}")).json()
    prompt = next(m for m in detail["messages"] if m["role"] == "user")
    body: dict[str, Any] = {"rating": "up"}
    for bad in (str(prompt["id"]), str(uuid7())):
        assert_problem(
            await client.put(_url(cid, bad), json=body, headers=key()),
            404,
            "assistant.message_not_found",
        )
    other = await second_user_client.put(_url(cid, mid), json=body, headers=key())
    assert_problem(other, 404, "assistant.conversation_not_found")


@pytest.mark.parametrize(
    "body",
    [{"rating": "meh"}, {}, {"rating": "up", "comment": "x" * 501}, {"rating": "up", "x": 1}],
)
async def test_feedback_body_validation(client: httpx.AsyncClient, body: dict[str, Any]) -> None:
    cid, mid = await _with_answer(client)
    assert_problem(
        await client.put(_url(cid, mid), json=body, headers=key()), 422, "validation.failed"
    )


async def test_feedback_needs_an_idempotency_key(client: httpx.AsyncClient) -> None:
    cid, mid = await _with_answer(client)
    r = await client.put(_url(cid, mid), json={"rating": "up"})
    assert_problem(r, 428, "idempotency.required")


async def test_feedback_is_tenant_isolated(
    client: httpx.AsyncClient, uow_factory: UowFactory, seeded_tenant: SeededTenant
) -> None:
    cid, mid = await _with_answer(client)
    await client.put(_url(cid, mid), json={"rating": "up"}, headers=key())
    async with uow_factory(seeded_tenant.tenant_id) as uow:
        count = (
            await uow.session.execute(text("SELECT count(*) FROM assistant_feedback"))
        ).scalar_one()
    assert count == 0  # RLS hides the other tenant's rows
    with pytest.raises(IntegrityError, match="fk_assistant_feedback"):
        async with uow_factory(seeded_tenant.tenant_id) as uow:
            await uow.session.execute(
                text(
                    "INSERT INTO assistant_feedback (id, tenant_id, conversation_id, message_id,"
                    " user_id, rating, created_at, updated_at) VALUES (:i,"
                    " NULLIF(current_setting('app.tenant_id', true), '')::uuid, :c, :m, :u, 'up',"
                    " now(), now())"
                ),
                {"i": uuid7(), "c": UUID(cid), "m": UUID(mid), "u": seeded_tenant.user_id},
            )
