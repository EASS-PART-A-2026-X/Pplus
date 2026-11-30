"""Dock assignments (backlog L1): where each truck of a shipment draft loads."""

from __future__ import annotations

from datetime import date
from typing import Annotated
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field

from app.platform.openapi_examples import examples_for

# A dock id as the warehouse plan spells it (`PlanId`: no `/`, no spaces, 1-64 chars).
DockId = Annotated[str, Field(pattern=r"^[^/\s]{1,64}$")]
MAX_CANDIDATES = 100


class DockAssignmentIn(BaseModel):
    """`dock_id` given: claim exactly that dock. `dock_id` null: the server takes the first
    of `candidates` that is free in the warehouse, or the staging lane (null) if none is."""

    model_config = ConfigDict(extra="forbid", json_schema_extra=examples_for("DockAssignmentIn"))

    location_id: UUID
    dock_id: DockId | None = None
    candidates: Annotated[list[DockId], Field(max_length=MAX_CANDIDATES)] = []


class DockAssignmentOut(BaseModel):
    model_config = ConfigDict(extra="forbid", from_attributes=True)

    document_id: UUID
    vehicle_id: UUID
    location_id: UUID
    dock_id: str | None


class DockRow(BaseModel):
    """One truck of an open shipment draft in a warehouse (`dock_id` null = staging)."""

    model_config = ConfigDict(extra="forbid")

    document_id: UUID
    document_number: str | None
    partner_name: str | None
    document_date: date
    vehicle_id: UUID
    location_id: UUID
    dock_id: str | None


class DockFilters(BaseModel):
    location_id: UUID
