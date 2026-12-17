from __future__ import annotations

from collections.abc import Collection
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.modules.identity.models import User, UserSession


class UserRepo:
    """Data access for `user`; RLS limits every query to the bound tenant."""

    @staticmethod
    async def get_by_email(session: AsyncSession, email: str) -> User | None:
        # `email` is citext: the comparison is case-insensitive.
        return await session.scalar(select(User).where(User.email == email))

    @staticmethod
    async def get(session: AsyncSession, user_id: UUID) -> User | None:
        return await session.get(User, user_id)

    @staticmethod
    async def names(session: AsyncSession, ids: Collection[UUID]) -> dict[UUID, str]:
        if not ids:
            return {}
        rows = await session.execute(select(User.id, User.display_name).where(User.id.in_(ids)))
        return {row.id: row.display_name for row in rows}

    @staticmethod
    async def add(session: AsyncSession, user: User) -> None:
        session.add(user)
        await session.flush()


class SessionRepo:
    """Data access for `session`; RLS limits every query to the bound tenant."""

    @staticmethod
    async def add(session: AsyncSession, row: UserSession) -> None:
        session.add(row)
        await session.flush()

    @staticmethod
    async def get_by_token_hash(session: AsyncSession, token_hash: str) -> UserSession | None:
        return await session.scalar(select(UserSession).where(UserSession.token_hash == token_hash))
