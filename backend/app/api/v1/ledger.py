"""Ledger API: locations (spec 6.6)."""

from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Query

from app.api.deps import UowDep
from app.api.v1.docs import problems
from app.modules.ledger.schemas import LocationOut, MoveFilters, StockMoveOut
from app.modules.ledger.service import LocationService
from app.modules.ledger.views import LedgerViews
from app.platform.pagination import Page, PageParams

router = APIRouter(tags=["ledger"])


@router.get(
    "/locations",
    status_code=200,
    response_model=Page[LocationOut],
    summary="List locations",
    description="Warehouse locations of the tenant.",
    responses=problems(422),
)
async def list_locations(uow: UowDep) -> Page[LocationOut]:
    return await LocationService.list(uow)


@router.get(
    "/moves",
    status_code=200,
    response_model=Page[StockMoveOut],
    summary="List stock moves",
    description=(
        "Cursor-paginated ledger entries, newest first. Filters: item, document, document "
        "kind, user, location (from or to) and an `occurred_at` range. Quantities are shown "
        "as posted (`uom_code`, `qty_display`, `uom_factor_snapshot`)."
    ),
    responses=problems(422),
)
async def list_moves(
    uow: UowDep,
    filters: Annotated[MoveFilters, Query()],
    page: Annotated[PageParams, Query()],
) -> Page[StockMoveOut]:
    return await LedgerViews.list_moves(uow, filters, page)
