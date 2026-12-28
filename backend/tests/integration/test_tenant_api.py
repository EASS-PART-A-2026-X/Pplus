"""Tenant endpoints (spec §6.2) and the route-level idempotency/principal tests (R7)."""

from __future__ import annotations

from collections.abc import Callable
from uuid import UUID

import httpx
import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from app.platform.db import UnitOfWork
from app.platform.ids import uuid7
from tests.conftest import key
from tests.helpers import assert_problem

UowFactory = Callable[[UUID | None], UnitOfWork]
RULES = "/api/v1/tenant/rules"
CAPS = "/api/v1/tenant/capabilities"


async def _rows(
    app_engine: AsyncEngine, uow_factory: UowFactory, sql: str, **params: object
) -> list[tuple[object, ...]]:
    async with app_engine.connect() as conn:
        tid = (await conn.execute(text("SELECT tenant_id_by_slug('pplus')"))).scalar_one()
    async with uow_factory(tid) as uow:
        return [tuple(r) for r in (await uow.session.execute(text(sql), params)).all()]


async def _audit(
    app_engine: AsyncEngine, uow_factory: UowFactory, action: str
) -> list[tuple[object, ...]]:
    return await _rows(
        app_engine,
        uow_factory,
        "SELECT a.diff, u.email FROM audit_log a"
        ' JOIN "user" u ON u.id = a.user_id'
        " WHERE a.entity = 'tenant' AND a.action = :a ORDER BY a.at",
        a=action,
    )


async def test_shape_returns_seeded_profile(client: httpx.AsyncClient) -> None:
    r = await client.get("/api/v1/tenant/shape")
    assert r.status_code == 200
    s = r.json()
    assert s["profile"] == "business" and "lots" not in s["capabilities"]
    assert s["capabilities"] == sorted(s["capabilities"])
    assert s["document_requirements"]["receipt"]["lot_no"] == "hidden"
    assert s["rules"]["picking_policy"] == "fifo"
    assert isinstance(s["terminology"], dict) and s["terminology"]


async def test_get_capabilities(client: httpx.AsyncClient) -> None:
    r = await client.get(CAPS)
    assert r.status_code == 200
    body = r.json()
    assert body["profile"] == "business"
    assert set(body) == {"profile", "capabilities", "on", "off"}
    assert "multi_uom" in body["capabilities"]


async def test_get_rules(client: httpx.AsyncClient) -> None:
    r = await client.get(RULES)
    assert r.status_code == 200
    assert r.json()["allow_negative_stock"] is False


async def test_dev_principal_resolves_seeded_admin(
    client: httpx.AsyncClient, app_engine: AsyncEngine, uow_factory: UowFactory
) -> None:
    r = await client.patch(RULES, json={"allow_negative_stock": True}, headers=key())
    assert r.status_code == 200
    rows = await _audit(app_engine, uow_factory, "rules")
    assert [row[1] for row in rows] == ["admin@pplus.local"]


async def test_second_user_is_the_actor(
    second_user_client: httpx.AsyncClient, app_engine: AsyncEngine, uow_factory: UowFactory
) -> None:
    r = await second_user_client.patch(RULES, json={"vat_rate": "17"}, headers=key())
    assert r.status_code == 200
    rows = await _audit(app_engine, uow_factory, "rules")
    assert [row[1] for row in rows] == ["second@pplus.local"]


async def test_session_auth_mode_without_cookie_is_401(
    client_factory: Callable[..., httpx.AsyncClient],
) -> None:
    r = await client_factory(auth_mode="session").get("/api/v1/tenant/shape")
    assert_problem(r, 401, "auth.unauthenticated")


async def test_patch_rules_partial_and_audited(
    client: httpx.AsyncClient, app_engine: AsyncEngine, uow_factory: UowFactory
) -> None:
    before = (await client.get(RULES)).json()
    r = await client.patch(RULES, json={"allow_negative_stock": True}, headers=key())
    assert r.status_code == 200
    after = r.json()
    assert after["allow_negative_stock"] is True
    assert {k: v for k, v in after.items() if k != "allow_negative_stock"} == {
        k: v for k, v in before.items() if k != "allow_negative_stock"
    }
    assert (await client.get(RULES)).json() == after
    assert (await client.get("/api/v1/tenant/shape")).json()["rules"] == after
    rows = await _audit(app_engine, uow_factory, "rules")
    assert [row[0] for row in rows] == [{"allow_negative_stock": {"from": False, "to": True}}]


async def test_patch_rules_decimal_stays_exact(client: httpx.AsyncClient) -> None:
    r = await client.patch(RULES, json={"vat_rate": "17.5"}, headers=key())
    assert r.status_code == 200
    assert r.json()["vat_rate"] == "17.5"


async def test_patch_rules_rejects_extra_field(client: httpx.AsyncClient) -> None:
    r = await client.patch(RULES, json={"foo": 1}, headers=key())
    assert_problem(r, 422, "validation.failed")
    assert r.json()["errors"][0]["loc"][-1] == "foo"


async def test_patch_rules_explicit_null_is_422(
    client: httpx.AsyncClient, app_engine: AsyncEngine, uow_factory: UowFactory
) -> None:
    r = await client.patch(RULES, json={"allow_negative_stock": None}, headers=key())
    assert_problem(r, 422, "validation.failed")
    assert r.json()["errors"][0]["loc"][-1] == "allow_negative_stock"
    assert (await client.get(RULES)).json()["allow_negative_stock"] is False
    assert await _audit(app_engine, uow_factory, "rules") == []


