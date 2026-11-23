"""Dock assignments (backlog L1-L2): the ramp each shipment truck loads at."""

from __future__ import annotations

from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Query, Response

from app.api.deps import IdempotencyDep, UowDep
from app.api.v1.docs import KEYED, problems
from app.modules.fleet.dock_schemas import DockAssignmentIn, DockAssignmentOut, DockFilters, DockRow
from app.modules.fleet.dock_service import DockService

router = APIRouter(tags=["fleet"])


@router.get(
    "/docks",
    response_model=list[DockRow],
    summary="List the trucks at a warehouse's docks",
    description=(
        "Every truck of an open (unposted) shipment that loads in the warehouse. `dock_id` is "
        "the dock's id in the warehouse plan; null means the truck waits in the staging lane."
    ),
    responses=problems(404, 422),
)
async def list_docks(uow: UowDep, filters: Annotated[DockFilters, Query()]) -> list[DockRow]:
    return await DockService.list_for_location(uow, filters.location_id)


@router.put(
    "/documents/{document_id}/trucks/{vehicle_id}/dock",
    response_model=DockAssignmentOut,
    summary="Put a shipment's truck at a dock",
    description=(
        "Stores where the truck loads. With `dock_id` it claims exactly that dock "
        "(`409 dock.taken` if another truck holds it, `422 dock.unknown` if the warehouse's "
        "saved plan has no such dock). With `dock_id` null the server takes the first of "
        "`candidates` that is free in the warehouse (under a lock, so two devices never get "
        "the same dock) or the staging lane (`dock_id` null) when none is. Draft shipments "
        "only. Requires `Idempotency-Key`."
    ),
    responses=problems(*KEYED, 404),
)
async def put_dock(
    document_id: UUID,
    vehicle_id: UUID,
    body: DockAssignmentIn,
    uow: UowDep,
    idem: IdempotencyDep,
) -> Response:
    out = await DockService.assign(uow, document_id, vehicle_id, body)
    return await idem.respond(uow, out, status_code=200)


@router.delete(
    "/documents/{document_id}/trucks/{vehicle_id}/dock",
    status_code=204,
    summary="Take a shipment's truck off its dock",
    description="Frees the dock; no row is fine. Draft shipments only. Requires `Idempotency-Key`.",
    responses=problems(*KEYED, 404),
)
async def delete_dock(
    document_id: UUID, vehicle_id: UUID, uow: UowDep, idem: IdempotencyDep
) -> Response:
    await DockService.unassign(uow, document_id, vehicle_id)
    return await idem.respond(uow, None, status_code=204)
