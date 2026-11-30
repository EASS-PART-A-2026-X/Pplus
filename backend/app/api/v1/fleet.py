"""Vehicles (backlog F1-F5)."""

from __future__ import annotations

from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Query, Response

from app.api.deps import ActorDep, IdempotencyDep, UowDep
from app.api.v1.docs import KEYED, problems
from app.modules.fleet.schemas import VehicleFilters, VehicleIn, VehicleOut, VehiclePatch
from app.modules.fleet.service import VehicleService
from app.platform.pagination import Page, PageParams

router = APIRouter(tags=["fleet"])


@router.get(
    "/vehicles",
    response_model=Page[VehicleOut],
    summary="List vehicles",
    description=(
        "Cursor-paginated vehicles; filter by active flag. `pallet_spots` is the number of "
        "1.2 x 0.8 m pallets that fit on the cargo floor (one layer)."
    ),
    responses=problems(422),
)
async def list_vehicles(
    uow: UowDep,
    filters: Annotated[VehicleFilters, Query()],
    page: Annotated[PageParams, Query()],
) -> Page[VehicleOut]:
    return await VehicleService.list(uow, filters, page)


@router.post(
    "/vehicles",
    status_code=201,
    response_model=VehicleOut,
    summary="Add a vehicle",
    description=(
        "Adds a truck to the fleet: plate (`12-345-67` or `123-45-678`, unique), legal "
        "payload in kg and the inside size of the cargo box in metres. "
        "Requires `Idempotency-Key`."
    ),
    responses=problems(*KEYED),
)
async def create_vehicle(
    body: VehicleIn, uow: UowDep, actor: ActorDep, idem: IdempotencyDep
) -> Response:
    out = await VehicleService.create(uow, actor, body)
    return await idem.respond(
        uow, out, status_code=201, headers={"Location": f"/api/v1/vehicles/{out.id}"}
    )


@router.get(
    "/vehicles/{vehicle_id}",
    response_model=VehicleOut,
    summary="Get a vehicle",
    description="One vehicle by id.",
    responses=problems(404),
)
async def get_vehicle(vehicle_id: UUID, uow: UowDep) -> VehicleOut:
    return await VehicleService.get(uow, vehicle_id)


@router.patch(
    "/vehicles/{vehicle_id}",
    status_code=200,
    response_model=VehicleOut,
    summary="Update a vehicle",
    description=(
        "Partial update; `is_active: false` retires a vehicle that shipments already name."
    ),
    responses=problems(*KEYED, 404),
)
async def patch_vehicle(
    vehicle_id: UUID, body: VehiclePatch, uow: UowDep, actor: ActorDep, idem: IdempotencyDep
) -> Response:
    out = await VehicleService.patch(uow, actor, vehicle_id, body)
    return await idem.respond(uow, out, status_code=200)


@router.delete(
    "/vehicles/{vehicle_id}",
    status_code=204,
    summary="Delete a vehicle",
    description="Deletes a vehicle that no shipment line names (`409 vehicle.in_use`).",
    responses=problems(404, 409),
)
async def delete_vehicle(vehicle_id: UUID, uow: UowDep, actor: ActorDep) -> Response:
    await VehicleService.delete(uow, actor, vehicle_id)
    return Response(status_code=204)
