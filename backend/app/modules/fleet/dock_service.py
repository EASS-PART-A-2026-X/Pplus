"""Dock assignments (backlog L1-L2): which ramp each truck of a shipment draft loads at."""

from __future__ import annotations

from datetime import UTC
from typing import TYPE_CHECKING
from uuid import UUID

from sqlalchemy.exc import IntegrityError

from app.modules.fleet.dock_repo import DockRepo
from app.modules.fleet.dock_schemas import DockAssignmentIn, DockAssignmentOut, DockRow
from app.modules.fleet.docks import DockAssignment
from app.modules.fleet.service import VehicleService
from app.modules.warehouse.service import WarehouseService
from app.platform.db_errors import unique_violation
from app.platform.doc_numbers import display_number
from app.platform.errors import Conflict, NotFound, Unprocessable
from app.platform.ids import uuid7

if TYPE_CHECKING:
    from app.platform.db import UnitOfWork

_DOCK_INDEX = "uq_dock_assignment_dock"


def _tenant(uow: UnitOfWork) -> UUID:
    if uow.tenant_id is None:
        msg = "this operation needs a UnitOfWork bound to a tenant"
        raise RuntimeError(msg)
    return uow.tenant_id


def _taken(location_id: UUID, dock_id: str) -> Conflict:
    return Conflict("dock.taken", extra={"location_id": str(location_id), "dock_id": dock_id})


class DockService:
    @staticmethod
    async def list_for_location(uow: UnitOfWork, location_id: UUID) -> list[DockRow]:
        """Every truck of an open (unposted) shipment in the warehouse; `dock_id` null =
        staging lane."""
        await WarehouseService.dock_ids(uow, location_id)  # 404 / 422 for a non-warehouse
        return [
            DockRow(
                document_id=t.document_id,
                document_number=display_number("shipment", t.number),
                partner_name=t.partner_name,
                document_date=t.occurred_at.astimezone(UTC).date(),
                vehicle_id=t.vehicle_id,
                location_id=t.location_id,
                dock_id=t.dock_id,
            )
            for t in await DockRepo.open_trucks(uow.session, location_id)
        ]

    @staticmethod
    async def _require_draft_shipment(uow: UnitOfWork, document_id: UUID) -> None:
        state = await DockRepo.document_state(uow.session, document_id)
        if state is None:
            raise NotFound("document")
        if state.kind != "shipment":
            raise Unprocessable("document.kind_mismatch", detail=state.kind)
        if state.status != "draft":
            raise Conflict("document.not_draft")

    @staticmethod
    async def assign(
        uow: UnitOfWork, document_id: UUID, vehicle_id: UUID, data: DockAssignmentIn
    ) -> DockAssignmentOut:
        """Put the truck at a dock of the warehouse, or in its staging lane.

        The warehouse row is locked `FOR UPDATE` first, so claims in one warehouse queue up
        and the free-dock pick sees every committed claim. `dock_id` given: exactly that
        dock (409 `dock.taken` when another truck holds it; 422 `dock.unknown` when the
        saved plan has no such dock). `dock_id` null: the first of `candidates` that is free
        (candidates the saved plan does not have are skipped), else staging.
        """
        await DockService._require_draft_shipment(uow, document_id)
        await VehicleService.check_usable(uow, [vehicle_id])
        known = await WarehouseService.dock_ids(uow, data.location_id, lock=True)
        taken = await DockRepo.occupied(uow.session, data.location_id)
        mine = (document_id, vehicle_id)
        if data.dock_id is not None:
            if known is not None and data.dock_id not in known:
                raise Unprocessable("dock.unknown", detail=data.dock_id)
            holder = taken.get(data.dock_id)
            if holder is not None and holder != mine:
                raise _taken(data.location_id, data.dock_id)
            dock_id: str | None = data.dock_id
        else:
            dock_id = next(
                (
                    c
                    for c in data.candidates
                    if (known is None or c in known) and taken.get(c, mine) == mine
                ),
                None,
            )
        row = await DockRepo.get(uow.session, document_id, vehicle_id)
        if row is None:
            row = DockAssignment(
                id=uuid7(),
                tenant_id=_tenant(uow),
                document_id=document_id,
                vehicle_id=vehicle_id,
                location_id=data.location_id,
                dock_id=dock_id,
            )
            uow.session.add(row)
        else:
            row.location_id = data.location_id
            row.dock_id = dock_id
        try:
            async with uow.session.begin_nested():
                await uow.session.flush()
        except IntegrityError as exc:  # pragma: no cover - the warehouse lock rules it out
            if dock_id is not None and unique_violation(exc) == _DOCK_INDEX:
                raise _taken(data.location_id, dock_id) from exc
            raise
        return DockAssignmentOut.model_validate(row)

    @staticmethod
    async def unassign(uow: UnitOfWork, document_id: UUID, vehicle_id: UUID) -> None:
        """Drop the truck's row (no row is fine). Draft shipments only."""
        await DockService._require_draft_shipment(uow, document_id)
        await DockRepo.delete_one(uow.session, document_id, vehicle_id)

    @staticmethod
    async def release(uow: UnitOfWork, document_id: UUID) -> None:
        """Free every dock the document's trucks hold (post, cancel, delete)."""
        await DockRepo.delete_for_document(uow.session, document_id)
