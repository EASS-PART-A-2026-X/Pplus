"""Warehouse map (backlog W1, W3, W7-W9): floor plans keyed by warehouse, rack slots as
locations, slot assignments and the per-location stock read."""

from __future__ import annotations

from collections import Counter
from typing import TYPE_CHECKING, Final
from uuid import UUID

from app.modules.catalog.service import ItemService
from app.modules.ledger.schemas import LocationFilters
from app.modules.ledger.service import LocationService
from app.modules.ledger.types import SlotAddress
from app.modules.warehouse.models import SlotAssignment, WarehouseLayout
from app.modules.warehouse.repo import LayoutRepo
from app.modules.warehouse.schemas import (
    BalanceFilters,
    LayoutOut,
    LayoutPut,
    SlotOut,
    StockBalanceOut,
    WarehouseFloor,
    WarehouseOut,
    WarehousePlan,
)
from app.platform.errors import Conflict, ErrorItem, NotFound, Unprocessable
from app.platform.ids import uuid7
from app.platform.messages import message
from app.platform.pagination import Page

if TYPE_CHECKING:
    from app.modules.identity.schemas import Actor
    from app.modules.ledger.schemas import LocationOut
    from app.platform.db import UnitOfWork

# Plan collections whose `id` must be unique within the plan.
_ID_LISTS: Final = ("zones", "racks", "docks", "fixtures")


def _error(loc: list[str | int], code: str, message_en: str) -> ErrorItem:
    """An `errors[]` item shaped like the request-validation ones (same Hebrew text)."""
    return {
        "loc": loc,
        "code": code,
        "message_he": message("validation.failed")[0],
        "message_en": message_en,
    }


def slot_key(address: SlotAddress) -> str:
    """`rack_id/level/bay`, the admin app's slot key."""
    return f"{address.rack_id}/{address.level}/{address.bay}"


def slot_code(rack_code: str, level: int, bay: int) -> str:
    """The shelf label: rack `A-01`, level 2, bay 3 -> `A-01-2-03`."""
    return f"{rack_code}-{level}-{bay:02d}"


def wanted_slots(plan: WarehouseFloor) -> dict[SlotAddress, str]:
    """Every slot the plan's racks define, with its code."""
    return {
        SlotAddress(r.id, level, bay): slot_code(r.code, level, bay)
        for r in plan.racks
        for level in range(1, r.levels + 1)
        for bay in range(1, r.bays + 1)
    }


def parse_slot_key(key: str) -> SlotAddress | None:
    parts = key.split("/")
    if len(parts) != 3 or not all(parts) or not (parts[1].isdigit() and parts[2].isdigit()):  # noqa: PLR2004
        return None
    return SlotAddress(parts[0], int(parts[1]), int(parts[2]))


def plan_errors(plan: WarehousePlan) -> list[ErrorItem]:
    """Pure checks: unique ids per collection, every `assign` key names a slot of the plan
    (item existence is checked against the catalog by the service)."""
    errors: list[ErrorItem] = []
    for name in _ID_LISTS:
        rows = getattr(plan, name)
        counts = Counter(r.id for r in rows)
        errors.extend(
            _error(["body", "plan", name, i, "id"], "duplicate", f"{name} id {r.id!r} repeats")
            for i, r in enumerate(rows)
            if counts[r.id] > 1
        )
    slots = wanted_slots(plan)
    errors.extend(
        _error(["body", "plan", "assign", key], "unknown", f"no slot {key!r} in the plan")
        for key in plan.assign
        if (address := parse_slot_key(key)) is None or address not in slots
    )
    return errors


def _version_conflict(row: WarehouseLayout | None) -> Conflict:
    return Conflict(
        "version.conflict",
        extra={
            "current_version": 0 if row is None else row.version,
            "changed_by": None if row is None or row.updated_by is None else str(row.updated_by),
            "changed_at": None if row is None else row.updated_at.isoformat(),
        },
    )


def _tenant(uow: UnitOfWork) -> UUID:
    if uow.tenant_id is None:
        msg = "this operation needs a UnitOfWork bound to a tenant"
        raise RuntimeError(msg)
    return uow.tenant_id


def _slot_out(loc: LocationOut) -> SlotOut | None:
    if loc.rack_id is None or loc.level is None or loc.bay is None:
        return None
    address = SlotAddress(loc.rack_id, loc.level, loc.bay)
    return SlotOut(
        key=slot_key(address),
        location_id=loc.id,
        rack_id=loc.rack_id,
        level=loc.level,
        bay=loc.bay,
        code=loc.code or loc.name,
    )


