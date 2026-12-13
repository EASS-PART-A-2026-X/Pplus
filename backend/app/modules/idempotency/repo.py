from __future__ import annotations

from datetime import datetime
from typing import Any
from uuid import UUID

from sqlalchemy import delete, select, text, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.modules.idempotency.models import Idempotency
from app.platform.clock import utcnow


class IdempotencyRepo:
    """Data access for `idempotency`; RLS limits every statement to the bound tenant."""

    @staticmethod
    async def try_lock(session: AsyncSession, tenant_id: UUID, user_id: UUID, key: UUID) -> bool:
        """Take the transaction-scoped advisory lock of this key; False when another holds it.

        The holder is a request that has claimed the key in its still-open transaction. A
        duplicate must not wait on that transaction's uncommitted unique-index entry (it would
        hold a pool connection while waiting); it is told "in progress" at once.
        """
        got = await session.scalar(
            text("SELECT pg_try_advisory_xact_lock(hashtextextended(:k, 0))"),
            {"k": f"idempotency:{tenant_id}:{user_id}:{key}"},
        )
        return bool(got)

    @staticmethod
    async def claim(
        session: AsyncSession, tenant_id: UUID, user_id: UUID, key: UUID, request_hash: bytes
    ) -> bool:
        """Insert an in-flight row; False when `(tenant_id, user_id, key)` already exists."""
        stmt = (
            insert(Idempotency)
            .values(
                tenant_id=tenant_id,
                user_id=user_id,
                key=key,
                request_hash=request_hash,
                created_at=utcnow(),
            )
            .on_conflict_do_nothing(index_elements=["tenant_id", "user_id", "key"])
            .returning(Idempotency.key)
        )
        return (await session.execute(stmt)).scalar_one_or_none() is not None

    @staticmethod
    async def get(session: AsyncSession, user_id: UUID, key: UUID) -> Idempotency | None:
        return await session.scalar(
            select(Idempotency).where(Idempotency.user_id == user_id, Idempotency.key == key)
        )

    @staticmethod
    async def complete(
        session: AsyncSession, user_id: UUID, key: UUID, status: int, body: Any
    ) -> int:
        """Store the response on the in-flight claim; returns the number of rows updated."""
        result = await session.execute(
            update(Idempotency)
            .where(
                Idempotency.user_id == user_id,
                Idempotency.key == key,
                Idempotency.completed_at.is_(None),
            )
            .values(response_status=status, response_body=body, completed_at=utcnow())
            .returning(Idempotency.key)
        )
        return len(result.all())

    @staticmethod
    async def release(session: AsyncSession, user_id: UUID, key: UUID) -> None:
        """Delete the in-flight claim (never a completed row)."""
        await session.execute(
            delete(Idempotency).where(
                Idempotency.user_id == user_id,
                Idempotency.key == key,
                Idempotency.completed_at.is_(None),
            )
        )

    @staticmethod
    async def delete_expired(
        session: AsyncSession, user_id: UUID, key: UUID, created_at: datetime
    ) -> None:
        """Delete one expired row, only if it is still the row that was read."""
        await session.execute(
            delete(Idempotency).where(
                Idempotency.user_id == user_id,
                Idempotency.key == key,
                Idempotency.created_at == created_at,
            )
        )

    @staticmethod
    async def purge(session: AsyncSession, cutoff: datetime) -> int:
        """Delete every row created before `cutoff` (in the bound tenant); returns the count."""
        result = await session.execute(
            delete(Idempotency).where(Idempotency.created_at < cutoff).returning(Idempotency.key)
        )
        return len(result.all())
