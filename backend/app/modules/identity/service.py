from __future__ import annotations

from collections.abc import Collection
from typing import cast
from uuid import UUID

from app.modules.identity.models import User
from app.modules.identity.repo import UserRepo
from app.modules.identity.schemas import Principal, Role
from app.platform.db import UnitOfWork
from app.platform.errors import NotFound


class IdentityService:
    @staticmethod
    async def ensure_user(
        uow: UnitOfWork,
        tenant_id: UUID,
        email: str,
        display_name: str,
        role: Role,
        *,
        password_hash: str | None = None,
    ) -> UUID:
        """Create or update the user `email` of `tenant_id`; returns its id.

        `password_hash` is only stored for a user who has none: a seed re-run never resets a
        password someone chose.
        """
        user = await UserRepo.get_by_email(uow.session, email)
        if user is None:
            user = User(
                tenant_id=tenant_id,
                email=email,
                display_name=display_name,
                role=role,
                password_hash=password_hash,
            )
            await UserRepo.add(uow.session, user)
        else:
            user.display_name = display_name
            user.role = role
            if user.password_hash is None:
                user.password_hash = password_hash
            await uow.session.flush()
        return user.id

    @staticmethod
    async def principal_for(uow: UnitOfWork, email: str) -> Principal | None:
        """The active user `email` of the bound tenant as a Principal, or None."""
        user = await UserRepo.get_by_email(uow.session, email)
        if user is None or not user.is_active:
            return None
        return Principal(user_id=user.id, tenant_id=user.tenant_id, role=cast(Role, user.role))

    @staticmethod
    async def principal_for_id(uow: UnitOfWork, user_id: UUID) -> Principal | None:
        """The active user `user_id` of the bound tenant as a Principal (live role), or None."""
        user = await UserRepo.get(uow.session, user_id)
        if user is None or not user.is_active or user.tenant_id != uow.tenant_id:
            return None
        return Principal(user_id=user.id, tenant_id=user.tenant_id, role=cast(Role, user.role))

    @staticmethod
    async def user(uow: UnitOfWork, user_id: UUID) -> User:
        """The user `user_id` of the bound tenant; 404 when it is not there."""
        user = await UserRepo.get(uow.session, user_id)
        if user is None:
            raise NotFound("user")
        return user

    @staticmethod
    async def display_names(uow: UnitOfWork, ids: Collection[UUID]) -> dict[UUID, str]:
        """`{user id: display name}` for the given ids that exist in the bound tenant."""
        return await UserRepo.names(uow.session, set(ids))
