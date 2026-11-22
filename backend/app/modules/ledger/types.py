from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass
from datetime import datetime
from decimal import Decimal
from typing import NamedTuple
from uuid import UUID

# stock_balance.lot_id is part of the primary key, so "no lot" is a fixed sentinel, not NULL.
SENTINEL_LOT = UUID("00000000-0000-0000-0000-000000000000")


@dataclass(frozen=True)
class LocationIndex:
    """The tenant's well-known locations, resolved once per posting."""

    default_internal: UUID
    supplier: UUID
    customer: UUID
    adjustment: UUID
    kind_of: Mapping[UUID, str]


@dataclass(frozen=True)
class MovePlan:
    line_id: UUID
    item_id: UUID
    qty_base: Decimal
    qty_display: Decimal
    uom_code: str
    uom_factor_snapshot: Decimal
    location_from_id: UUID
    location_to_id: UUID
    reason_code: str | None
    reverses_move_id: UUID | None = None
    lot_id: UUID | None = None


@dataclass(frozen=True)
class OriginalMove:
    """A posted move as a reversal mirrors it (D11)."""

    id: UUID
    line_id: UUID
    item_id: UUID
    qty_base: Decimal
    qty_display: Decimal
    uom_code: str
    uom_factor_snapshot: Decimal
    location_from_id: UUID
    location_to_id: UUID
    reason_code: str | None


class BalanceKey(NamedTuple):
    tenant_id: UUID
    item_id: UUID
    location_id: UUID
    lot_id: UUID


@dataclass(frozen=True)
class StatRow:
    item_id: UUID
    available: Decimal
    low_since: datetime | None


@dataclass(frozen=True)
class PostResult:
    document_id: UUID
    number: int
    move_ids: list[UUID]


class SlotAddress(NamedTuple):
    """A rack slot inside one warehouse (backlog W2): the layout's rack id, level, bay."""

    rack_id: str
    level: int
    bay: int


@dataclass(frozen=True)
class BalanceRow:
    """On-hand of one item at one location, lots summed (base units)."""

    item_id: UUID
    location_id: UUID
    on_hand: Decimal
