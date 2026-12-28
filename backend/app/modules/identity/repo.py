from __future__ import annotations

from collections.abc import Collection, Sequence
from datetime import datetime
from uuid import UUID

from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.modules.identity.models import (
    Invitation,
    PasswordReset,
    RecoveryCode,
    User,
    UserSession,
)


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
    async def list_all(session: AsyncSession) -> Sequence[User]:
        return (await session.scalars(select(User).order_by(User.created_at, User.id))).all()

    @staticmethod
    async def get_locked(session: AsyncSession, user_id: UUID) -> User | None:
        return await session.scalar(select(User).where(User.id == user_id).with_for_update())

    @staticmethod
    async def lock_active_admins(session: AsyncSession) -> Sequence[User]:
        """The active admins, row-locked: concurrent demotions queue instead of both passing."""
        return (
            await session.scalars(
                select(User)
                .where(User.role == "admin", User.is_active.is_(True))
                .order_by(User.id)
                .with_for_update()
            )
        ).all()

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

    @staticmethod
    async def get(session: AsyncSession, session_id: UUID) -> UserSession | None:
        return await session.get(UserSession, session_id)

    @staticmethod
    async def active_for_user(
        session: AsyncSession, user_id: UUID, now: datetime
    ) -> Sequence[UserSession]:
        return (
            await session.scalars(
                select(UserSession)
                .where(
                    UserSession.user_id == user_id,
                    UserSession.revoked_at.is_(None),
                    UserSession.expires_at > now,
                    UserSession.idle_expires_at > now,
                )
                .order_by(UserSession.created_at.desc(), UserSession.id)
            )
        ).all()

    @staticmethod
    async def revoke_all_for_user(session: AsyncSession, user_id: UUID, now: datetime) -> None:
        await session.execute(
            update(UserSession)
            .where(UserSession.user_id == user_id, UserSession.revoked_at.is_(None))
            .values(revoked_at=now)
        )


class RecoveryCodeRepo:
    @staticmethod
    async def replace_for_user(
        session: AsyncSession, tenant_id: UUID, user_id: UUID, hashes: Sequence[str]
    ) -> None:
        await RecoveryCodeRepo.delete_for_user(session, user_id)
        session.add_all(
            RecoveryCode(tenant_id=tenant_id, user_id=user_id, code_hash=h) for h in hashes
        )
        await session.flush()

    @staticmethod
    async def delete_for_user(session: AsyncSession, user_id: UUID) -> None:
        for row in (
            await session.scalars(select(RecoveryCode).where(RecoveryCode.user_id == user_id))
        ).all():
            await session.delete(row)
        await session.flush()

    @staticmethod
    async def unused(session: AsyncSession, user_id: UUID, code_hash: str) -> RecoveryCode | None:
        return await session.scalar(
            select(RecoveryCode)
            .where(
                RecoveryCode.user_id == user_id,
                RecoveryCode.code_hash == code_hash,
                RecoveryCode.used_at.is_(None),
            )
            .with_for_update()
        )


class InvitationRepo:
    @staticmethod
    async def add(session: AsyncSession, row: Invitation) -> None:
        session.add(row)
        await session.flush()

    @staticmethod
    async def get_by_token_hash(session: AsyncSession, token_hash: str) -> Invitation | None:
        # Row-locked: two concurrent accepts of one token cannot both pass the "unused" check.
        return await session.scalar(
            select(Invitation).where(Invitation.token_hash == token_hash).with_for_update()
        )

    @staticmethod
    async def revoke_pending_for_email(session: AsyncSession, email: str, now: datetime) -> None:
        await session.execute(
            update(Invitation)
            .where(
                Invitation.email == email,
                Invitation.accepted_at.is_(None),
                Invitation.revoked_at.is_(None),
            )
            .values(revoked_at=now)
        )


class PasswordResetRepo:
    @staticmethod
    async def add(session: AsyncSession, row: PasswordReset) -> None:
        session.add(row)
        await session.flush()

    @staticmethod
    async def get_by_token_hash(session: AsyncSession, token_hash: str) -> PasswordReset | None:
        return await session.scalar(
            select(PasswordReset).where(PasswordReset.token_hash == token_hash).with_for_update()
        )

    @staticmethod
    async def void_pending_for_user(session: AsyncSession, user_id: UUID, now: datetime) -> None:
        await session.execute(
            update(PasswordReset)
            .where(PasswordReset.user_id == user_id, PasswordReset.used_at.is_(None))
            .values(used_at=now)
        )
