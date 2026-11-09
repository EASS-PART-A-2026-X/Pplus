"""Shared test helpers (Task 5.1 extends `assert_problem`)."""

from __future__ import annotations

import re
from typing import Any
from unittest.mock import ANY
from uuid import UUID

import httpx
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from app.platform.messages import MESSAGES

PROBLEM_KEYS = {
    "type",
    "title",
    "status",
    "detail",
    "code",
    "instance",
    "errors",
    "message_he",
    "message_en",
}
ANY_MESSAGES: dict[str, Any] = {"message_he": ANY, "message_en": ANY}
HEBREW = re.compile("[֐-׿]")  # the Hebrew Unicode block


def assert_problem_raw(body: dict[str, Any], code: str) -> dict[str, Any]:
    """Assert a problem body's shape and its Hebrew/English messages for `code` (D23)."""
    assert set(body) >= PROBLEM_KEYS, body
    assert body["code"] == code, body
    assert body["type"].endswith(code), body
    he, en = MESSAGES[code]
    assert body["message_he"] == he, body
    assert HEBREW.search(body["message_he"]), body
    assert body["title"] == body["message_en"] == en, body
    assert isinstance(body["errors"], list), body
    return body


def assert_problem(r: httpx.Response, status: int, code: str) -> dict[str, Any]:
    """Assert an RFC 9457 problem response with `status` and `code`; returns its body."""
    assert r.status_code == status, r.text
    assert r.headers["content-type"].split(";")[0] == "application/problem+json"
    body: dict[str, Any] = r.json()
    assert body["status"] == status, body
    return assert_problem_raw(body, code)


async def fetch(engine: AsyncEngine, sql: str, **params: object) -> list[dict[str, Any]]:
    """Run a read-only query on `engine` (use the migrator engine to bypass nothing but grants)."""
    async with engine.connect() as conn:
        rows = (await conn.execute(text(sql), params)).mappings().all()
    return [dict(r) for r in rows]


async def audit_actions(engine: AsyncEngine, entity: str, entity_id: UUID) -> list[str]:
    """Audit actions recorded for one entity, oldest first (read through `engine`)."""
    rows = await fetch(
        engine,
        "SELECT action FROM audit_log WHERE entity = :e AND entity_id = :i ORDER BY at, id",
        e=entity,
        i=entity_id,
    )
    return [r["action"] for r in rows]


ADMIN_EMAIL = "admin@pplus.local"


async def admin_id(engine: AsyncEngine) -> UUID:
    """Id of the seeded admin user of tenant `pplus` (ids are generated per seed)."""
    rows = await fetch(engine, 'SELECT id FROM "user" WHERE email = :e', e=ADMIN_EMAIL)
    found = rows[0]["id"]
    assert isinstance(found, UUID)
    return found


async def audit_diff(
    engine: AsyncEngine, entity: str, entity_id: UUID | str, action: str
) -> dict[str, Any]:
    """The `diff` of the newest audit row for (entity, entity_id, action)."""
    rows = await fetch(
        engine,
        "SELECT diff FROM audit_log WHERE entity = :e AND entity_id = :i AND action = :a"
        " ORDER BY at DESC, id DESC LIMIT 1",
        e=entity,
        i=UUID(str(entity_id)),
        a=action,
    )
    assert rows, f"no {action} audit row for {entity} {entity_id}"
    diff: dict[str, Any] = rows[0]["diff"]
    return diff


async def outbox_payloads(engine: AsyncEngine, event_type: str) -> list[dict[str, Any]]:
    """Payloads of every outbox event of `event_type`, oldest first."""
    rows = await fetch(
        engine,
        "SELECT payload FROM outbox WHERE event_type = :t ORDER BY id",
        t=event_type,
    )
    return [r["payload"] for r in rows]
