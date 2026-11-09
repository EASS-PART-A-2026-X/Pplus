"""Customers and suppliers (spec 6.4)."""

from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any
from uuid import UUID

from pydantic import BaseModel
from sqlalchemy.exc import IntegrityError

from app.modules.audit.service import AuditAction, AuditEntity, AuditService, diff
from app.modules.partners.models import Customer, Supplier
from app.modules.partners.repo import CustomerRepo, SupplierRepo, partner_in_use
from app.modules.partners.schemas import (
    CustomerFilters,
    CustomerIn,
    CustomerOut,
    CustomerPatch,
    SupplierFilters,
    SupplierIn,
    SupplierOut,
    SupplierPatch,
)
from app.platform.db import UnitOfWork
from app.platform.db_errors import map_integrity_error
from app.platform.errors import Conflict, NotFound
from app.platform.pagination import Page, PageParams, decode_cursor, encode_cursor

if TYPE_CHECKING:
    from app.modules.identity.schemas import Actor


def _tenant(uow: UnitOfWork) -> UUID:
    if uow.tenant_id is None:
        msg = "this operation needs a UnitOfWork bound to a tenant"
        raise RuntimeError(msg)
    return uow.tenant_id


def _values(data: BaseModel, *, only_set: bool) -> dict[str, Any]:
    """Field values keeping nested models as objects (the JSONB columns serialise them)."""
    names = data.model_fields_set if only_set else type(data).model_fields.keys()
    return {name: getattr(data, name) for name in names}


def _customer_fields(row: Customer) -> Mapping[str, object]:
    return {
        "name": row.name,
        "kind": row.kind,
        "tax_id": row.tax_id,
        "payment_terms": row.payment_terms,
        "addresses": [a.model_dump() for a in row.addresses],
        "contacts": [c.model_dump() for c in row.contacts],
        "default_quote_validity_days": row.default_quote_validity_days,
        "is_active": row.is_active,
    }


def _supplier_fields(row: Supplier) -> Mapping[str, object]:
    return {
        "name": row.name,
        "lead_time_days": row.lead_time_days,
        "contacts": [c.model_dump() for c in row.contacts],
        "is_active": row.is_active,
    }


def _after(params: PageParams) -> UUID | None:
    return decode_cursor(params.cursor) if params.cursor else None


class CustomerService:
    @staticmethod
    async def list(
        uow: UnitOfWork, filters: CustomerFilters, page: PageParams
    ) -> Page[CustomerOut]:
        rows = await CustomerRepo.list(uow.session, filters, _after(page), page.limit)
        has_more = len(rows) > page.limit
        rows = rows[: page.limit]
        return Page(
            items=[CustomerOut.model_validate(r) for r in rows],
            next_cursor=encode_cursor(rows[-1].id) if has_more else None,
        )

    @staticmethod
    async def _require(uow: UnitOfWork, customer_id: UUID) -> Customer:
        row = await CustomerRepo.get(uow.session, customer_id)
        if row is None:
            raise NotFound("customer")
        return row

    @staticmethod
    async def exists(uow: UnitOfWork, customer_id: UUID) -> bool:
        return await CustomerRepo.get(uow.session, customer_id) is not None

    @staticmethod
    async def get(uow: UnitOfWork, customer_id: UUID) -> CustomerOut:
        return CustomerOut.model_validate(await CustomerService._require(uow, customer_id))

    @staticmethod
    async def create(uow: UnitOfWork, actor: Actor, data: CustomerIn) -> CustomerOut:
        row = Customer(
            tenant_id=_tenant(uow),
            created_by=actor.principal.user_id,
            **_values(data, only_set=False),
        )
        uow.session.add(row)
        await uow.session.flush()
        await AuditService.record(
            uow,
            entity=AuditEntity.customer,
            entity_id=row.id,
            action=AuditAction.create,
            diff=diff({}, _customer_fields(row)),
            actor=actor,
        )
        return CustomerOut.model_validate(row)

    @staticmethod
    async def patch(
        uow: UnitOfWork, actor: Actor, customer_id: UUID, data: CustomerPatch
    ) -> CustomerOut:
        row = await CustomerService._require(uow, customer_id)
        before = dict(_customer_fields(row))
        for field, value in _values(data, only_set=True).items():
            setattr(row, field, value)
        await uow.session.flush()
        changes = diff(before, _customer_fields(row))
        if changes:
            await AuditService.record(
                uow,
                entity=AuditEntity.customer,
                entity_id=row.id,
                action=AuditAction.update,
                diff=changes,
                actor=actor,
            )
        await uow.session.refresh(row)
        return CustomerOut.model_validate(row)

    @staticmethod
    async def delete(uow: UnitOfWork, actor: Actor, customer_id: UUID) -> None:
        row = await CustomerService._require(uow, customer_id)
        before = _customer_fields(row)
        if await partner_in_use(uow.session, customer_id):
            raise Conflict("customer.in_use")
        try:
            await uow.session.delete(row)
            await uow.session.flush()
        except IntegrityError as exc:
            mapped = map_integrity_error(exc, {}, "customer.in_use")
            if mapped is None:
                raise
            raise mapped from exc
        await AuditService.record(
            uow,
            entity=AuditEntity.customer,
            entity_id=customer_id,
            action=AuditAction.delete,
            diff=diff(before, {}),
            actor=actor,
        )


