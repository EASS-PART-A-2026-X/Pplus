from __future__ import annotations

from collections.abc import Awaitable, Callable
from types import TracebackType
from typing import Self
from uuid import UUID

from sqlalchemy import text
from sqlalchemy.ext.asyncio import (
    AsyncEngine,
    AsyncSession,
    async_sessionmaker,
    create_async_engine,
)


def make_engine(
    url: str, pool_size: int, max_overflow: int = 10, pool_recycle: int = 1800
) -> AsyncEngine:
    """Lazy engine. `max_overflow` absorbs bursts (a request may hold a claim and a unit-of-work
    connection at once); `pool_recycle` retires connections before a proxy drops them."""
    return create_async_engine(
        url,
        pool_size=pool_size,
        max_overflow=max_overflow,
        pool_recycle=pool_recycle,
        pool_pre_ping=True,
        hide_parameters=True,
    )


class UnitOfWork:
    """One transaction per request; commits on success, rolls back on error.

    When ``tenant_id`` is set, the transaction-local ``app.tenant_id`` setting is
    applied first so row-level security sees the tenant.
    """

    def __init__(
        self,
        session_factory: async_sessionmaker[AsyncSession],
        tenant_id: UUID | None,
    ) -> None:
        self._session_factory = session_factory
        self._tenant_id = tenant_id
        self._session: AsyncSession | None = None
        self._after_commit: list[Callable[[], Awaitable[None]]] = []

    @property
    def tenant_id(self) -> UUID | None:
        """The tenant this unit of work is bound to (None: no tenant, RLS shows nothing)."""
        return self._tenant_id

    @property
    def session(self) -> AsyncSession:
        if self._session is None:
            raise RuntimeError("UnitOfWork is not entered")
        return self._session

    def after_commit(self, cb: Callable[[], Awaitable[None]]) -> None:
        """Register a callback run after a successful commit only."""
        self._after_commit.append(cb)

    async def __aenter__(self) -> Self:
        self._session = self._session_factory()
        try:
            await self._begin()
        except BaseException:
            await self._session.close()
            self._session = None
            raise
        return self

    async def _begin(self) -> None:
        """Start a transaction carrying the transaction-local tenant setting."""
        if self._tenant_id is not None:
            await self.session.execute(
                text("SELECT set_config('app.tenant_id', :tid, true)"),
                {"tid": str(self._tenant_id)},
            )

    async def commit(self) -> None:
        """Commit and immediately begin a new tenant-scoped transaction."""
        await self.session.commit()
        await self._begin()

    async def __aexit__(
        self,
        exc_type: type[BaseException] | None,
        exc: BaseException | None,
        tb: TracebackType | None,
    ) -> None:
        session = self.session
        try:
            if exc_type is None:
                await session.commit()
            else:
                await session.rollback()
        finally:
            await session.close()
            self._session = None
        if exc_type is None:
            callbacks, self._after_commit = self._after_commit, []
            for cb in callbacks:
                await cb()
