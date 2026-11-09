"""Migration 0006: documents + ledger tables, constraints, RLS, grants, immutability."""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass
from decimal import Decimal
from typing import Any
from uuid import UUID

import pytest
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError, IntegrityError
from sqlalchemy.ext.asyncio import AsyncEngine, create_async_engine

from app.platform.db import UnitOfWork
from app.platform.ids import uuid7
from app.platform.messages import DEFAULT_ADJUSTMENT_REASONS
from tests.conftest import PgUrls, SeededTenant, run_alembic
from tests.integration.sql_helpers import (
    ensure_reason,
    ensure_uom,
    insert_document,
    insert_document_line,
    insert_location,
    insert_min_item,
    insert_stock_move,
    insert_user,
)

LEDGER_TABLES = (
    "document",
    "document_line",
    "document_counter",
    "adjustment_reason",
    "stock_move",
    "stock_balance",
    "balance_check",
)
UowFactory = Callable[[UUID | None], UnitOfWork]
_T = "NULLIF(current_setting('app.tenant_id', true), '')::uuid"


def _sqlstate(exc: BaseException) -> str | None:
    return getattr(getattr(exc, "orig", None), "sqlstate", None)


@dataclass(frozen=True)
class Graph:
    """One row of every parent a document / line / move / balance can reference."""

    item: UUID
    uom: str
    reason: str
    loc_a: UUID
    loc_b: UUID
    user: UUID
    document: UUID
    line: UUID
    move: UUID


async def _graph(uow: UnitOfWork, tag: str) -> Graph:
    item = await insert_min_item(uow, sku=f"{tag}-1")
    uom = f"{tag}_uom"
    await ensure_uom(uow, uom)
    reason = await ensure_reason(uow, f"{tag}_reason")
    loc_a = await insert_location(uow)
    loc_b = await insert_location(uow, kind="adjustment")
    user = await insert_user(uow, f"{tag}@example.com")
    document = await insert_document(uow, reason_code=reason)
    line = await insert_document_line(
        uow, document_id=document, item_id=item, location_from_id=loc_a, location_to_id=loc_b
    )
    move = await insert_stock_move(
        uow,
        item_id=item,
        location_from_id=loc_a,
        location_to_id=loc_b,
        document_id=document,
        line_id=line,
        user_id=user,
        reason_code=reason,
    )
    return Graph(item, uom, reason, loc_a, loc_b, user, document, line, move)


async def _second_tenant(migrator_engine: AsyncEngine) -> UUID:
    tid = uuid7()
    async with migrator_engine.begin() as conn:
        await conn.execute(text("SELECT set_config('app.tenant_id', :t, true)"), {"t": str(tid)})
        await conn.execute(
            text(
                "INSERT INTO tenant (id, slug, name_he, profile, rules, business_hours,"
                " terminology, created_at, updated_at) VALUES (:id, 'other', 'x', 'basic',"
                " '{}', '{}', '{}', now(), now())"
            ),
            {"id": tid},
        )
    return tid


# --------------------------------------------------------------------------------------
# RLS, grants, immutability
# --------------------------------------------------------------------------------------


async def test_document_and_ledger_tables_force_rls(migrator_engine: AsyncEngine) -> None:
    async with migrator_engine.connect() as conn:
        rows = (
            await conn.execute(
                text(
                    "SELECT relname, relrowsecurity, relforcerowsecurity FROM pg_class"
                    " WHERE relkind = 'r' AND relname = ANY(:t)"
                ),
                {"t": list(LEDGER_TABLES)},
            )
        ).all()
        policies = set(
            (
                await conn.execute(
                    text("SELECT tablename FROM pg_policies WHERE policyname = 'tenant_isolation'")
                )
            ).scalars()
        )
    assert len(rows) == len(LEDGER_TABLES)
    assert all(r.relrowsecurity and r.relforcerowsecurity for r in rows)
    assert set(LEDGER_TABLES) <= policies


async def test_app_role_stock_move_privileges(migrator_engine: AsyncEngine) -> None:
    async with migrator_engine.connect() as conn:
        row = (
            await conn.execute(
                text(
                    "SELECT has_table_privilege('pplus_app', 'stock_move', 'UPDATE') AS u,"
                    " has_table_privilege('pplus_app', 'stock_move', 'DELETE') AS d,"
                    " has_table_privilege('pplus_app', 'stock_move', 'TRUNCATE') AS tr,"
                    " has_table_privilege('pplus_app', 'stock_move', 'INSERT') AS i,"
                    " has_table_privilege('pplus_app', 'stock_move', 'SELECT') AS s,"
                    " has_table_privilege('pplus_app', 'stock_balance', 'UPDATE') AS bu"
                )
            )
        ).one()
    assert (row.u, row.d, row.tr, row.i, row.s, row.bu) == (False, False, False, True, True, True)


