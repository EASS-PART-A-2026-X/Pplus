"""`POST /items/{id}/publish|unpublish` (spec 6.3; plan D25)."""

from __future__ import annotations

from datetime import datetime

import httpx
from sqlalchemy.ext.asyncio import AsyncEngine

from app.platform.ids import uuid7
from tests.conftest import key
from tests.factories import make_item
from tests.helpers import assert_problem, audit_diff, outbox_payloads


async def test_publish_and_unpublish(
    client: httpx.AsyncClient, migrator_engine: AsyncEngine, frozen_clock: datetime
) -> None:
    item = await make_item(client)
    r = await client.post(f"/api/v1/items/{item.id}/publish", headers=key())
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["is_published"] is True and body["published_at"] == "2026-11-08T08:00:00Z"
    assert body["version"] == 2 and [u["uom_code"] for u in body["units"]] == [
        "unit",
        "roll",
        "carton",
    ]
    published = await audit_diff(migrator_engine, "item", item.id, "update")
    assert published["is_published"] == {"from": False, "to": True}

    r = await client.post(f"/api/v1/items/{item.id}/unpublish", headers=key())
    assert r.status_code == 200, r.text
    assert r.json()["is_published"] is False and r.json()["published_at"] is None
    assert r.json()["version"] == 3
    got = (await client.get(f"/api/v1/items/{item.id}")).json()
    assert got["is_published"] is False and got["published_at"] is None
    assert [p["fields"] for p in await outbox_payloads(migrator_engine, "item.updated")] == [
        ["is_published", "published_at"]
    ] * 2


async def test_publish_twice_returns_same_state_without_new_event(
    client: httpx.AsyncClient, migrator_engine: AsyncEngine
) -> None:
    item = await make_item(client)
    first = (await client.post(f"/api/v1/items/{item.id}/publish", headers=key())).json()
    second = await client.post(f"/api/v1/items/{item.id}/publish", headers=key())
    assert second.status_code == 200
    assert second.json()["published_at"] == first["published_at"]
    assert second.json()["version"] == first["version"] == 2
    assert len(await outbox_payloads(migrator_engine, "item.updated")) == 1
    r = await client.post(f"/api/v1/items/{uuid7()}/unpublish", headers=key())
    assert_problem(r, 404, "not_found")
    again = await client.post(f"/api/v1/items/{item.id}/unpublish", headers=key())
    assert again.json()["is_published"] is False
    noop = await client.post(f"/api/v1/items/{item.id}/unpublish", headers=key())
    assert noop.json()["version"] == again.json()["version"] == 3


async def test_publish_replay_does_not_emit_twice(
    client: httpx.AsyncClient, migrator_engine: AsyncEngine
) -> None:
    item = await make_item(client)
    k = key()
    await client.post(f"/api/v1/items/{item.id}/publish", headers=k)
    r = await client.post(f"/api/v1/items/{item.id}/publish", headers=k)
    assert r.headers["Idempotency-Replayed"] == "true"
    assert len(await outbox_payloads(migrator_engine, "item.updated")) == 1


async def test_publish_unknown_item_is_404(client: httpx.AsyncClient) -> None:
    assert_problem(
        await client.post(f"/api/v1/items/{uuid7()}/publish", headers=key()), 404, "not_found"
    )


async def test_publish_requires_key(client: httpx.AsyncClient) -> None:
    item = await make_item(client)
    r = await client.post(f"/api/v1/items/{item.id}/publish")
    assert_problem(r, 428, "idempotency.required")
