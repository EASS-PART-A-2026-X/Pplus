from __future__ import annotations

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.modules.identity.models import User


class UserRepo:
    """Data access for `user`; RLS limits every query to the bound tenant."""

    @staticmethod
    async def get_by_email(session: AsyncSession, email: str) -> User | None:
        # `email` is citext: the comparison is case-insensitive.
        return await session.scalar(select(User).where(User.email == email))

    @staticmethod
    async def add(session: AsyncSession, user: User) -> None:
        session.add(user)
        await session.flush()