@pytest.mark.parametrize(
    "statement",
    [
        "UPDATE stock_move SET qty_display = 2 WHERE id = :id",
        "DELETE FROM stock_move WHERE id = :id",
    ],
)
async def test_app_role_cannot_update_or_delete_stock_move(
    uow_factory: UowFactory, seeded_tenant: SeededTenant, statement: str
) -> None:
    async with uow_factory(seeded_tenant.tenant_id) as uow:
        graph = await _graph(uow, "home")
    with pytest.raises(DBAPIError) as excinfo:
        async with uow_factory(seeded_tenant.tenant_id) as uow:
            await uow.session.execute(text(statement), {"id": graph.move})
    assert _sqlstate(excinfo.value) == "42501"  # insufficient_privilege


@pytest.mark.parametrize(
    "statement",
    [
        "UPDATE stock_move SET qty_display = 2 WHERE id = :id",
        "DELETE FROM stock_move WHERE id = :id",
    ],
)
async def test_trigger_blocks_update_and_delete_even_for_owner(
    uow_factory: UowFactory,
    seeded_tenant: SeededTenant,
    migrator_engine: AsyncEngine,
    statement: str,
) -> None:
    async with uow_factory(seeded_tenant.tenant_id) as uow:
        graph = await _graph(uow, "home")
    with pytest.raises(DBAPIError) as excinfo:
        async with migrator_engine.begin() as conn:
            await conn.execute(
                text("SELECT set_config('app.tenant_id', :t, true)"),
                {"t": str(seeded_tenant.tenant_id)},
            )
            await conn.execute(text(statement), {"id": graph.move})
    assert _sqlstate(excinfo.value) == "P0001"
    assert "append-only" in str(excinfo.value)


async def test_ledger_rows_invisible_to_other_tenant(
    uow_factory: UowFactory, seeded_tenant: SeededTenant
) -> None:
    async with uow_factory(seeded_tenant.tenant_id) as uow:
        graph = await _graph(uow, "home")
        await uow.session.execute(
            text("INSERT INTO document_counter (tenant_id, kind) VALUES (" + _T + ", 'receipt')")
        )
        await uow.session.execute(
            text(
                "INSERT INTO stock_balance (tenant_id, item_id, location_id, updated_at)"
                " VALUES (" + _T + ", :i, :l, now())"
            ),
            {"i": graph.item, "l": graph.loc_a},
        )
        await uow.session.execute(
            text(
                "INSERT INTO balance_check (id, tenant_id, run_at, drift, drift_count,"
                " triggered_by) VALUES (:id, " + _T + ", now(), '[]'::jsonb, 0, 'manual')"
            ),
            {"id": uuid7()},
        )
    async with uow_factory(seeded_tenant.tenant_id) as uow:
        for table in LEDGER_TABLES:
            count = (await uow.session.execute(text(f"SELECT count(*) FROM {table}"))).scalar_one()
            assert count == 1, table
    async with uow_factory(uuid7()) as uow:
        for table in LEDGER_TABLES:
            count = (await uow.session.execute(text(f"SELECT count(*) FROM {table}"))).scalar_one()
            assert count == 0, table


# --------------------------------------------------------------------------------------
# Composite FKs (R27): rows are inserted under tenant A, so only the FK can reject them.
# --------------------------------------------------------------------------------------

_FIELD_TO_GRAPH = {
    "item_id": "item",
    "uom_code": "uom",
    "reason_code": "reason",
    "location_from_id": "loc_a",
    "location_to_id": "loc_b",
    "location_id": "loc_a",
    "user_id": "user",
    "document_id": "document",
    "ref_document_id": "document",
    "reversed_by_document_id": "document",
    "line_id": "line",
    "reverses_move_id": "move",
}


