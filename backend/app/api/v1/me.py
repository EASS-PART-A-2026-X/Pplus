"""The calling user (backlog UX1, phase B1)."""

from __future__ import annotations

from typing import cast

from fastapi import APIRouter

from app.api.deps import PrincipalDep, UowDep
from app.api.v1.docs import problems
from app.modules.identity.schemas import MeOut, MeTenant, Role
from app.modules.identity.service import IdentityService
from app.modules.tenant.service import TenantService

router = APIRouter(tags=["identity"])


@router.get(
    "/me",
    response_model=MeOut,
    status_code=200,
    summary="Who am I",
    description=(
        "The calling user (name, email, role) and the business they work in. With"
        " `AUTH_MODE=dev` this is the seed user."
    ),
    responses=problems(404),
)
async def get_me(principal: PrincipalDep, uow: UowDep) -> MeOut:
    user = await IdentityService.user(uow, principal.user_id)
    tenant_id, slug, name_he = await TenantService.tenant_ref(uow)
    return MeOut(
        id=user.id,
        email=user.email,
        display_name=user.display_name,
        role=cast(Role, user.role),
        tenant=MeTenant(id=tenant_id, slug=slug, name_he=name_he),
    )
