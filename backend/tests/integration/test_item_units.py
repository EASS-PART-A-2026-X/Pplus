"""`GET/PUT /items/{id}/units` (spec 6.3, 7.1, 8.3 test 8 catalog part; plan D13, D25)."""

from __future__ import annotations

from collections.abc import Callable
from decimal import Decimal
from typing import Any
from uuid import UUID

import httpx
import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from app.platform.db import UnitOfWork
from app.platform.ids import uuid7
from tests.conftest import key
from tests.factories import HIER_CARTON, ensure_uoms, make_item
from tests.helpers import admin_id, assert_problem, audit_diff, fetch, outbox_payloads
from tests.integration.sql_helpers import insert_document, insert_location

UowFactory = Callable[[UUID | None], UnitOfWork]

PALLET: list[dict[str, Any]] = [
    *HIER_CARTON,
    {"uom_code": "pallet", "parent_uom_code": "carton", "factor_to_parent": "48"},
]


def _units_path(item_id: object) -> str:
    return f"/api/v1/items/{item_id}/units"


async def test_put_units_recomputes_factor_to_base(client: httpx.AsyncClient) -> None:
    item = await make_item(client)
    await ensure_uoms(client, "pallet")
    r = await client.put(_units_path(item.id), json={"version": 1, "units": PALLET}, headers=key())
    assert r.status_code == 200, r.text
    assert [u["uom_code"] for u in r.json()] == ["unit", "roll", "carton", "pallet"]
    got = {
        u["uom_code"]: u["factor_to_base"] for u in (await client.get(_units_path(item.id))).json()
    }
    assert got == {"unit": "1", "roll": "25", "carton": "250", "pallet": "12000"}
    assert [u["sort"] for u in r.json()] == [0, 1, 2, 3]
    assert (await client.get(f"/api/v1/items/{item.id}")).json()["version"] == 2


async def test_get_units_returns_tree_nodes(client: httpx.AsyncClient) -> None:
    item = await make_item(client)
    r = await client.get(_units_path(item.id))
    assert r.status_code == 200
    assert r.json()[2] == {
        "uom_code": "carton",
        "parent_uom_code": "roll",
        "factor_to_parent": "10",
        "factor_to_base": "250",
        "rounding": "nearest",
        "sort": 0,
    }


@pytest.mark.parametrize(
    ("units", "code"),
    [
        (
            [
                {"uom_code": "unit"},
                {"uom_code": "roll", "parent_uom_code": "carton", "factor_to_parent": "2"},
                {"uom_code": "carton", "parent_uom_code": "roll", "factor_to_parent": "3"},
            ],
            "uom.cycle",
        ),
        (
            [
                {"uom_code": "unit"},
                {"uom_code": "carton", "parent_uom_code": "pallet", "factor_to_parent": "10"},
            ],
            "uom.parent_missing",
        ),
        (
            [{"uom_code": "roll", "parent_uom_code": "carton", "factor_to_parent": "1"}],
            "uom.base_missing",
        ),
        (
            [
                {"uom_code": "unit"},
                {"uom_code": "roll", "parent_uom_code": "unit", "factor_to_parent": "1000000"},
                {"uom_code": "carton", "parent_uom_code": "roll", "factor_to_parent": "1000000"},
            ],
            "uom.factor_invalid",
        ),
        # A 0 factor fails the schema (`Factor` is gt=0; plan header override of D17).
        (
            [
                {"uom_code": "unit"},
                {"uom_code": "roll", "parent_uom_code": "unit", "factor_to_parent": "0"},
            ],
            "validation.failed",
        ),
        ([], "validation.failed"),
    ],
)
async def test_put_units_tree_errors(
    client: httpx.AsyncClient, units: list[dict[str, Any]], code: str
) -> None:
    item = await make_item(client, display="unit", units=None)
    await ensure_uoms(client, "roll", "carton", "pallet")
    r = await client.put(_units_path(item.id), json={"version": 1, "units": units}, headers=key())
    assert_problem(r, 422, code)
    assert (await client.get(f"/api/v1/items/{item.id}")).json()["version"] == 1


async def test_put_units_must_keep_display_unit(client: httpx.AsyncClient) -> None:
    item = await make_item(client)  # display carton
    r = await client.put(
        _units_path(item.id), json={"version": 1, "units": [{"uom_code": "unit"}]}, headers=key()
    )
    body = assert_problem(r, 422, "uom.not_defined_for_item")
    assert body["detail"] == "carton"


async def test_put_units_unknown_uom_is_422_unknown(client: httpx.AsyncClient) -> None:
    item = await make_item(client)
    units = [*HIER_CARTON, {"uom_code": "nope", "parent_uom_code": "unit", "factor_to_parent": "2"}]
    r = await client.put(_units_path(item.id), json={"version": 1, "units": units}, headers=key())
    body = assert_problem(r, 422, "validation.failed")
    assert [(e["loc"], e["code"]) for e in body["errors"]] == [
        (["body", "units", 3, "uom_code"], "unknown")
    ]


async def test_put_units_stale_version_is_409(
    client: httpx.AsyncClient, migrator_engine: AsyncEngine
) -> None:
    item = await make_item(client)
    await ensure_uoms(client, "pallet")
    await client.put(_units_path(item.id), json={"version": 1, "units": PALLET}, headers=key())
    r = await client.put(_units_path(item.id), json={"version": 1, "units": PALLET}, headers=key())
    body = assert_problem(r, 409, "version.conflict")
    assert body["current_version"] == 2
    assert body["changed_by"] == str(await admin_id(migrator_engine))


