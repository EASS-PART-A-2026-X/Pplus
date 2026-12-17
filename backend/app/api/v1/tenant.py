"""Tenant shape, capabilities and rules (spec §6.2)."""

from __future__ import annotations

from fastapi import APIRouter, Depends
from fastapi.responses import Response

from app.api.deps import ActorDep, IdempotencyDep, TenantCtxDep, UowDep, require_role
from app.api.v1.docs import KEYED, problems
from app.modules.tenant.rules import Rules, RulesPatch
from app.modules.tenant.schemas import (
    CapabilitiesOut,
    CapabilitiesPatch,
    TenantProfileOut,
    TenantProfilePatch,
    TenantShapeOut,
)
from app.modules.tenant.service import TenantService

router = APIRouter(prefix="/tenant", tags=["tenant"])
admin_only = Depends(require_role("admin"))


@router.get(
    "/shape",
    response_model=TenantShapeOut,
    status_code=200,
    summary="Get the tenant shape",
    description=(
        "Profile, resolved capabilities, rules, terminology and per-document field "
        "requirements: everything the UI needs to adapt to the tenant."
    ),
    responses=problems(404),
)
async def get_shape(uow: UowDep, ctx: TenantCtxDep) -> TenantShapeOut:
    return await TenantService.get_shape(uow, ctx)


@router.get(
    "/capabilities",
    response_model=CapabilitiesOut,
    status_code=200,
    summary="Get capabilities",
    description=("The profile's capabilities and the tenant's explicit on/off overrides."),
    responses=problems(404),
)
async def get_capabilities(uow: UowDep, ctx: TenantCtxDep) -> CapabilitiesOut:
    return await TenantService.get_capabilities(uow, ctx)


@router.patch(
    "/capabilities",
    response_model=CapabilitiesOut,
    status_code=200,
    summary="Change capability overrides",
    description=(
        "Switches capabilities on or off. Unknown names are 422 `capability.unknown`."
        " Requires `Idempotency-Key`."
    ),
    dependencies=[admin_only],
    responses=problems(401, 403, *KEYED),
)
async def patch_capabilities(
    body: CapabilitiesPatch, idem: IdempotencyDep, uow: UowDep, actor: ActorDep
) -> Response:
    out = await TenantService.patch_capabilities(uow, actor, body)
    return await idem.respond(uow, out, status_code=200)


@router.get(
    "/rules",
    response_model=Rules,
    status_code=200,
    summary="Get business rules",
    description=("The tenant's resolved rules (negative stock, VAT, picking policy, ...)."),
    responses=problems(404),
)
async def get_rules(ctx: TenantCtxDep) -> Rules:
    return TenantService.get_rules(ctx)


@router.patch(
    "/rules",
    response_model=Rules,
    status_code=200,
    summary="Change business rules",
    description=(
        "Partial update; an omitted field is unchanged and null is rejected. Requires"
        " `Idempotency-Key`."
    ),
    dependencies=[admin_only],
    responses=problems(401, 403, *KEYED),
)
async def patch_rules(
    body: RulesPatch, idem: IdempotencyDep, uow: UowDep, actor: ActorDep
) -> Response:
    out = await TenantService.patch_rules(uow, actor, body)
    return await idem.respond(uow, out, status_code=200)


@router.get(
    "/profile",
    response_model=TenantProfileOut,
    status_code=200,
    summary="Get the business profile",
    description="Business name, company number and address, as printed on documents.",
    responses=problems(404),
)
async def get_profile(uow: UowDep) -> TenantProfileOut:
    return await TenantService.get_profile(uow)


@router.patch(
    "/profile",
    response_model=TenantProfileOut,
    status_code=200,
    summary="Change the business profile",
    description=(
        "Partial update; `tax_id` is checked with the Israeli check digit; null clears"
        " `name_en`, `tax_id` or `address` (not `name_he`). Requires `Idempotency-Key`."
    ),
    dependencies=[admin_only],
    responses=problems(401, 403, *KEYED),
)
async def patch_profile(
    body: TenantProfilePatch, idem: IdempotencyDep, uow: UowDep, actor: ActorDep
) -> Response:
    out = await TenantService.patch_profile(uow, actor, body)
    return await idem.respond(uow, out, status_code=200)
