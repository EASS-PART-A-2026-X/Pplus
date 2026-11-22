"""Ledger API: locations (spec 6.6; backlog W2) and moves."""

from __future__ import annotations

from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, Query, Response

from app.api.deps import ActorDep, IdempotencyDep, UowDep, require_capability
from app.api.v1.docs import KEYED, problems
from app.modules.ledger.schemas import (
    LocationFilters,
    LocationIn,
    LocationOut,
    LocationPatch,
    MoveFilters,
    StockMoveOut,
)
from app.modules.ledger.service import LocationService
from app.modules.ledger.views import LedgerViews
from app.modules.tenant.capabilities import Capability
from app.platform.pagination import Page, PageParams

router = APIRouter(tags=["ledger"])

_LOCATIONS_ON = [Depends(require_capability(Capability.locations))]


@router.get(
    "/locations",
    status_code=200,
    response_model=Page[LocationOut],
    summary="List locations",
    description=(
        "Warehouse locations of the tenant: the default location first, then by kind and name. "
        "Retired locations are hidden unless `include_retired=true`; `parent_id` lists the "
        "children of one location (e.g. a warehouse's rack slots)."
    ),
    responses=problems(422),
)
async def list_locations(
    uow: UowDep, filters: Annotated[LocationFilters, Query()]
) -> Page[LocationOut]:
    return await LocationService.list(uow, filters)


@router.post(
    "/locations",
    status_code=201,
    response_model=LocationOut,
    summary="Create an internal location",
    description=(
        "Creates an `internal` location: a warehouse when `parent_id` is null, otherwise an "
        "area inside an active internal location. Rack slots are created by the warehouse "
        "layout (`PUT /warehouses/{location_id}/layout`). Needs the `locations` capability. "
        "Requires `Idempotency-Key`."
    ),
    responses=problems(*KEYED, 404),
    dependencies=_LOCATIONS_ON,
)
async def create_location(
    body: LocationIn, uow: UowDep, actor: ActorDep, idem: IdempotencyDep
) -> Response:
    out = await LocationService.create(uow, actor, body)
    return await idem.respond(
        uow, out, status_code=201, headers={"Location": f"/api/v1/locations/{out.id}"}
    )


@router.get(
    "/locations/{location_id}",
    status_code=200,
    response_model=LocationOut,
    summary="Get a location",
    description="One location, active or retired.",
    responses=problems(404, 422),
)
async def get_location(location_id: UUID, uow: UowDep) -> LocationOut:
    return await LocationService.get(uow, location_id)


@router.patch(
    "/locations/{location_id}",
    status_code=200,
    response_model=LocationOut,
    summary="Rename, retire or reactivate a location",
    description=(
        "Locations are never deleted (moves reference them); `is_active=false` retires one "
        "together with its active children, and is refused with `409 location.not_empty` "
        "while any of them holds stock. Default and system locations and rack slots are "
        "`409 location.protected` (slots follow their rack in the layout). Needs the "
        "`locations` capability. Requires `Idempotency-Key`."
    ),
    responses=problems(*KEYED, 404),
    dependencies=_LOCATIONS_ON,
)
async def patch_location(
    location_id: UUID, body: LocationPatch, uow: UowDep, actor: ActorDep, idem: IdempotencyDep
) -> Response:
    out = await LocationService.patch(uow, actor, location_id, body)
    return await idem.respond(uow, out, status_code=200)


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
