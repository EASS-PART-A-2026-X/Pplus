"""Lots: Phase 1 ships only the capability guard; the real model arrives with the lots feature."""

from __future__ import annotations

from fastapi import APIRouter, Depends
from pydantic import BaseModel, ConfigDict

from app.api.deps import require_capability
from app.api.v1.docs import problems
from app.modules.tenant.capabilities import Capability
from app.platform.pagination import Page

router = APIRouter(
    prefix="/lots", tags=["lots"], dependencies=[Depends(require_capability(Capability.lots))]
)


class LotOut(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True, from_attributes=True)

    lot_no: str


@router.get(
    "",
    response_model=Page[LotOut],
    summary="List lots",
    description=(
        "Lots of the tenant. Returns 404 `capability.off` unless the `lots` capability is on."
    ),
    responses=problems(404),
)
async def list_lots() -> Page[LotOut]:
    return Page[LotOut](items=[], next_cursor=None)