async def _insert_referencing(
    uow: UnitOfWork, table: str, home: Graph, field: str, foreign: Any, *, line_no: int = 2
) -> None:
    if table == "document":
        await insert_document(uow, **{field: foreign})
    elif table == "document_line":
        line: dict[str, Any] = {
            "document_id": home.document,
            "item_id": home.item,
            "location_from_id": home.loc_a,
            "location_to_id": home.loc_b,
        }
        await insert_document_line(uow, line_no=line_no, **{**line, field: foreign})
    elif table == "stock_move":
        move: dict[str, Any] = {
            "item_id": home.item,
            "location_from_id": home.loc_a,
            "location_to_id": home.loc_b,
            "document_id": home.document,
            "line_id": home.line,
            "user_id": home.user,
        }
        await insert_stock_move(uow, **{**move, field: foreign})
    else:
        balance = {"item_id": home.item, "location_id": home.loc_a, field: foreign}
        await uow.session.execute(
            text(
                "INSERT INTO stock_balance (tenant_id, item_id, location_id, updated_at)"
                " VALUES (" + _T + ", :item_id, :location_id, now())"
            ),
            balance,
        )


_CROSS_TENANT_CASES = [
    ("document", "ref_document_id"),
    ("document", "reversed_by_document_id"),
    ("document", "reason_code"),
    ("document_line", "document_id"),
    ("document_line", "item_id"),
    ("document_line", "uom_code"),
    ("document_line", "location_from_id"),
    ("document_line", "location_to_id"),
    ("stock_move", "item_id"),
    ("stock_move", "uom_code"),
    ("stock_move", "location_from_id"),
    ("stock_move", "location_to_id"),
    ("stock_move", "reason_code"),
    ("stock_move", "document_id"),
    ("stock_move", "line_id"),
    ("stock_move", "user_id"),
    ("stock_move", "reverses_move_id"),
    ("stock_balance", "item_id"),
    ("stock_balance", "location_id"),
]


async def test_same_tenant_references_are_accepted(
    uow_factory: UowFactory, seeded_tenant: SeededTenant
) -> None:
    async with uow_factory(seeded_tenant.tenant_id) as uow:
        home = await _graph(uow, "home")
    async with uow_factory(seeded_tenant.tenant_id) as uow:
        for line_no, (table, field) in enumerate(_CROSS_TENANT_CASES, start=2):
            if field == "reverses_move_id":
                continue  # covered by the reversal uniqueness test
            if table == "stock_balance" and field == "location_id":
                continue  # same PK as the item_id case
            own = getattr(home, _FIELD_TO_GRAPH[field])
            await _insert_referencing(uow, table, home, field, own, line_no=line_no)


@pytest.mark.parametrize(("table", "field"), _CROSS_TENANT_CASES)
async def test_cannot_reference_other_tenants_row(
    uow_factory: UowFactory,
    seeded_tenant: SeededTenant,
    migrator_engine: AsyncEngine,
    table: str,
    field: str,
) -> None:
    other = await _second_tenant(migrator_engine)
    async with uow_factory(other) as uow:
        away = await _graph(uow, "away")
    async with uow_factory(seeded_tenant.tenant_id) as uow:
        home = await _graph(uow, "home")
    foreign = getattr(away, _FIELD_TO_GRAPH[field])
    with pytest.raises(IntegrityError) as excinfo:
        async with uow_factory(seeded_tenant.tenant_id) as uow:
            await _insert_referencing(uow, table, home, field, foreign)
    assert _sqlstate(excinfo.value) == "23503"


# --------------------------------------------------------------------------------------
# CHECKs and unique indexes
# --------------------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("kind", "partner_kind"),
    [
        ("receipt", "customer"),
        ("receipt", "none"),
        ("shipment", "supplier"),
        ("adjustment", "supplier"),
        ("purchase_order", "nobody"),
    ],
)
async def test_partner_kind_check(
    uow_factory: UowFactory, seeded_tenant: SeededTenant, kind: str, partner_kind: str
) -> None:
    with pytest.raises(IntegrityError) as excinfo:
        async with uow_factory(seeded_tenant.tenant_id) as uow:
            await insert_document(uow, kind=kind, partner_kind=partner_kind)
    assert _sqlstate(excinfo.value) == "23514"


async def test_partner_kind_valid_combinations(
    uow_factory: UowFactory, seeded_tenant: SeededTenant
) -> None:
    async with uow_factory(seeded_tenant.tenant_id) as uow:
        await insert_document(uow, kind="receipt", partner_kind="supplier")
        await insert_document(uow, kind="shipment", partner_kind="customer")
        await insert_document(uow, kind="adjustment", partner_kind="none")
        await insert_document(uow, kind="purchase_order", partner_kind="supplier")
        await insert_document(uow, kind="transfer", partner_kind="none")
        status, version, source = (
            await uow.session.execute(
                text("SELECT status::text, version, source FROM document LIMIT 1")
            )
        ).one()
    assert (status, version, source) == ("draft", 1, "manual")


