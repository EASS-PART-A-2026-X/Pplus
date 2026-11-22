"""Warehouse map API (backlog W1, W3, W7-W9); needs the `locations` capability."""

from __future__ import annotations

from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, Query, Response

from app.api.deps import ActorDep, IdempotencyDep, UowDep, require_capability
from app.api.v1.docs import KEYED, problems
from app.modules.tenant.capabilities import Capability
from app.modules.warehouse.schemas import (
    BalanceFilters,
    LayoutOut,
    LayoutPut,
    StockBalanceOut,
    WarehouseOut,
)
from app.modules.warehouse.service import StockService, WarehouseService
from app.platform.pagination import Page

router = APIRouter(
    tags=["warehouse"], dependencies=[Depends(require_capability(Capability.locations))]
)

_CAP = " Returns 404 `capability.off` unless the `locations` capability is on."


@router.get(
    "/warehouses",
    status_code=200,
    response_model=Page[WarehouseOut],
    summary="List warehouses",
    description=(
        "Active internal root locations (the default location is the first warehouse) with "
        "the version of their saved floor plan (`null` when none)." + _CAP
    ),
    responses=problems(404, 422),
)
async def list_warehouses(uow: UowDep) -> Page[WarehouseOut]:
    return await WarehouseService.list(uow)


@router.get(
    "/warehouses/{location_id}/layout",
    status_code=200,
    response_model=LayoutOut,
    summary="Get a warehouse floor plan",
    description=(
        "The saved plan (size, zones, racks, docks, fixtures, slot capacity and `assign`, the "
        "slot -> item putaway plan / reservations), its `version`, and every rack slot with "
        "the location that holds its stock. 404 `not_found` (`warehouse_layout`) before the "
        "first save; 422 `location.not_warehouse` for a location that is not an active "
        "internal root." + _CAP
    ),
    responses=problems(404, 422),
)
async def get_layout(location_id: UUID, uow: UowDep) -> LayoutOut:
    return await WarehouseService.get_layout(uow, location_id)


@router.put(
    "/warehouses/{location_id}/layout",
    status_code=200,
    response_model=LayoutOut,
    summary="Save a warehouse floor plan",
    description=(
        "Replaces the plan; `version` is the version read (0 creates). Every rack slot "
        "(rack x level x bay) becomes an internal child location of the warehouse; slots of "
        "removed racks, levels or bays are retired, refused with 409 `location.not_empty` "
        "while one holds stock. A stale `version` is 409 `version.conflict`. "
        "Requires `Idempotency-Key`." + _CAP
    ),
    responses=problems(*KEYED, 404),
)
async def put_layout(
    location_id: UUID, body: LayoutPut, uow: UowDep, actor: ActorDep, idem: IdempotencyDep
) -> Response:
    out = await WarehouseService.put_layout(uow, actor, location_id, body)
    return await idem.respond(uow, out, status_code=200)


@router.get(
    "/stock/balances",
    status_code=200,
    response_model=Page[StockBalanceOut],
    summary="Stock per item and location",
    description=(
        "Non-zero on-hand of every item at `location_id` and, unless "
        "`include_children=false`, at every location below it (a warehouse's slots), lots "
        "summed, in base and display units. One call for the whole map; no cursor." + _CAP
    ),
    responses=problems(404, 422),
)
async def stock_balances(
    uow: UowDep, filters: Annotated[BalanceFilters, Query()]
) -> Page[StockBalanceOut]:
    return await StockService.balances(uow, filters)