async def test_put_units_audits_and_emits_item_updated(
    client: httpx.AsyncClient, migrator_engine: AsyncEngine
) -> None:
    item = await make_item(client)
    await ensure_uoms(client, "pallet")
    r = await client.put(_units_path(item.id), json={"version": 1, "units": PALLET}, headers=key())
    assert r.status_code == 200
    changes = await audit_diff(migrator_engine, "item", item.id, "update")
    assert list(changes) == ["units"]
    assert [u["uom_code"] for u in changes["units"]["from"]] == ["unit", "roll", "carton"]
    assert [u["uom_code"] for u in changes["units"]["to"]] == ["unit", "roll", "carton", "pallet"]
    assert await outbox_payloads(migrator_engine, "item.updated") == [
        {"item_id": str(item.id), "fields": ["units"]}
    ]


async def test_put_units_requires_key_and_version(client: httpx.AsyncClient) -> None:
    item = await make_item(client)
    assert_problem(
        await client.put(_units_path(item.id), json={"version": 1, "units": HIER_CARTON}),
        428,
        "idempotency.required",
    )
    assert_problem(
        await client.put(_units_path(item.id), json={"units": HIER_CARTON}, headers=key()),
        422,
        "validation.failed",
    )
    missing = uuid7()
    assert_problem(await client.get(_units_path(missing)), 404, "not_found")
    assert_problem(
        await client.put(
            _units_path(missing), json={"version": 1, "units": HIER_CARTON}, headers=key()
        ),
        404,
        "not_found",
    )


async def test_put_units_replay_returns_same_tree(client: httpx.AsyncClient) -> None:
    item = await make_item(client)
    await ensure_uoms(client, "pallet")
    k = key()
    first = await client.put(_units_path(item.id), json={"version": 1, "units": PALLET}, headers=k)
    again = await client.put(_units_path(item.id), json={"version": 1, "units": PALLET}, headers=k)
    assert again.headers["Idempotency-Replayed"] == "true" and again.json() == first.json()


async def test_put_units_leaves_posted_lines_and_moves_untouched(
    client: httpx.AsyncClient,
    app_engine: AsyncEngine,
    migrator_engine: AsyncEngine,
    uow_factory: UowFactory,
) -> None:
    """Spec 8.3 test 8 (catalog half): snapshots on lines/moves survive a factor change."""
    item = await make_item(client)  # carton = 250 units
    tenant_id = (await fetch(app_engine, "SELECT tenant_id_by_slug('pplus') AS t"))[0]["t"]
    async with uow_factory(tenant_id) as uow:
        user = await admin_id(migrator_engine)
        loc_from = await insert_location(uow, kind="supplier")
        loc_to = await insert_location(uow)
        doc = await insert_document(uow, status="posted", number=1)
        line_id, move_id = uuid7(), uuid7()
        await uow.session.execute(
            text(
                "INSERT INTO document_line (id, tenant_id, document_id, line_no, item_id, qty,"
                " uom_code, uom_factor_snapshot, qty_base, location_from_id, location_to_id,"
                " created_at, updated_at) SELECT :id, tenant_id, :doc, 1, :item, 2, 'carton',"
                " 250, 500, :lf, :lt, now(), now() FROM item WHERE id = :item"
            ),
            {"id": line_id, "doc": doc, "item": item.id, "lf": loc_from, "lt": loc_to},
        )
        await uow.session.execute(
            text(
                "INSERT INTO stock_move (id, tenant_id, item_id, qty_base, uom_code,"
                " uom_factor_snapshot, qty_display, location_from_id, location_to_id,"
                " document_id, line_id, user_id, occurred_at, idempotency_key, created_at)"
                " SELECT :id, tenant_id, :item, 500, 'carton', 250, 2, :lf, :lt, :doc, :line,"
                " :user, now(), :key, now() FROM item WHERE id = :item"
            ),
            {
                "id": move_id,
                "item": item.id,
                "lf": loc_from,
                "lt": loc_to,
                "doc": doc,
                "line": line_id,
                "user": user,
                "key": str(move_id),
            },
        )
    sql_line = (
        "SELECT qty, uom_code, uom_factor_snapshot, qty_base FROM document_line WHERE id = :i"
    )
    sql_move = (
        "SELECT qty_base, uom_code, uom_factor_snapshot, qty_display FROM stock_move WHERE id = :i"
    )
    line_before = await fetch(migrator_engine, sql_line, i=line_id)
    move_before = await fetch(migrator_engine, sql_move, i=move_id)

    units = [
        {"uom_code": "unit"},
        {"uom_code": "roll", "parent_uom_code": "unit", "factor_to_parent": "30"},
        {"uom_code": "carton", "parent_uom_code": "roll", "factor_to_parent": "10"},
    ]
    r = await client.put(_units_path(item.id), json={"version": 1, "units": units}, headers=key())
    assert r.status_code == 200, r.text
    assert {u["uom_code"]: u["factor_to_base"] for u in r.json()}["carton"] == "300"

    assert await fetch(migrator_engine, sql_line, i=line_id) == line_before
    assert await fetch(migrator_engine, sql_move, i=move_id) == move_before
    assert move_before[0]["uom_factor_snapshot"] == Decimal(250)
    assert move_before[0]["qty_display"] == Decimal(2)
