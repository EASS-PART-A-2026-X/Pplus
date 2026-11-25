"""Defensive branches of the services and repos, driven through mocked sessions.

Covers the paths that a real request cannot reach: a unit of work without a tenant, empty
inputs, and database errors that the mapping layer must pass through unchanged. The behaviour
these guard is proven against real Postgres in the integration suite.
"""

from __future__ import annotations

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from datetime import UTC, datetime
from typing import Any, cast
from unittest.mock import AsyncMock, MagicMock

import pytest
import structlog
from alembic.script import ScriptDirectory
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.modules.documents import service as documents_service
from app.modules.documents.repo import DocumentRepo
from app.modules.fleet import service as fleet_service
from app.modules.idempotency.repo import IdempotencyRepo
from app.modules.idempotency.service import IdempotencyService
from app.modules.ledger import service as ledger_service
from app.modules.ledger.balances import ensure_rows
from app.modules.ledger.repo import LedgerRepo, LocationQueries, LocationRepo
from app.modules.ledger.service import LedgerService, LocationService
from app.modules.outbox.service import OutboxService
from app.modules.partners import service as partners_service
from app.modules.partners.service import CustomerService, SupplierService
from app.modules.tenant import service as tenant_service
from app.modules.tenant.repo import TenantRepo
from app.modules.warehouse import service as warehouse_service
from app.modules.warehouse.repo import LayoutRepo
from app.platform import readiness
from app.platform.db import UnitOfWork
from app.platform.db_errors import unique_violation
from app.platform.errors import Conflict, NotFound
from app.platform.ids import uuid7
from app.platform.logging import configure_logging
from app.platform.settings import Settings

NOW = datetime(2026, 1, 1, tzinfo=UTC)


class _DriverError(Exception):
    """A DB-API error carrying a SQLSTATE and optional constraint name, as asyncpg does."""

    def __init__(self, sqlstate: str | None, constraint: str | None = None) -> None:
        super().__init__(sqlstate or "driver error")
        self.sqlstate = sqlstate
        if constraint is not None:
            self.constraint_name = constraint


class _WrappedError(Exception):
    """SQLAlchemy-style wrapper: the driver error sits on `.orig`."""

    def __init__(self, orig: BaseException) -> None:
        super().__init__("wrapped")
        self.orig = orig


def _integrity(sqlstate: str | None, constraint: str | None = None) -> IntegrityError:
    return IntegrityError("INSERT ...", {}, _DriverError(sqlstate, constraint))


def _session() -> MagicMock:
    session = MagicMock(spec=AsyncSession)
    for name in ("execute", "flush", "commit", "rollback", "close", "delete", "refresh"):
        setattr(session, name, AsyncMock())
    session.scalar = AsyncMock()
    session.add = MagicMock()
    session.begin_nested = MagicMock(side_effect=_nested)
    return session


def _factory(session: MagicMock | None = None) -> Any:
    """A session factory for `UnitOfWork`, typed Any because the sessionmaker is stubbed."""
    return MagicMock(return_value=session if session is not None else _session())


@asynccontextmanager
async def _nested() -> AsyncIterator[None]:
    yield


def _loc(kind: str, *, default: bool = False, system: bool = True) -> Any:
    return type(
        "Loc", (), {"id": uuid7(), "kind": kind, "is_default": default, "is_system": system}
    )


@pytest.fixture
async def unbound() -> AsyncIterator[UnitOfWork]:
    async with UnitOfWork(_factory(), None) as uow:
        yield uow


# --- tenant-unbound guards -------------------------------------------------------------------


def test_tenant_helpers_refuse_an_unbound_unit(unbound: UnitOfWork) -> None:
    helpers = (
        ledger_service._tenant,
        partners_service._tenant,
        warehouse_service._tenant,
        documents_service._tenant,
        fleet_service._tenant,
    )
    for helper in helpers:
        with pytest.raises(RuntimeError, match="bound to a tenant"):
            helper(unbound)


async def test_ledger_entry_points_refuse_an_unbound_unit(unbound: UnitOfWork) -> None:
    with pytest.raises(RuntimeError, match="tenant-bound"):
        await LedgerService.refresh_stats(unbound, [], {}, NOW)
    with pytest.raises(RuntimeError, match="tenant-bound"):
        await LedgerService.rebuild(unbound, MagicMock())


async def test_outbox_emit_refuses_an_unbound_unit(unbound: UnitOfWork) -> None:
    with pytest.raises(RuntimeError, match="tenant-bound"):
        await OutboxService.emit(unbound, MagicMock())


async def test_idempotency_claim_refuses_an_unbound_unit(unbound: UnitOfWork) -> None:
    with pytest.raises(RuntimeError, match="tenant-bound"):
        await IdempotencyService.claim(
            unbound, user_id=uuid7(), key=uuid7(), request_hash=b"h", ttl_hours=48
        )


# --- empty inputs never reach the database ---------------------------------------------------


