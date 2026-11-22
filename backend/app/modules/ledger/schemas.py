from __future__ import annotations

from datetime import datetime
from typing import Annotated, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, field_validator

from app.platform.openapi_examples import examples_for
from app.platform.types import DecimalStr

# Kept as the module-level name other schemas import (Task 4.8); one implementation.
DecimalOut = DecimalStr


class LocationOut(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True, from_attributes=True)

    id: UUID
    parent_id: UUID | None
    kind: str
    name: str
    is_default: bool
    is_system: bool
    code: str | None
    is_active: bool
    retired_at: datetime | None
    # A rack slot (backlog W2): its rack's id in the warehouse layout, level and bay
    # (1-based); all null on other locations.
    rack_id: str | None
    level: int | None
    bay: int | None


_LocName = Annotated[str, Field(min_length=1, max_length=200)]
_LocCode = Annotated[str, Field(min_length=1, max_length=64)]


class LocationIn(BaseModel):
    """A new internal location: a warehouse when `parent_id` is null, else an area inside an
    active internal location. Rack slots are created by the warehouse layout, not here."""

    model_config = ConfigDict(
        extra="forbid", str_strip_whitespace=True, json_schema_extra=examples_for("LocationIn")
    )

    name: _LocName
    parent_id: UUID | None = None
    code: _LocCode | None = None


class LocationPatch(BaseModel):
    """Rename, recode, retire (`is_active=false`) or reactivate. Null is valid only for
    `code`."""

    model_config = ConfigDict(
        extra="forbid", str_strip_whitespace=True, json_schema_extra=examples_for("LocationPatch")
    )

    name: _LocName | None = None
    code: _LocCode | None = None
    is_active: bool | None = None

    @field_validator("name", "is_active")
    @classmethod
    def _not_null(cls, value: object) -> object:
        if value is None:
            msg = "must not be null"
            raise ValueError(msg)
        return value


class LocationFilters(BaseModel):
    """`GET /locations` query; retired locations are hidden unless asked for."""

    parent_id: UUID | None = None
    include_retired: bool = False


class DriftRow(BaseModel):
    """One balance where the ledger and `stock_balance` disagree (spec §5.5, §7.4)."""

    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True, from_attributes=True)

    item_id: UUID
    location_id: UUID
    lot_id: UUID
    ledger_on_hand: DecimalOut
    balance_on_hand: DecimalOut


class BalanceCheckOut(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True, from_attributes=True)

    id: UUID
    run_at: datetime
    drift: list[DriftRow]
    drift_count: int
    triggered_by: Literal["manual", "scheduled"] | None


class StockMoveOut(BaseModel):
    """One ledger entry as posted: `uom_code`, `qty_display` and `uom_factor_snapshot` are the
    stored values, never recomputed from the item's current units (spec §8.3 test 8)."""

    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True, from_attributes=True)

    id: UUID
    item_id: UUID
    qty_base: DecimalOut
    uom_code: str
    uom_factor_snapshot: DecimalOut
    qty_display: DecimalOut
    location_from_id: UUID
    location_to_id: UUID
    lot_id: UUID | None
    reason_code: str | None
    document_id: UUID
    document_kind: str
    document_number: str | None
    line_id: UUID
    user_id: UUID
    occurred_at: datetime
    reverses_move_id: UUID | None


class MoveFilters(BaseModel):
    """`GET /moves` query; shares the query string with `PageParams`, so extras are ignored."""

    item_id: UUID | None = None
    document_id: UUID | None = None
    document_kind: Literal["receipt", "shipment", "adjustment", "transfer"] | None = None
    user_id: UUID | None = None
    location_id: UUID | None = None  # matches the from or the to location
    occurred_from: datetime | None = None
    occurred_to: datetime | None = None


class LocationQtyOut(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True, from_attributes=True)

    location_id: UUID
    name: str
    on_hand: DecimalOut
    on_hand_display: DecimalOut


class AvailabilityOut(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True, from_attributes=True)

    item_id: UUID
    base_uom_code: str
    display_uom_code: str
    on_hand: DecimalOut
    reserved: DecimalOut
    available: DecimalOut
    on_hand_display: DecimalOut
    reserved_display: DecimalOut
    available_display: DecimalOut
    locations: list[LocationQtyOut]


class ExplainRow(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True, from_attributes=True)

    label_he: str
    qty_base: DecimalOut
    qty_display: DecimalOut


class ExplainNumber(BaseModel):
    """Why the available figure is what it is (spec 6.3); `reservations` is empty in EX1."""

    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True, from_attributes=True)

    available: DecimalOut
    available_display: DecimalOut
    arithmetic: list[ExplainRow]
    reservations: list[dict[str, str]]
    last_moves: list[StockMoveOut]
