"""Warehouse map schemas (backlog W1, W3, W7-W9): floor plan, layout, per-slot balances.

Geometry is metres on the floor plane (x along the width, z along the depth; a rack's or
fixture's (x, z) is its centre), as `Decimal`, rendered as decimal strings like every other
number of the API. Levels and bays are 1-based.
"""

from __future__ import annotations

from datetime import datetime
from decimal import Decimal
from typing import Annotated, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, PlainSerializer

from app.modules.ledger.schemas import DecimalOut, LocationOut
from app.platform.openapi_examples import examples_for
from app.platform.types import Qty, plain_decimal

Metres = Annotated[
    Decimal,
    Field(ge=-1000, le=1000, max_digits=9, decimal_places=3),
    PlainSerializer(plain_decimal, return_type=str, when_used="json"),
]
Extent = Annotated[
    Decimal,
    Field(gt=0, le=1000, max_digits=9, decimal_places=3),
    PlainSerializer(plain_decimal, return_type=str, when_used="json"),
]
SlotCapacity = Annotated[Qty, PlainSerializer(plain_decimal, return_type=str, when_used="json")]
# Ids are client-chosen strings; no `/` because a slot key is `rack_id/level/bay`.
PlanId = Annotated[str, Field(pattern=r"^[^/\s]{1,64}$")]
Rot = Literal[0, 90, 180, 270]
MAX_BAYS = 14
MAX_LEVELS = 6

_IN = ConfigDict(extra="forbid", str_strip_whitespace=True)


class Zone(BaseModel):
    model_config = _IN

    id: PlanId
    name: Annotated[str, Field(min_length=1, max_length=100)]
    color: Annotated[str, Field(pattern=r"^#[0-9a-fA-F]{6}$")]
    x: Metres
    z: Metres
    w: Extent
    d: Extent


class Rack(BaseModel):
    """A rack (`levels` x `bays` pallet slots) or a floor-stacking area (`kind="floor"`)."""

    model_config = _IN

    id: PlanId
    code: Annotated[str, Field(min_length=1, max_length=32)]
    zone_id: PlanId | None = None
    kind: Literal["rack", "floor"]
    x: Metres
    z: Metres
    rot: Rot
    bays: Annotated[int, Field(ge=1, le=MAX_BAYS)]
    levels: Annotated[int, Field(ge=1, le=MAX_LEVELS)]


class Dock(BaseModel):
    model_config = _IN

    id: PlanId
    label: Annotated[str, Field(max_length=100)]
    x: Metres


class Fixture(BaseModel):
    """Furniture or a landmark (W9). `kind` is an open set (`office`, `pillar`, `sign`, ...)
    so a new kind in the admin app needs no API change; `locked` guards structural ones."""

    model_config = _IN

    id: PlanId
    kind: Annotated[str, Field(pattern=r"^[a-z_]{1,32}$")]
    x: Metres
    z: Metres
    rot: Rot
    label: Annotated[str, Field(max_length=200)] | None = None
    locked: bool = False


class WarehouseFloor(BaseModel):
    """The stored part of a plan (the `warehouse_layout.plan` JSONB): everything but `assign`,
    which lives in `slot_assignment`."""

    model_config = _IN

    width: Extent
    depth: Extent
    zones: list[Zone] = Field(default_factory=list, max_length=200)
    racks: list[Rack] = Field(default_factory=list, max_length=1000)
    docks: list[Dock] = Field(default_factory=list, max_length=100)
    fixtures: list[Fixture] = Field(default_factory=list, max_length=1000)
    slot_capacity: SlotCapacity = Decimal(40)


class WarehousePlan(WarehouseFloor):
    """A floor plan as the admin app edits it. `assign` maps a slot key `rack_id/level/bay`
    to an item: the putaway plan and slot reservations (W7) are the same map."""

    assign: dict[str, UUID] = Field(default_factory=dict)


class LayoutPut(BaseModel):
    """Replace a warehouse's plan. `version` is the version read (0 creates the first one)."""

    model_config = ConfigDict(
        extra="forbid", str_strip_whitespace=True, json_schema_extra=examples_for("LayoutPut")
    )

    version: Annotated[int, Field(ge=0)]
    plan: WarehousePlan


_OUT = ConfigDict(extra="forbid", from_attributes=True)


class SlotOut(BaseModel):
    """A rack slot and the `internal` location that holds its stock (W2)."""

    model_config = _OUT

    key: str
    location_id: UUID
    rack_id: str
    level: int
    bay: int
    code: str


class LayoutOut(BaseModel):
    model_config = _OUT

    location_id: UUID
    version: int
    plan: WarehousePlan
    slots: list[SlotOut]
    updated_at: datetime
    updated_by: UUID | None


class WarehouseOut(BaseModel):
    """A warehouse (an active internal root location, W8) and its saved plan's version."""

    model_config = _OUT

    location: LocationOut
    layout_version: int | None


class BalanceFilters(BaseModel):
    """`GET /stock/balances` query."""

    location_id: UUID
    item_id: UUID | None = None
    include_children: bool = True


class StockBalanceOut(BaseModel):
    """On-hand of one item at one location (lots summed), in base and display units."""

    model_config = _OUT

    item_id: UUID
    location_id: UUID
    on_hand: DecimalOut
    display_uom_code: str
    on_hand_display: DecimalOut