async def test_document_source_check(uow_factory: UowFactory, seeded_tenant: SeededTenant) -> None:
    with pytest.raises(IntegrityError):
        async with uow_factory(seeded_tenant.tenant_id) as uow:
            await insert_document(uow, source="email")


async def test_document_number_unique_per_kind(
    uow_factory: UowFactory, seeded_tenant: SeededTenant
) -> None:
    async with uow_factory(seeded_tenant.tenant_id) as uow:
        await insert_document(uow, number=1)
        await insert_document(uow, number=None)
        await insert_document(uow, number=None)  # drafts have no number
        await insert_document(uow, kind="receipt", partner_kind="supplier", number=1)
    with pytest.raises(IntegrityError):
        async with uow_factory(seeded_tenant.tenant_id) as uow:
            await insert_document(uow, number=1)


async def test_receipt_external_ref_unique_case_insensitive(
    uow_factory: UowFactory, seeded_tenant: SeededTenant
) -> None:
    supplier = uuid7()
    receipt: dict[str, Any] = {
        "kind": "receipt",
        "partner_kind": "supplier",
        "partner_id": supplier,
    }
    async with uow_factory(seeded_tenant.tenant_id) as uow:
        await insert_document(uow, **receipt, external_ref="DN-1", status="cancelled")
        await insert_document(uow, **receipt, external_ref="DN-1")
        await insert_document(uow, **receipt, external_ref=None)
        await insert_document(uow, **receipt, external_ref=None)
        await insert_document(
            uow, kind="receipt", partner_kind="supplier", partner_id=uuid7(), external_ref="DN-1"
        )
    with pytest.raises(IntegrityError):
        async with uow_factory(seeded_tenant.tenant_id) as uow:
            await insert_document(uow, **receipt, external_ref="dn-1")


@pytest.mark.parametrize("qty", [Decimal(0)])
async def test_line_qty_nonzero_and_line_no_unique(
    uow_factory: UowFactory, seeded_tenant: SeededTenant, qty: Decimal
) -> None:
    async with uow_factory(seeded_tenant.tenant_id) as uow:
        home = await _graph(uow, "home")
        await insert_document_line(
            uow, document_id=home.document, item_id=home.item, line_no=2, qty=Decimal(-3)
        )
    with pytest.raises(IntegrityError):
        async with uow_factory(seeded_tenant.tenant_id) as uow:
            await insert_document_line(
                uow, document_id=home.document, item_id=home.item, line_no=3, qty=qty
            )
    with pytest.raises(IntegrityError):
        async with uow_factory(seeded_tenant.tenant_id) as uow:
            await insert_document_line(uow, document_id=home.document, item_id=home.item, line_no=2)


async def test_lines_cascade_with_draft_document(
    uow_factory: UowFactory, seeded_tenant: SeededTenant
) -> None:
    async with uow_factory(seeded_tenant.tenant_id) as uow:
        item = await insert_min_item(uow, sku="C-1")
        doc = await insert_document(uow)
        await insert_document_line(uow, document_id=doc, item_id=item)
        await uow.session.execute(text("DELETE FROM document WHERE id = :d"), {"d": doc})
        count = (await uow.session.execute(text("SELECT count(*) FROM document_line"))).scalar()
    assert count == 0


async def test_line_with_moves_cannot_be_deleted(
    uow_factory: UowFactory, seeded_tenant: SeededTenant
) -> None:
    async with uow_factory(seeded_tenant.tenant_id) as uow:
        home = await _graph(uow, "home")
    with pytest.raises(IntegrityError) as excinfo:
        async with uow_factory(seeded_tenant.tenant_id) as uow:
            await uow.session.execute(
                text("DELETE FROM document WHERE id = :d"), {"d": home.document}
            )
    assert _sqlstate(excinfo.value) == "23503"


@pytest.mark.parametrize(
    "override",
    [
        {"qty_base": Decimal(0)},
        {"qty_base": Decimal(-1)},
        {"location_to_id": "loc_a"},
    ],
)
async def test_stock_move_checks(
    uow_factory: UowFactory, seeded_tenant: SeededTenant, override: dict[str, Any]
) -> None:
    async with uow_factory(seeded_tenant.tenant_id) as uow:
        home = await _graph(uow, "home")
    values: dict[str, Any] = {
        "item_id": home.item,
        "location_from_id": home.loc_a,
        "location_to_id": home.loc_b,
        "document_id": home.document,
        "line_id": home.line,
        "user_id": home.user,
    }
    values.update({k: getattr(home, v) if v == "loc_a" else v for k, v in override.items()})
    with pytest.raises(IntegrityError) as excinfo:
        async with uow_factory(seeded_tenant.tenant_id) as uow:
            await insert_stock_move(uow, **values)
    assert _sqlstate(excinfo.value) == "23514"