class WarehouseService:
    @staticmethod
    async def list(uow: UnitOfWork) -> Page[WarehouseOut]:
        """Active internal root locations (the default warehouse first) with the version of
        their saved plan (W8)."""
        locations = [
            loc
            for loc in (await LocationService.list(uow)).items
            if loc.kind == "internal" and loc.parent_id is None
        ]
        versions = await LayoutRepo.versions(uow.session, [loc.id for loc in locations])
        return Page(
            items=[
                WarehouseOut(location=loc, layout_version=versions.get(loc.id)) for loc in locations
            ]
        )

    @staticmethod
    async def get_layout(uow: UnitOfWork, location_id: UUID) -> LayoutOut:
        """The saved plan with its slots and assignments; 404 `warehouse_layout` if none."""
        await LocationService.require_warehouse(uow, location_id, for_update=False)
        row = await LayoutRepo.get(uow.session, location_id)
        if row is None:
            raise NotFound("warehouse_layout")
        return await WarehouseService._out(uow, row)

    @staticmethod
    async def dock_ids(
        uow: UnitOfWork, location_id: UUID, *, lock: bool = False
    ) -> set[str] | None:
        """The ids of the warehouse plan's docks, or None when it has no saved plan.

        404 `not_found` / 422 `location.not_warehouse` like the layout routes. `lock` takes the
        warehouse row `FOR UPDATE` (the first lock of `put_layout`'s order), so callers can
        serialise a change that depends on the plan's docks.
        """
        await LocationService.require_warehouse(uow, location_id, for_update=lock)
        row = await LayoutRepo.get(uow.session, location_id)
        return None if row is None else {d.id for d in row.plan.docks}

    @staticmethod
    async def put_layout(
        uow: UnitOfWork, actor: Actor, location_id: UUID, data: LayoutPut
    ) -> LayoutOut:
        """Replace the warehouse's plan (W1) and reconcile its rack slots (W2).

        Lock order: warehouse location -> layout row -> slot locations (id order), the same
        order a posting takes its locations in. `version` 0 creates; a mismatch is 409
        `version.conflict`. Slots of removed racks/levels/bays are retired (409
        `location.not_empty` while one holds stock); `assign` replaces the warehouse's slot
        assignments.
        """
        await LocationService.require_warehouse(uow, location_id, for_update=True)
        session = uow.session
        row = await LayoutRepo.get(session, location_id, for_update=True)
        if data.version != (0 if row is None else row.version):
            raise _version_conflict(row)
        plan = data.plan
        errors = plan_errors(plan)
        known = await ItemService.active_flags(uow, set(plan.assign.values()))
        errors.extend(
            _error(["body", "plan", "assign", key], "unknown", f"no item {item_id}")
            for key, item_id in plan.assign.items()
            if item_id not in known
        )
        if errors:
            raise Unprocessable("validation.failed", errors=errors)

        before = await LocationService.active_slots(uow, location_id)
        slots = await LocationService.sync_slots(uow, location_id, wanted_slots(plan))
        await LayoutRepo.delete_assignments(
            session, sorted(set(before.values()) | set(slots.values()))
        )
        tenant_id = _tenant(uow)
        user_id = actor.principal.user_id
        for key, item_id in sorted(plan.assign.items()):
            address = parse_slot_key(key)
            if address is None:  # pragma: no cover - plan_errors rejected it
                continue
            session.add(
                SlotAssignment(
                    id=uuid7(),
                    tenant_id=tenant_id,
                    location_id=slots[address],
                    item_id=item_id,
                    created_by=user_id,
                )
            )
        floor = WarehouseFloor.model_validate(plan.model_dump(exclude={"assign"}))
        if row is None:
            row = WarehouseLayout(
                id=uuid7(),
                tenant_id=tenant_id,
                location_id=location_id,
                plan=floor,
                version=1,
                created_by=user_id,
                updated_by=user_id,
            )
            session.add(row)
        else:
            row.plan = floor
            row.version += 1
            row.updated_by = user_id
        await session.flush()
        await session.refresh(row)
        return await WarehouseService._out(uow, row)

    @staticmethod
    async def _out(uow: UnitOfWork, row: WarehouseLayout) -> LayoutOut:
        children = await LocationService.list(uow, LocationFilters(parent_id=row.location_id))
        slots = [s for s in (_slot_out(c) for c in children.items) if s is not None]
        slots.sort(key=lambda s: (s.rack_id, s.level, s.bay))
        key_of = {s.location_id: s.key for s in slots}
        assign = {
            key_of[loc]: item
            for loc, item in await LayoutRepo.assignments(uow.session, list(key_of))
        }
        plan = WarehousePlan.model_validate({**row.plan.model_dump(), "assign": assign})
        return LayoutOut(
            location_id=row.location_id,
            version=row.version,
            plan=plan,
            slots=slots,
            updated_at=row.updated_at,
            updated_by=row.updated_by,
        )


class StockService:
    @staticmethod
    async def balances(uow: UnitOfWork, filters: BalanceFilters) -> Page[StockBalanceOut]:
        """Item x location on-hand under a location in one call (W3), base and display."""
        rows = await LocationService.balances(
            uow,
            filters.location_id,
            item_id=filters.item_id,
            include_children=filters.include_children,
        )
        conv = await ItemService.display_converters(uow, {r.item_id for r in rows})
        out: list[StockBalanceOut] = []
        for r in rows:
            uom_code, shown = conv[r.item_id]
            out.append(
                StockBalanceOut(
                    item_id=r.item_id,
                    location_id=r.location_id,
                    on_hand=r.on_hand,
                    display_uom_code=uom_code,
                    on_hand_display=shown(r.on_hand),
                )
            )
        return Page(items=out)
