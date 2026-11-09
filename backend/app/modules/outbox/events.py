"""Outbox event payloads (spec §5.6). Only the five EX1 events exist.

Payload fields are added by the phase that first emits each event; `schema_version`
is bumped on any incompatible payload change.
"""

from __future__ import annotations

from datetime import datetime
from typing import ClassVar
from uuid import UUID

from pydantic import BaseModel, ConfigDict

from app.platform.types import DecimalStr


class OutboxEvent(BaseModel):
    """Base payload; subclasses set `event_type` (and `schema_version` when it changes)."""

    model_config = ConfigDict(extra="forbid", frozen=True)

    event_type: ClassVar[str]
    schema_version: ClassVar[int] = 1


class DocumentPosted(OutboxEvent):
    event_type: ClassVar[str] = "document.posted"

    document_id: UUID
    kind: str
    number: int
    item_ids: list[UUID]
    occurred_at: datetime


class DocumentReversed(OutboxEvent):
    event_type: ClassVar[str] = "document.reversed"

    document_id: UUID
    reversal_document_id: UUID
    kind: str


class ItemLowStock(OutboxEvent):
    """Available stock fell below the reorder point (base units, D14)."""

    event_type: ClassVar[str] = "item.low_stock"

    item_id: UUID
    available: DecimalStr
    reorder_point: DecimalStr


class ItemUpdated(OutboxEvent):
    event_type: ClassVar[str] = "item.updated"

    item_id: UUID
    fields: list[str]


class BalanceDrift(OutboxEvent):
    event_type: ClassVar[str] = "balance.drift"

    check_id: UUID
    drift_count: int