async def test_patch_rules_invalid_value_is_422(client: httpx.AsyncClient) -> None:
    r = await client.patch(RULES, json={"picking_policy": "lifo"}, headers=key())
    assert_problem(r, 422, "validation.failed")


# --- idempotency through a real keyed route (spec test 6) ---------------------------


async def test_same_key_same_body_replays_once(
    client: httpx.AsyncClient, app_engine: AsyncEngine, uow_factory: UowFactory
) -> None:
    k = {"Idempotency-Key": str(uuid7())}
    r1 = await client.patch(RULES, json={"vat_rate": "17"}, headers=k)
    r2 = await client.patch(RULES, json={"vat_rate": "17"}, headers=k)
    assert r1.status_code == r2.status_code == 200
    assert r2.json() == r1.json()
    assert "Idempotency-Replayed" not in r1.headers
    assert r2.headers["Idempotency-Replayed"] == "true"
    assert len(await _audit(app_engine, uow_factory, "rules")) == 1


async def test_same_key_different_body_is_mismatch(client: httpx.AsyncClient) -> None:
    k = {"Idempotency-Key": str(uuid7())}
    assert (await client.patch(RULES, json={"vat_rate": "17"}, headers=k)).status_code == 200
    r = await client.patch(RULES, json={"vat_rate": "16"}, headers=k)
    assert_problem(r, 422, "idempotency.mismatch")
    assert (await client.get(RULES)).json()["vat_rate"] == "17"


@pytest.mark.parametrize("path", [RULES, CAPS])
async def test_missing_key_is_428(client: httpx.AsyncClient, path: str) -> None:
    r = await client.patch(path, json={})
    assert_problem(r, 428, "idempotency.required")


async def test_failed_request_releases_key(
    client: httpx.AsyncClient, app_engine: AsyncEngine, uow_factory: UowFactory
) -> None:
    k = {"Idempotency-Key": str(uuid7())}
    bad = await client.patch(RULES, json={"picking_policy": "lifo"}, headers=k)
    assert bad.status_code == 422
    assert await _rows(app_engine, uow_factory, "SELECT 1 FROM idempotency") == []
    ok = await client.patch(RULES, json={"picking_policy": "fefo"}, headers=k)
    assert ok.status_code == 200 and "Idempotency-Replayed" not in ok.headers
    assert ok.json()["picking_policy"] == "fefo"


# --- capabilities -------------------------------------------------------------------


async def test_enable_lots_without_locations_is_422(
    client: httpx.AsyncClient, app_engine: AsyncEngine, uow_factory: UowFactory
) -> None:
    r = await client.patch(CAPS, json={"on": ["lots"]}, headers=key())
    assert_problem(r, 422, "capability.dependency_missing")
    assert "locations" in r.json()["detail"]
    assert await _audit(app_engine, uow_factory, "capabilities") == []
    assert "lots" not in (await client.get(CAPS)).json()["capabilities"]


async def test_enable_lots_with_locations_opens_route(
    client: httpx.AsyncClient, app_engine: AsyncEngine, uow_factory: UowFactory
) -> None:
    r = await client.patch(CAPS, json={"on": ["lots", "locations"]}, headers=key())
    assert r.status_code == 200
    body = r.json()
    assert {"lots", "locations"} <= set(body["capabilities"])
    assert body["on"] == ["lots", "locations"]
    assert body["capabilities"] == sorted(body["capabilities"])
    lots = await client.get("/api/v1/lots")
    assert lots.status_code == 200 and lots.json() == {"items": [], "next_cursor": None}
    assert (await client.get(CAPS)).json() == body
    assert "lots" in (await client.get("/api/v1/tenant/shape")).json()["capabilities"]
    rows = await _audit(app_engine, uow_factory, "capabilities")
    assert len(rows) == 1
    assert rows[0][0] == {"on": {"from": [], "to": ["lots", "locations"]}}


async def test_unknown_capability_is_422(client: httpx.AsyncClient) -> None:
    r = await client.patch(CAPS, json={"on": ["telepathy"]}, headers=key())
    assert_problem(r, 422, "capability.unknown")
    assert "telepathy" in r.json()["detail"]


async def test_off_list_removes_profile_capability(client: httpx.AsyncClient) -> None:
    r = await client.patch(CAPS, json={"off": ["barcode"]}, headers=key())
    assert r.status_code == 200
    assert "barcode" not in r.json()["capabilities"] and r.json()["off"] == ["barcode"]
    r = await client.patch(CAPS, json={"off": []}, headers=key())
    assert "barcode" in r.json()["capabilities"] and r.json()["off"] == []


async def test_turning_off_a_dependency_is_422(client: httpx.AsyncClient) -> None:
    # business has computed_reorder, which depends on suppliers.
    r = await client.patch(CAPS, json={"off": ["suppliers"]}, headers=key())
    assert_problem(r, 422, "capability.dependency_missing")
    assert "suppliers" in r.json()["detail"]


async def test_patch_capabilities_rejects_extra_field(client: httpx.AsyncClient) -> None:
    r = await client.patch(CAPS, json={"foo": []}, headers=key())
    assert_problem(r, 422, "validation.failed")


async def test_patch_capabilities_replays(
    client: httpx.AsyncClient, app_engine: AsyncEngine, uow_factory: UowFactory
) -> None:
    k = {"Idempotency-Key": str(uuid7())}
    body = {"on": ["locations"]}
    r1 = await client.patch(CAPS, json=body, headers=k)
    r2 = await client.patch(CAPS, json=body, headers=k)
    assert r1.status_code == r2.status_code == 200 and r2.json() == r1.json()
    assert r2.headers["Idempotency-Replayed"] == "true"
    assert len(await _audit(app_engine, uow_factory, "capabilities")) == 1
