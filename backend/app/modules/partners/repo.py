from __future__ import annotations

from uuid import UUID

from sqlalchemy import ColumnElement, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.modules.partners.models import Customer, Supplier
from app.modules.partners.schemas import CustomerFilters, SupplierFilters


def _escape_like(value: str) -> str:
    return value.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


async def partner_in_use(session: AsyncSession, partner_id: UUID) -> bool:
    """True when any document references the partner.

    `document.partner_id` is polymorphic and has no FK (service-enforced), so the delete
    guard is an explicit read-only query; RLS scopes it to the bound tenant.
    """
    found = await session.scalar(
        text("SELECT EXISTS (SELECT 1 FROM document WHERE partner_id = :id)"), {"id": partner_id}
    )
    return bool(found)


class CustomerRepo:
    """Data access for `customer`; RLS scopes every query to the bound tenant."""

    @staticmethod
    async def list(
        session: AsyncSession, filters: CustomerFilters, after: UUID | None, limit: int
    ) -> list[Customer]:
        where: list[ColumnElement[bool]] = []
        if filters.q:
            where.append(Customer.name.ilike(f"%{_escape_like(filters.q)}%", escape="\\"))
        if filters.kind is not None:
            where.append(Customer.kind == filters.kind.value)
        if filters.is_active is not None:
            where.append(Customer.is_active.is_(filters.is_active))
        if after is not None:
            where.append(Customer.id > after)
        stmt = select(Customer).where(*where).order_by(Customer.id).limit(limit + 1)
        return list(await session.scalars(stmt))

    @staticmethod
    async def get(session: AsyncSession, customer_id: UUID) -> Customer | None:
        return await session.get(Customer, customer_id)


class SupplierRepo:
    @staticmethod
    async def list(
        session: AsyncSession, filters: SupplierFilters, after: UUID | None, limit: int
    ) -> list[Supplier]:
        where: list[ColumnElement[bool]] = []
        if filters.q:
            where.append(Supplier.name.ilike(f"%{_escape_like(filters.q)}%", escape="\\"))
        if filters.is_active is not None:
            where.append(Supplier.is_active.is_(filters.is_active))
        if after is not None:
            where.append(Supplier.id > after)
        stmt = select(Supplier).where(*where).order_by(Supplier.id).limit(limit + 1)
        return list(await session.scalars(stmt))

    @staticmethod
    async def get(session: AsyncSession, supplier_id: UUID) -> Supplier | None:
        return await session.get(Supplier, supplier_id)