async def test_empty_inputs_skip_the_database() -> None:
    session = _session()
    assert await LocationQueries.lock_many(session, []) == []
    assert await LocationQueries.balances(session, [], None) == []
    assert await LedgerRepo.refresh_stats(session, [], NOW) == []
    await ensure_rows(session, [], NOW)
    await DocumentRepo.stamp_lines(session, [])
    assert await LayoutRepo.versions(session, []) == {}
    assert await LayoutRepo.assignments(session, []) == []
    session.execute.assert_not_awaited()


# --- the tenant / unit-of-work plumbing ------------------------------------------------------


async def test_session_is_unavailable_before_the_unit_is_entered() -> None:
    uow = UnitOfWork(_factory(), None)
    with pytest.raises(RuntimeError, match="not entered"):
        _ = uow.session


async def test_a_failed_begin_closes_the_session_and_reraises() -> None:
    session = _session()
    session.execute.side_effect = OSError("db down")
    uow = UnitOfWork(_factory(session), uuid7())
    with pytest.raises(OSError, match="db down"):
        async with uow:
            pass
    session.close.assert_awaited_once()


async def test_tenant_load_reports_a_missing_tenant(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(TenantRepo, "get", AsyncMock(return_value=None))
    async with UnitOfWork(_factory(), uuid7()) as uow:
        with pytest.raises(NotFound) as info:
            await tenant_service._load(uow)
    assert info.value.code == "not_found"


def test_unique_violation_without_a_constraint_name_is_empty() -> None:
    assert unique_violation(_integrity("23505")) == ""


# --- ledger locations ------------------------------------------------------------------------


async def test_location_index_names_a_missing_system_location(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    rows = [_loc("internal", default=True, system=False), _loc("customer"), _loc("adjustment")]
    monkeypatch.setattr(LocationRepo, "kinds", AsyncMock(return_value=rows))
    async with UnitOfWork(_factory(), uuid7()) as uow:
        with pytest.raises(RuntimeError, match="system location of kind 'supplier'"):
            await LocationService.index(uow)


async def test_location_index_names_a_tenant_without_a_default(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    rows = [_loc("supplier"), _loc("customer"), _loc("adjustment")]
    monkeypatch.setattr(LocationRepo, "kinds", AsyncMock(return_value=rows))
    async with UnitOfWork(_factory(), uuid7()) as uow:
        with pytest.raises(RuntimeError, match="no default internal location"):
            await LocationService.index(uow)


# --- partner deletes: unmapped errors pass through, FK races become 409 ----------------------


async def test_customer_delete_reraises_an_unmapped_error(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(partners_service, "partner_in_use", AsyncMock(return_value=False))
    monkeypatch.setattr(CustomerService, "_require", AsyncMock(return_value=MagicMock()))
    session = _session()
    session.delete.side_effect = _integrity("23514")
    async with UnitOfWork(_factory(session), uuid7()) as uow:
        with pytest.raises(IntegrityError):
            await CustomerService.delete(uow, MagicMock(), uuid7())


async def test_customer_delete_maps_a_racing_foreign_key_to_in_use(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(partners_service, "partner_in_use", AsyncMock(return_value=False))
    monkeypatch.setattr(CustomerService, "_require", AsyncMock(return_value=MagicMock()))
    session = _session()
    session.delete.side_effect = _integrity("23503")
    async with UnitOfWork(_factory(session), uuid7()) as uow:
        with pytest.raises(Conflict) as info:
            await CustomerService.delete(uow, MagicMock(), uuid7())
    assert info.value.code == "customer.in_use"


async def test_supplier_delete_reraises_an_unmapped_error(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(partners_service, "partner_in_use", AsyncMock(return_value=False))
    monkeypatch.setattr(SupplierService, "_require", AsyncMock(return_value=MagicMock()))
    session = _session()
    session.delete.side_effect = _integrity("23514")
    async with UnitOfWork(_factory(session), uuid7()) as uow:
        with pytest.raises(IntegrityError):
            await SupplierService.delete(uow, MagicMock(), uuid7())


async def test_supplier_delete_maps_a_racing_foreign_key_to_in_use(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(partners_service, "partner_in_use", AsyncMock(return_value=False))
    monkeypatch.setattr(SupplierService, "_require", AsyncMock(return_value=MagicMock()))
    session = _session()
    session.delete.side_effect = _integrity("23503")
    async with UnitOfWork(_factory(session), uuid7()) as uow:
        with pytest.raises(Conflict) as info:
            await SupplierService.delete(uow, MagicMock(), uuid7())
    assert info.value.code == "supplier.in_use"


# --- document error mapping ------------------------------------------------------------------


def test_map_errors_reraises_an_unmapped_integrity_error() -> None:
    with pytest.raises(IntegrityError), documents_service._map_errors():
        raise _integrity("23514")


def test_fk_problem_ignores_other_errors_and_unknown_constraints() -> None:
    assert documents_service._fk_problem(_integrity("23514")) is None
    assert documents_service._fk_problem(_integrity("23503", "no_such_constraint")) is None


def test_fk_problem_maps_a_known_foreign_key_violation() -> None:
    known = next(iter(documents_service._FK_PROBLEMS))
    problem = documents_service._fk_problem(_integrity("23503", known))
    assert problem is not None


async def test_write_reraises_an_unrelated_integrity_error() -> None:
    async def apply() -> None:
        raise _integrity("23514")

    async with UnitOfWork(_factory(), uuid7()) as uow:
        with pytest.raises(IntegrityError):
            await documents_service.DocumentService._write(
                uow, apply, document_id=uuid7(), partner_id=None, external_ref=None
            )


# --- idempotency -----------------------------------------------------------------------------


async def test_claim_gives_up_when_the_row_keeps_vanishing(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(IdempotencyRepo, "claim", AsyncMock(return_value=False))
    monkeypatch.setattr(IdempotencyRepo, "get", AsyncMock(return_value=None))
    async with UnitOfWork(_factory(), uuid7()) as uow:
        with pytest.raises(Conflict) as info:
            await IdempotencyService.claim(
                uow, user_id=uuid7(), key=uuid7(), request_hash=b"h", ttl_hours=48
            )
    assert info.value.code == "idempotency.in_progress"


# --- warehouse -------------------------------------------------------------------------------


def test_slot_out_is_none_without_a_rack_address() -> None:
    loc = cast(
        Any,
        type("Loc", (), {"id": uuid7(), "rack_id": None, "level": None, "bay": None}),
    )
    assert warehouse_service._slot_out(loc) is None


# --- readiness -------------------------------------------------------------------------------


class _Conn:
    def __init__(self, failure: BaseException | None, head: str) -> None:
        self._failure = failure
        self._head = head
        self._calls = 0

    async def execute(self, _stmt: Any) -> Any:
        self._calls += 1
        if self._calls == 2 and self._failure is not None:
            raise self._failure
        result = MagicMock()
        result.scalar_one_or_none.return_value = self._head
        return result


class _ConnContext:
    def __init__(self, conn: _Conn) -> None:
        self._conn = conn

    async def __aenter__(self) -> _Conn:
        return self._conn

    async def __aexit__(self, *_exc: object) -> None:
        return None


class _Engine:
    def __init__(self, conn: _Conn) -> None:
        self._conn = conn

    def connect(self) -> _ConnContext:
        return _ConnContext(self._conn)


async def test_readiness_passes_at_the_expected_head() -> None:
    engine = cast(Any, _Engine(_Conn(None, "0007")))
    assert await readiness.check_ready(engine, "0007") == []


async def test_readiness_names_migrations_when_the_version_is_unreadable() -> None:
    privilege = _WrappedError(_DriverError("42501"))
    engine = cast(Any, _Engine(_Conn(privilege, "0007")))
    assert await readiness.check_ready(engine, "0007") == ["migrations"]


async def test_readiness_names_migrations_on_any_other_failure() -> None:
    engine = cast(Any, _Engine(_Conn(RuntimeError("boom"), "0007")))
    assert await readiness.check_ready(engine, "0007") == ["migrations"]


async def test_readiness_reports_a_behind_schema() -> None:
    engine = cast(Any, _Engine(_Conn(None, "0003")))
    assert await readiness.check_ready(engine, "0007") == ["migrations"]


def test_expected_head_fails_when_the_scripts_have_no_head(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    class _Script:
        def get_current_head(self) -> None:
            return None

    readiness.expected_head.cache_clear()
    monkeypatch.setattr(ScriptDirectory, "from_config", lambda _cfg: _Script())
    try:
        with pytest.raises(RuntimeError, match="no Alembic head"):
            readiness.expected_head()
    finally:
        monkeypatch.undo()
        readiness.expected_head.cache_clear()


def test_expected_head_reads_the_bundled_head() -> None:
    readiness.expected_head.cache_clear()
    assert readiness.expected_head()
    readiness.expected_head.cache_clear()


# --- logging ---------------------------------------------------------------------------------


def test_json_logging_selects_the_json_renderer(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("DATABASE_URL", "postgresql+asyncpg://u:p@localhost:5432/d")
    monkeypatch.setenv("MIGRATION_DATABASE_URL", "postgresql+asyncpg://m:p@localhost:5432/d")
    monkeypatch.setenv("LOG_FORMAT", "json")
    configure_logging(Settings())
    processors = structlog.get_config()["processors"]
    assert any(isinstance(p, structlog.processors.JSONRenderer) for p in processors)
    monkeypatch.setenv("LOG_FORMAT", "console")
    configure_logging(Settings())


async def test_vehicle_flush_reraises_an_unmapped_error() -> None:
    session = _session()
    session.flush.side_effect = _integrity("23514", "ck_vehicle_payload")
    async with UnitOfWork(_factory(session), uuid7()) as uow:
        with pytest.raises(IntegrityError):
            await fleet_service._flush(uow)
