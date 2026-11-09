"""Customers and suppliers (spec 6.4)."""

from __future__ import annotations

from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Query, Response

from app.api.deps import ActorDep, IdempotencyDep, UowDep
from app.api.v1.docs import KEYED, problems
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
from app.modules.partners.service import CustomerService, SupplierService
from app.platform.pagination import Page, PageParams

router = APIRouter(tags=["partners"])

PageQuery = Annotated[PageParams, Query()]


@router.get(
    "/customers",
    response_model=Page[CustomerOut],
    summary="List customers",
    description=("Cursor-paginated customers; filter by name text, kind and active flag."),
    responses=problems(422),
)
async def list_customers(
    uow: UowDep, filters: Annotated[CustomerFilters, Query()], page: PageQuery
) -> Page[CustomerOut]:
    return await CustomerService.list(uow, filters, page)


@router.post(
    "/customers",
    status_code=201,
    response_model=CustomerOut,
    summary="Create a customer",
    description=(
        "Creates a customer. `tax_id` is checked with the Israeli check digit. "
        "Requires `Idempotency-Key`."
    ),
    responses=problems(*KEYED),
)
async def create_customer(
    body: CustomerIn, uow: UowDep, actor: ActorDep, idem: IdempotencyDep
) -> Response:
    out = await CustomerService.create(uow, actor, body)
    return await idem.respond(
        uow, out, status_code=201, headers={"Location": f"/api/v1/customers/{out.id}"}
    )


@router.get(
    "/customers/{customer_id}",
    response_model=CustomerOut,
    summary="Get a customer",
    description="One customer by id.",
    responses=problems(404),
)
async def get_customer(customer_id: UUID, uow: UowDep) -> CustomerOut:
    return await CustomerService.get(uow, customer_id)


@router.patch(
    "/customers/{customer_id}",
    status_code=200,
    response_model=CustomerOut,
    summary="Update a customer",
    description="Partial update; null is accepted only for nullable columns.",
    responses=problems(*KEYED, 404),
)
async def patch_customer(
    customer_id: UUID, body: CustomerPatch, uow: UowDep, actor: ActorDep, idem: IdempotencyDep
) -> Response:
    out = await CustomerService.patch(uow, actor, customer_id, body)
    return await idem.respond(uow, out, status_code=200)


@router.delete(
    "/customers/{customer_id}",
    status_code=204,
    summary="Delete a customer",
    description="Deletes a customer with no documents.",
    responses=problems(404, 409),
)
async def delete_customer(customer_id: UUID, uow: UowDep, actor: ActorDep) -> Response:
    await CustomerService.delete(uow, actor, customer_id)
    return Response(status_code=204)


@router.get(
    "/suppliers",
    response_model=Page[SupplierOut],
    summary="List suppliers",
    description="Cursor-paginated suppliers; filter by name text and active flag.",
    responses=problems(422),
)
async def list_suppliers(
    uow: UowDep, filters: Annotated[SupplierFilters, Query()], page: PageQuery
) -> Page[SupplierOut]:
    return await SupplierService.list(uow, filters, page)


@router.post(
    "/suppliers",
    status_code=201,
    response_model=SupplierOut,
    summary="Create a supplier",
    description="Creates a supplier. Requires `Idempotency-Key`.",
    responses=problems(*KEYED),
)
async def create_supplier(
    body: SupplierIn, uow: UowDep, actor: ActorDep, idem: IdempotencyDep
) -> Response:
    out = await SupplierService.create(uow, actor, body)
    return await idem.respond(
        uow, out, status_code=201, headers={"Location": f"/api/v1/suppliers/{out.id}"}
    )


@router.get(
    "/suppliers/{supplier_id}",
    response_model=SupplierOut,
    summary="Get a supplier",
    description="One supplier by id.",
    responses=problems(404),
)
async def get_supplier(supplier_id: UUID, uow: UowDep) -> SupplierOut:
    return await SupplierService.get(uow, supplier_id)


@router.patch(
    "/suppliers/{supplier_id}",
    status_code=200,
    response_model=SupplierOut,
    summary="Update a supplier",
    description="Partial update.",
    responses=problems(*KEYED, 404),
)
async def patch_supplier(
    supplier_id: UUID, body: SupplierPatch, uow: UowDep, actor: ActorDep, idem: IdempotencyDep
) -> Response:
    out = await SupplierService.patch(uow, actor, supplier_id, body)
    return await idem.respond(uow, out, status_code=200)


@router.delete(
    "/suppliers/{supplier_id}",
    status_code=204,
    summary="Delete a supplier",
    description="Deletes a supplier with no documents.",
    responses=problems(404, 409),
)
async def delete_supplier(supplier_id: UUID, uow: UowDep, actor: ActorDep) -> Response:
    await SupplierService.delete(uow, actor, supplier_id)
    return Response(status_code=204)
