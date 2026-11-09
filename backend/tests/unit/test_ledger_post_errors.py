"""`LedgerService.post_document` maps lock collisions (SQLSTATE 55P03) to 409 `stock.busy`."""

from __future__ import annotations

from decimal import Decimal
from types import SimpleNamespace
from typing import Any, cast
from uuid import UUID

import pytest
from sqlalchemy.exc import DBAPIError, OperationalError
from sqlalchemy.ext.asyncio import AsyncSession

from app.modules.documents.repo import DocumentRepo
from app.modules.identity.schemas import Actor, Principal
from app.modules.ledger.ports import PostingPort
from app.modules.ledger.service import LedgerService
from app.modules.ledger.types import MovePlan
from app.platform.db import UnitOfWork
from app.platform.db_errors import lock_not_available
from app.platform.errors import Conflict

TENANT = UUID(int=1)
ACTOR = Actor(
    principal=Principal(user_id=UUID(int=2), tenant_id=TENANT, role="owner"), request_id=None
)


class _DriverError(Exception):
    def __init__(self, sqlstate: str | None) -> None:
        super().__init__("driver error")
        self.sqlstate = sqlstate


def _adapted(sqlstate: str) -> Exception:
    """SQLAlchemy's asyncpg adapter: a dbapi error raised `from` the asyncpg exception."""
    outer = _DriverError(None)
    outer.__cause__ = _DriverError(sqlstate)
    return outer


@pytest.mark.parametrize(
    ("exc", "expected"),
    [
        (DBAPIError("SELECT", None, _DriverError("55P03")), True),
        (OperationalError("SELECT", None, _DriverError("55P03")), True),
        (DBAPIError("SELECT", None, _adapted("55P03")), True),
        (DBAPIError("SELECT", None, _DriverError("40P01")), False),
        (DBAPIError("SELECT", None, _DriverError(None)), False),
    ],
)
def test_lock_not_available(exc: DBAPIError, expected: bool) -> None:
    assert lock_not_available(exc) is expected


class _Ctx:
    tenant_id = TENANT


class _FailingPort:
    def __init__(self, exc: BaseException) -> None:
        self.exc = exc

    async def lock(self, uow: UnitOfWork, doc_id: UUID) -> object:
        raise self.exc


async def _post(exc: BaseException) -> None:
    port = cast("PostingPort[Any, Any, Any]", _FailingPort(exc))
    uow = cast("UnitOfWork", SimpleNamespace(session=None, tenant_id=TENANT))
    await LedgerService.post_document(uow, _Ctx(), ACTOR, UUID(int=3), version=1, port=port)


@pytest.mark.parametrize(
    "exc",
    [
        OperationalError("SELECT ... NOWAIT", None, _DriverError("55P03")),
        DBAPIError("SELECT ... NOWAIT", None, _adapted("55P03")),
    ],
)
async def test_lock_collision_is_409_stock_busy(exc: DBAPIError) -> None:
    with pytest.raises(Conflict) as caught:
        await _post(exc)
    assert (caught.value.code, caught.value.status) == ("stock.busy", 409)
    assert caught.value.__cause__ is exc


async def test_other_database_errors_propagate() -> None:
    exc = DBAPIError("SELECT", None, _DriverError("40P01"))
    with pytest.raises(DBAPIError) as caught:
        await _post(exc)
    assert caught.value is exc


async def test_stamp_lines_refuses_two_moves_for_one_line() -> None:
    """One move per line: a repeated line_id would silently overwrite the first stamp."""
    m = MovePlan(
        line_id=UUID(int=4),
        item_id=UUID(int=5),
        qty_base=Decimal(1),
        qty_display=Decimal(1),
        uom_code="unit",
        uom_factor_snapshot=Decimal(1),
        location_from_id=UUID(int=6),
        location_to_id=UUID(int=7),
        reason_code=None,
    )
    session = cast("AsyncSession", object())
    with pytest.raises(ValueError, match="one move per line"):
        await DocumentRepo.stamp_lines(session, [m, m])