async def test_stock_move_reversed_once_and_idempotency_key_unique(
    uow_factory: UowFactory, seeded_tenant: SeededTenant
) -> None:
    async with uow_factory(seeded_tenant.tenant_id) as uow:
        home = await _graph(uow, "home")
    mirror: dict[str, Any] = {
        "item_id": home.item,
        "location_from_id": home.loc_b,
        "location_to_id": home.loc_a,
        "document_id": home.document,
        "line_id": home.line,
        "user_id": home.user,
    }
    async with uow_factory(seeded_tenant.tenant_id) as uow:
        await insert_stock_move(uow, **mirror, reverses_move_id=home.move, idempotency_key="k1")
    with pytest.raises(IntegrityError):
        async with uow_factory(seeded_tenant.tenant_id) as uow:
            await insert_stock_move(uow, **mirror, reverses_move_id=home.move)
    with pytest.raises(IntegrityError):
        async with uow_factory(seeded_tenant.tenant_id) as uow:
            await insert_stock_move(uow, **mirror, idempotency_key="k1")


async def test_adjustment_reason_code_check_and_defaults(
    uow_factory: UowFactory, seeded_tenant: SeededTenant
) -> None:
    async with uow_factory(seeded_tenant.tenant_id) as uow:
        await ensure_reason(uow, "count_error")
        row = (
            await uow.session.execute(
                text("SELECT requires_note, is_active FROM adjustment_reason")
            )
        ).one()
    assert (row.requires_note, row.is_active) == (False, True)
    for bad in ("Damage", "a" * 33, "with-dash"):
        with pytest.raises(IntegrityError):
            async with uow_factory(seeded_tenant.tenant_id) as uow:
                await ensure_reason(uow, bad)


async def test_referenced_reason_cannot_be_deleted(
    uow_factory: UowFactory, seeded_tenant: SeededTenant
) -> None:
    async with uow_factory(seeded_tenant.tenant_id) as uow:
        home = await _graph(uow, "home")
    with pytest.raises(IntegrityError) as excinfo:
        async with uow_factory(seeded_tenant.tenant_id) as uow:
            await uow.session.execute(
                text("DELETE FROM adjustment_reason WHERE code = :c"), {"c": home.reason}
            )
    assert _sqlstate(excinfo.value) == "23503"


async def test_stock_balance_defaults_and_counter_default(
    uow_factory: UowFactory, seeded_tenant: SeededTenant
) -> None:
    async with uow_factory(seeded_tenant.tenant_id) as uow:
        home = await _graph(uow, "home")
        await uow.session.execute(
            text(
                "INSERT INTO stock_balance (tenant_id, item_id, location_id, updated_at)"
                " VALUES (" + _T + ", :i, :l, now())"
            ),
            {"i": home.item, "l": home.loc_a},
        )
        balance = (
            await uow.session.execute(text("SELECT lot_id, on_hand, version FROM stock_balance"))
        ).one()
        await uow.session.execute(
            text("INSERT INTO document_counter (tenant_id, kind) VALUES (" + _T + ", 'receipt')")
        )
        next_number = (
            await uow.session.execute(text("SELECT next_number FROM document_counter"))
        ).scalar_one()
    assert balance.lot_id == UUID(int=0)
    assert (balance.on_hand, balance.version, next_number) == (Decimal(0), 0, 1)
    with pytest.raises(IntegrityError):  # PK (tenant_id, item_id, location_id, lot_id)
        async with uow_factory(seeded_tenant.tenant_id) as uow:
            await uow.session.execute(
                text(
                    "INSERT INTO stock_balance (tenant_id, item_id, location_id, updated_at)"
                    " VALUES (" + _T + ", :i, :l, now())"
                ),
                {"i": home.item, "l": home.loc_a},
            )


