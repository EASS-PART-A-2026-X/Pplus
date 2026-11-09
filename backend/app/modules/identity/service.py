from __future__ import annotations

from typing import cast
from uuid import UUID

from app.modules.identity.models import User
from app.modules.identity.repo import UserRepo
from app.modules.identity.schemas import Principal, Role
from app.platform.db import UnitOfWork


class IdentityService:
    @staticmethod
    async def ensure_user(
        uow: UnitOfWork, tenant_id: UUID, email: str, display_name: str, role: Role
    ) -> UUID:
        """Create or update the user `email` of `tenant_id`; returns its id."""
        user = await UserRepo.get_by_email(uow.session, email)
        if user is None:
            user = User(tenant_id=tenant_id, email=email, display_name=display_name, role=role)
            await UserRepo.add(uow.session, user)
        else:
            user.display_name = display_name
            user.role = role
            await uow.session.flush()
        return user.id

    @staticmethod
    async def principal_for(uow: UnitOfWork, email: str) -> Principal | None:
        """The active user `email` of the bound tenant as a Principal, or None."""
        user = await UserRepo.get_by_email(uow.session, email)
        if user is None or not user.is_active:
            return None
        return Principal(user_id=user.id, tenant_id=user.tenant_id, role=cast(Role, user.role))
