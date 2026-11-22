"""Customers and suppliers (spec 6.4)."""

from __future__ import annotations

from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Query, Response

from app.api.deps import ActorDep, IdempotencyDep, UowDep
from app.api.v1.docs import KEYED, problems
from app.modules.partners.notes import PartnerNoteService
from app.modules.partners.schemas import (
    CustomerFilters,
    CustomerIn,
    CustomerOut,
    CustomerPatch,
    NoteIn,
    NoteOut,
    PartnerKind,
    SupplierFilters,
    SupplierIn,
    SupplierOut,
    SupplierPatch,
)
from app.modules.partners.service import CustomerService, SupplierService
from app.platform.pagination import Page, PageParams

router = APIRouter(tags=["partners"])

PageQuery = Annotated[PageParams, Query()]

_CUSTOMER: PartnerKind = "customer"
_SUPPLIER: PartnerKind = "supplier"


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


@router.get(
    "/customers/{customer_id}/notes",
    response_model=Page[NoteOut],
    summary="List notes on a customer",
    description="The customer's notes, newest first, with each author's name.",
    responses=problems(404, 422),
)
async def list_customer_notes(customer_id: UUID, uow: UowDep, page: PageQuery) -> Page[NoteOut]:
    return await PartnerNoteService.list(uow, _CUSTOMER, customer_id, page)


@router.post(
    "/customers/{customer_id}/notes",
    status_code=201,
    response_model=NoteOut,
    summary="Add a note to a customer",
    description=(
        "Free text (1-2,000 characters); the caller is the author. Requires `Idempotency-Key`."
    ),
    responses=problems(*KEYED, 404),
)
async def create_customer_note(
    customer_id: UUID, body: NoteIn, uow: UowDep, actor: ActorDep, idem: IdempotencyDep
) -> Response:
    out = await PartnerNoteService.create(uow, actor, _CUSTOMER, customer_id, body)
    return await idem.respond(uow, out, status_code=201)


@router.delete(
    "/customers/{customer_id}/notes/{note_id}",
    status_code=204,
    summary="Delete a note on a customer",
    description="Removes the note from the customer's list (kept in the database as deleted).",
    responses=problems(404),
)
async def delete_customer_note(customer_id: UUID, note_id: UUID, uow: UowDep) -> Response:
    await PartnerNoteService.delete(uow, _CUSTOMER, customer_id, note_id)
    return Response(status_code=204)


@router.get(
    "/suppliers/{supplier_id}/notes",
    response_model=Page[NoteOut],
    summary="List notes on a supplier",
    description="The supplier's notes, newest first, with each author's name.",
    responses=problems(404, 422),
)
async def list_supplier_notes(supplier_id: UUID, uow: UowDep, page: PageQuery) -> Page[NoteOut]:
    return await PartnerNoteService.list(uow, _SUPPLIER, supplier_id, page)


@router.post(
    "/suppliers/{supplier_id}/notes",
    status_code=201,
    response_model=NoteOut,
    summary="Add a note to a supplier",
    description=(
        "Free text (1-2,000 characters); the caller is the author. Requires `Idempotency-Key`."
    ),
    responses=problems(*KEYED, 404),
)
async def create_supplier_note(
    supplier_id: UUID, body: NoteIn, uow: UowDep, actor: ActorDep, idem: IdempotencyDep
) -> Response:
    out = await PartnerNoteService.create(uow, actor, _SUPPLIER, supplier_id, body)
    return await idem.respond(uow, out, status_code=201)


@router.delete(
    "/suppliers/{supplier_id}/notes/{note_id}",
    status_code=204,
    summary="Delete a note on a supplier",
    description="Removes the note from the supplier's list (kept in the database as deleted).",
    responses=problems(404),
)
async def delete_supplier_note(supplier_id: UUID, note_id: UUID, uow: UowDep) -> Response:
    await PartnerNoteService.delete(uow, _SUPPLIER, supplier_id, note_id)
    return Response(status_code=204)
