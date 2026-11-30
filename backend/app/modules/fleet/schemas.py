from __future__ import annotations

from datetime import datetime
from decimal import Decimal
from enum import StrEnum
from typing import Annotated
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, computed_field, field_validator

from app.modules.fleet.loading import pallet_spots
from app.modules.ledger.schemas import DecimalOut
from app.platform.openapi_examples import examples_for

Plate = Annotated[str, Field(pattern=r"^[0-9]{2,3}-[0-9]{2,3}-[0-9]{2,3}$")]
Name = Annotated[str, Field(min_length=1, max_length=100)]
Payload = Annotated[Decimal, Field(gt=0, le=40000, max_digits=10, decimal_places=1)]
Length = Annotated[Decimal, Field(ge=Decimal("1.5"), le=Decimal("13.6"), decimal_places=2)]
Width = Annotated[Decimal, Field(ge=Decimal("1.2"), le=Decimal("2.6"), decimal_places=2)]
Height = Annotated[Decimal, Field(ge=Decimal("1.0"), le=Decimal("3.2"), decimal_places=2)]
Driver = Annotated[str, Field(max_length=100)]


class VehicleKind(StrEnum):
    light = "light"
    medium = "medium"
    heavy = "heavy"


def _reject_null(value: object) -> object:
    if value is None:
        msg = "must not be null"
        raise ValueError(msg)
    return value


class VehicleIn(BaseModel):
    model_config = ConfigDict(
        extra="forbid", str_strip_whitespace=True, json_schema_extra=examples_for("VehicleIn")
    )

    name: Name
    plate: Plate
    kind: VehicleKind
    payload_kg: Payload
    cargo_length_m: Length
    cargo_width_m: Width
    cargo_height_m: Height
    driver_name: Driver | None = None
    is_active: bool = True


class VehiclePatch(BaseModel):
    """Partial update; only `driver_name` may be set to null."""

    model_config = ConfigDict(
        extra="forbid", str_strip_whitespace=True, json_schema_extra=examples_for("VehiclePatch")
    )

    name: Name | None = None
    plate: Plate | None = None
    kind: VehicleKind | None = None
    payload_kg: Payload | None = None
    cargo_length_m: Length | None = None
    cargo_width_m: Width | None = None
    cargo_height_m: Height | None = None
    driver_name: Driver | None = None
    is_active: bool | None = None

    @field_validator(
        "name",
        "plate",
        "kind",
        "payload_kg",
        "cargo_length_m",
        "cargo_width_m",
        "cargo_height_m",
        "is_active",
    )
    @classmethod
    def _not_null(cls, value: object) -> object:
        return _reject_null(value)


class VehicleFilters(BaseModel):
    """Query parameters; shares the query string with `PageParams`, so extras are ignored."""

    is_active: bool | None = None


class VehicleOut(BaseModel):
    model_config = ConfigDict(extra="forbid", from_attributes=True)

    id: UUID
    name: str
    plate: str
    kind: VehicleKind
    payload_kg: DecimalOut
    cargo_length_m: DecimalOut
    cargo_width_m: DecimalOut
    cargo_height_m: DecimalOut
    driver_name: str | None
    is_active: bool
    created_at: datetime
    updated_at: datetime

    @computed_field  # type: ignore[prop-decorator]
    @property
    def pallet_spots(self) -> int:
        """Floor positions for 1.2 x 0.8 m pallets, one layer (backlog F4)."""
        return pallet_spots(Decimal(self.cargo_length_m), Decimal(self.cargo_width_m))
