from __future__ import annotations

from uuid import UUID

from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.modules.tenant.models import Tenant


class TenantRepo:
    """Data access for `tenant`. RLS shows a row only inside a UoW bound to its id."""

    @staticmethod
    async def id_by_slug(session: AsyncSession, slug: str) -> UUID | None:
        """Resolve a slug before any tenant is bound (SECURITY DEFINER function, 0003)."""
        found = await session.scalar(text("SELECT tenant_id_by_slug(:slug)"), {"slug": slug})
        return found if isinstance(found, UUID) else None

    @staticmethod
    async def get(session: AsyncSession, tenant_id: UUID) -> Tenant | None:
        return await session.get(Tenant, tenant_id)

    @staticmethod
    async def get_by_slug(session: AsyncSession, slug: str) -> Tenant | None:
        return await session.scalar(select(Tenant).where(Tenant.slug == slug))

    @staticmethod
    async def add(session: AsyncSession, tenant: Tenant) -> None:
        session.add(tenant)
        # No ORM relationships: flush now so rows referencing the tenant can follow.
        await session.flush()
