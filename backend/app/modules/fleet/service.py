"""Vehicles (backlog F1-F5): the fleet, and the checks shipments run against it."""

from __future__ import annotations

from collections.abc import Iterable
from typing import TYPE_CHECKING, Any
from uuid import UUID

from sqlalchemy.exc import IntegrityError

from app.modules.fleet.models import Vehicle
from app.modules.fleet.repo import VehicleRepo
from app.modules.fleet.schemas import VehicleFilters, VehicleIn, VehicleOut, VehiclePatch
from app.platform.db import UnitOfWork
from app.platform.db_errors import map_integrity_error
from app.platform.errors import Conflict, NotFound, Unprocessable
from app.platform.pagination import Page, PageParams, decode_cursor, encode_cursor

if TYPE_CHECKING:
    from app.modules.identity.schemas import Actor

# Unique constraint -> request field it guards (422 `duplicate`, D15).
_UNIQUE = {"uq_vehicle_tenant_id_plate": "plate"}


def _tenant(uow: UnitOfWork) -> UUID:
    if uow.tenant_id is None:
        msg = "this operation needs a UnitOfWork bound to a tenant"
        raise RuntimeError(msg)
    return uow.tenant_id


async def _flush(uow: UnitOfWork) -> None:
    """Flush inside a savepoint; a duplicate plate becomes 422 `duplicate` at body.plate."""
    try:
        async with uow.session.begin_nested():
            await uow.session.flush()
    except IntegrityError as exc:
        mapped = map_integrity_error(exc, _UNIQUE, None)
        if mapped is None:
            raise
        raise mapped from exc


class VehicleService:
    @staticmethod
    async def list(uow: UnitOfWork, filters: VehicleFilters, page: PageParams) -> Page[VehicleOut]:
        after = decode_cursor(page.cursor) if page.cursor else None
        rows = await VehicleRepo.list_page(uow.session, filters, after, page.limit)
        has_more = len(rows) > page.limit
        rows = rows[: page.limit]
        return Page(
            items=[VehicleOut.model_validate(r) for r in rows],
            next_cursor=encode_cursor(rows[-1].id) if has_more else None,
        )

    @staticmethod
    async def _require(uow: UnitOfWork, vehicle_id: UUID) -> Vehicle:
        row = await VehicleRepo.get(uow.session, vehicle_id)
        if row is None:
            raise NotFound("vehicle")
        return row

    @staticmethod
    async def get(uow: UnitOfWork, vehicle_id: UUID) -> VehicleOut:
        return VehicleOut.model_validate(await VehicleService._require(uow, vehicle_id))

    @staticmethod
    async def create(uow: UnitOfWork, actor: Actor, data: VehicleIn) -> VehicleOut:
        values: dict[str, Any] = data.model_dump()
        row = Vehicle(tenant_id=_tenant(uow), created_by=actor.principal.user_id, **values)
        uow.session.add(row)
        await _flush(uow)
        return VehicleOut.model_validate(row)

    @staticmethod
    async def patch(
        uow: UnitOfWork, _actor: Actor, vehicle_id: UUID, data: VehiclePatch
    ) -> VehicleOut:
        row = await VehicleService._require(uow, vehicle_id)
        for name in data.model_fields_set:
            setattr(row, name, getattr(data, name))
        await _flush(uow)
        await uow.session.refresh(row)
        return VehicleOut.model_validate(row)

    @staticmethod
    async def delete(uow: UnitOfWork, _actor: Actor, vehicle_id: UUID) -> None:
        """Only a vehicle no document line names (`409 vehicle.in_use`: retire it instead)."""
        row = await VehicleService._require(uow, vehicle_id)
        if await VehicleRepo.in_use(uow.session, vehicle_id):
            raise Conflict("vehicle.in_use")
        await uow.session.delete(row)
        await uow.session.flush()

    # ---- used by shipments ---------------------------------------------------------------

    @staticmethod
    async def check_usable(uow: UnitOfWork, vehicle_ids: Iterable[UUID]) -> None:
        """Every id names an active vehicle: unknown -> 404 `not_found` (`vehicle`),
        retired -> 422 `vehicle.inactive` (`detail` = the vehicle id)."""
        wanted = set(vehicle_ids)
        rows = {r.id: r for r in await VehicleRepo.by_ids(uow.session, wanted)}
        for vehicle_id in sorted(wanted):
            row = rows.get(vehicle_id)
            if row is None:
                raise NotFound("vehicle")
            if not row.is_active:
                raise Unprocessable("vehicle.inactive", detail=str(vehicle_id))

    @staticmethod
    async def sole_active(uow: UnitOfWork) -> UUID | None:
        """The id of the tenant's only active vehicle, or None when there are 0 or 2+."""
        ids = await VehicleRepo.active_ids(uow.session, limit=2)
        return ids[0] if len(ids) == 1 else None

    @staticmethod
    async def by_ids(uow: UnitOfWork, vehicle_ids: Iterable[UUID]) -> dict[UUID, VehicleOut]:
        return {
            r.id: VehicleOut.model_validate(r)
            for r in await VehicleRepo.by_ids(uow.session, vehicle_ids)
        }