class SupplierService:
    @staticmethod
    async def list(
        uow: UnitOfWork, filters: SupplierFilters, page: PageParams
    ) -> Page[SupplierOut]:
        rows = await SupplierRepo.list(uow.session, filters, _after(page), page.limit)
        has_more = len(rows) > page.limit
        rows = rows[: page.limit]
        return Page(
            items=[SupplierOut.model_validate(r) for r in rows],
            next_cursor=encode_cursor(rows[-1].id) if has_more else None,
        )

    @staticmethod
    async def _require(uow: UnitOfWork, supplier_id: UUID) -> Supplier:
        row = await SupplierRepo.get(uow.session, supplier_id)
        if row is None:
            raise NotFound("supplier")
        return row

    @staticmethod
    async def exists(uow: UnitOfWork, supplier_id: UUID) -> bool:
        return await SupplierRepo.get(uow.session, supplier_id) is not None

    @staticmethod
    async def get(uow: UnitOfWork, supplier_id: UUID) -> SupplierOut:
        return SupplierOut.model_validate(await SupplierService._require(uow, supplier_id))

    @staticmethod
    async def create(uow: UnitOfWork, actor: Actor, data: SupplierIn) -> SupplierOut:
        row = Supplier(
            tenant_id=_tenant(uow),
            created_by=actor.principal.user_id,
            **_values(data, only_set=False),
        )
        uow.session.add(row)
        await uow.session.flush()
        await AuditService.record(
            uow,
            entity=AuditEntity.supplier,
            entity_id=row.id,
            action=AuditAction.create,
            diff=diff({}, _supplier_fields(row)),
            actor=actor,
        )
        return SupplierOut.model_validate(row)

    @staticmethod
    async def patch(
        uow: UnitOfWork, actor: Actor, supplier_id: UUID, data: SupplierPatch
    ) -> SupplierOut:
        row = await SupplierService._require(uow, supplier_id)
        before = dict(_supplier_fields(row))
        for field, value in _values(data, only_set=True).items():
            setattr(row, field, value)
        await uow.session.flush()
        changes = diff(before, _supplier_fields(row))
        if changes:
            await AuditService.record(
                uow,
                entity=AuditEntity.supplier,
                entity_id=row.id,
                action=AuditAction.update,
                diff=changes,
                actor=actor,
            )
        await uow.session.refresh(row)
        return SupplierOut.model_validate(row)

    @staticmethod
    async def delete(uow: UnitOfWork, actor: Actor, supplier_id: UUID) -> None:
        row = await SupplierService._require(uow, supplier_id)
        before = _supplier_fields(row)
        if await partner_in_use(uow.session, supplier_id):
            raise Conflict("supplier.in_use")
        try:
            await uow.session.delete(row)
            await uow.session.flush()
        except IntegrityError as exc:
            mapped = map_integrity_error(exc, {}, "supplier.in_use")
            if mapped is None:
                raise
            raise mapped from exc
        await AuditService.record(
            uow,
            entity=AuditEntity.supplier,
            entity_id=supplier_id,
            action=AuditAction.delete,
            diff=diff(before, {}),
            actor=actor,
        )