async def test_balance_check_triggered_by_check(
    uow_factory: UowFactory, seeded_tenant: SeededTenant
) -> None:
    sql = (
        "INSERT INTO balance_check (id, tenant_id, run_at, drift, drift_count, triggered_by)"
        " VALUES (:id, " + _T + ", now(), '[]'::jsonb, 0, :by)"
    )
    async with uow_factory(seeded_tenant.tenant_id) as uow:
        await uow.session.execute(text(sql), {"id": uuid7(), "by": "scheduled"})
    with pytest.raises(IntegrityError):
        async with uow_factory(seeded_tenant.tenant_id) as uow:
            await uow.session.execute(text(sql), {"id": uuid7(), "by": "cron"})


async def test_updated_at_trigger_on_document(
    uow_factory: UowFactory, seeded_tenant: SeededTenant
) -> None:
    async with uow_factory(seeded_tenant.tenant_id) as uow:
        doc = await insert_document(uow)
        await uow.session.execute(
            text("UPDATE document SET updated_at = '2000-01-01' WHERE id = :d"), {"d": doc}
        )
        year = (
            await uow.session.execute(
                text("SELECT extract(year FROM updated_at) FROM document WHERE id = :d"),
                {"d": doc},
            )
        ).scalar_one()
    assert year > 2000


# --------------------------------------------------------------------------------------
# Default adjustment reasons backfill (D22); downgrade
# --------------------------------------------------------------------------------------


async def test_0006_backfills_six_reasons(fresh_db_url: PgUrls) -> None:
    urls = fresh_db_url
    run_alembic(urls.migrator_url, urls.app_url, "upgrade", "0005")
    tid = uuid7()
    engine = create_async_engine(urls.migrator_url)
    try:
        async with engine.begin() as conn:
            await conn.execute(
                text("SELECT set_config('app.tenant_id', :t, true)"), {"t": str(tid)}
            )
            await conn.execute(
                text(
                    "INSERT INTO tenant (id, slug, name_he, profile, rules, business_hours,"
                    " terminology, created_at, updated_at) VALUES (:id, 'old', 'x', 'basic',"
                    " '{}', '{}', '{}', now(), now())"
                ),
                {"id": tid},
            )
        run_alembic(urls.migrator_url, urls.app_url, "upgrade", "head")
        async with engine.begin() as conn:
            await conn.execute(
                text("SELECT set_config('app.tenant_id', :t, true)"), {"t": str(tid)}
            )
            rows = (
                await conn.execute(
                    text(
                        "SELECT code, name_he, requires_note, sort, is_active"
                        " FROM adjustment_reason WHERE tenant_id = :t ORDER BY sort"
                    ),
                    {"t": tid},
                )
            ).all()
            forced = (
                await conn.execute(
                    text(
                        "SELECT bool_and(relforcerowsecurity) FROM pg_class"
                        " WHERE relname IN ('tenant', 'adjustment_reason')"
                    )
                )
            ).scalar_one()
    finally:
        await engine.dispose()
    assert [(r.code, r.requires_note) for r in rows] == [
        ("shrinkage", False),
        ("damage", False),
        ("count_error", False),
        ("typing_error", False),
        ("samples", False),
        ("other", True),
    ]
    assert [(r.code, r.name_he, r.requires_note, r.sort) for r in rows] == list(
        DEFAULT_ADJUSTMENT_REASONS
    )
    assert all(r.is_active for r in rows)
    assert forced is True  # FORCE restored after the backfill


async def test_0006_downgrade_removes_types_and_function(fresh_db_url: PgUrls) -> None:
    urls = fresh_db_url
    run_alembic(urls.migrator_url, urls.app_url, "upgrade", "head")
    run_alembic(urls.migrator_url, urls.app_url, "downgrade", "0005")
    engine = create_async_engine(urls.migrator_url)
    try:
        async with engine.connect() as conn:
            leftovers = (
                await conn.execute(
                    text(
                        "SELECT (SELECT count(*) FROM pg_type WHERE typname IN"
                        " ('document_kind', 'document_status'))"
                        " + (SELECT count(*) FROM pg_proc WHERE proname = 'stock_move_immutable')"
                        " + (SELECT count(*) FROM pg_tables WHERE tablename = ANY(:t))"
                    ),
                    {"t": list(LEDGER_TABLES)},
                )
            ).scalar_one()
            item_stat = (
                await conn.execute(text("SELECT to_regclass('public.item_stat') IS NOT NULL"))
            ).scalar_one()
    finally:
        await engine.dispose()
    assert leftovers == 0
    assert item_stat is True  # owned by 0004 (D9), untouched
    run_alembic(urls.migrator_url, urls.app_url, "upgrade", "head")
