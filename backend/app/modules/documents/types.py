from __future__ import annotations

from dataclasses import dataclass
from decimal import Decimal
from typing import Literal
from uuid import UUID

# Defined by the ledger (which reads the moves); re-exported for the planner (D11).
from app.modules.ledger.types import OriginalMove

__all__ = [
    "DocKind",
    "DocStatus",
    "OriginalMove",
    "PlanDocument",
    "PlanLine",
    "PostableDoc",
]

DocKind = Literal["receipt", "shipment", "adjustment"]
DocStatus = Literal["draft", "approved", "posted", "cancelled"]


@dataclass(frozen=True)
class PlanLine:
    id: UUID
    item_id: UUID
    qty: Decimal
    uom_code: str
    factor_to_base: Decimal


@dataclass(frozen=True)
class PlanDocument:
    id: UUID
    kind: DocKind
    source: str
    reason_code: str | None
    lines: tuple[PlanLine, ...]
    original_moves: tuple[OriginalMove, ...] = ()


@dataclass(frozen=True)
class PostableDoc:
    id: UUID
    kind: DocKind
    status: DocStatus
    version: int
    line_count: int
    inactive_item_ids: tuple[UUID, ...]
    source: str
