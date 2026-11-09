from __future__ import annotations

from typing import Any
from unittest.mock import AsyncMock, MagicMock

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from app.platform.db import UnitOfWork, make_engine
from app.platform.ids import uuid7


def _factory() -> tuple[Any, MagicMock]:
    session = MagicMock(spec=AsyncSession)
    session.commit = AsyncMock()
    session.rollback = AsyncMock()
    session.close = AsyncMock()
    session.execute = AsyncMock()
    factory = MagicMock(return_value=session)
    return factory, session


async def test_commit_on_success_and_after_commit_callbacks() -> None:
    factory, session = _factory()
    called: list[int] = []

    async def cb() -> None:
        called.append(1)

    async with UnitOfWork(factory, None) as uow:
        uow.after_commit(cb)
        assert called == []
    session.commit.assert_awaited_once()
    session.close.assert_awaited_once()
    session.execute.assert_not_awaited()
    assert called == [1]


async def test_rollback_on_exception_skips_callbacks() -> None:
    factory, session = _factory()
    called: list[int] = []

    async def cb() -> None:
        called.append(1)

    with pytest.raises(RuntimeError):
        async with UnitOfWork(factory, None) as uow:
            uow.after_commit(cb)
            raise RuntimeError("boom")
    session.rollback.assert_awaited_once()
    session.commit.assert_not_awaited()
    assert called == []


async def test_tenant_sets_config_first() -> None:
    factory, session = _factory()
    tid = uuid7()
    async with UnitOfWork(factory, tid):
        pass
    stmt, params = session.execute.await_args.args
    assert "set_config('app.tenant_id'" in str(stmt)
    assert params == {"tid": str(tid)}


def test_make_engine_is_lazy() -> None:
    engine = make_engine("postgresql+asyncpg://u:p@localhost/db", 3)
    assert engine.pool.size() == 3  # type: ignore[attr-defined]


def _sql(call: Any) -> str:
    return str(call.args[0])


async def test_set_config_first_and_transaction_local() -> None:
    factory, session = _factory()
    async with UnitOfWork(factory, uuid7()):
        pass
    assert "set_config" in _sql(session.execute.await_args_list[0])
    assert ", true)" in _sql(session.execute.await_args_list[0])


async def test_set_config_reapplied_after_mid_body_commit() -> None:
    factory, session = _factory()
    tid = uuid7()
    async with UnitOfWork(factory, tid) as uow:
        await uow.commit()
        assert session.execute.await_count == 2
        # the new transaction is tenant-scoped before any other statement
        assert session.execute.await_args_list[1].args[1] == {"tid": str(tid)}
    assert session.commit.await_count == 2


async def test_no_tenant_no_set_config_after_commit() -> None:
    factory, session = _factory()
    async with UnitOfWork(factory, None) as uow:
        await uow.commit()
    session.execute.assert_not_awaited()


async def test_failing_exit_commit_closes_session_and_skips_callbacks() -> None:
    factory, session = _factory()
    session.commit.side_effect = RuntimeError("commit failed")
    called: list[int] = []

    async def cb() -> None:
        called.append(1)

    with pytest.raises(RuntimeError, match="commit failed"):
        async with UnitOfWork(factory, None) as uow:
            uow.after_commit(cb)
    session.close.assert_awaited_once()
    assert called == []


async def test_failing_explicit_commit_rolls_back_closes_and_skips_callbacks() -> None:
    factory, session = _factory()
    session.commit.side_effect = RuntimeError("commit failed")
    called: list[int] = []

    async def cb() -> None:
        called.append(1)

    with pytest.raises(RuntimeError, match="commit failed"):
        async with UnitOfWork(factory, None) as uow:
            uow.after_commit(cb)
            await uow.commit()
    session.rollback.assert_awaited_once()
    session.close.assert_awaited_once()
    assert called == []
