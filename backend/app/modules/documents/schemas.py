"""Adjustment-reason (spec 6.6) and document (spec 5.4, 6.5) schemas."""

from __future__ import annotations

from datetime import datetime
from decimal import Decimal
from typing import Annotated, Literal
from uuid import UUID

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, field_validator, model_validator

from app.modules.catalog.schemas import UomCode
from app.modules.documents.types import DocKind, DocStatus
from app.modules.ledger.schemas import DecimalOut
from app.platform.openapi_examples import examples_for
from app.platform.types import Qty, QtyNonNeg, QtySigned

ReasonCode = Annotated[str, Field(pattern=r"^[a-z_]{1,32}$")]
_Name = Annotated[str, Field(min_length=1, max_length=200)]
_OptName = Annotated[str, Field(max_length=200)]


def _reject_null(value: object) -> object:
    if value is None:
        msg = "must not be null"
        raise ValueError(msg)
    return value


class AdjustmentReasonIn(BaseModel):
    model_config = ConfigDict(
        extra="forbid",
        str_strip_whitespace=True,
        json_schema_extra=examples_for("AdjustmentReasonIn"),
    )

    code: ReasonCode
    name_he: _Name
    name_en: _OptName | None = None
    requires_note: bool = False
    sort: int = 0


class AdjustmentReasonPatch(BaseModel):
    """No `code` (it is the identity). An explicit null is only valid for `name_en`."""

    model_config = ConfigDict(
        extra="forbid",
        str_strip_whitespace=True,
        json_schema_extra=examples_for("AdjustmentReasonPatch"),
    )

    name_he: _Name | None = None
    name_en: _OptName | None = None
    requires_note: bool | None = None
    is_active: bool | None = None
    sort: int | None = None

    @field_validator("name_he", "requires_note", "is_active", "sort")
    @classmethod
    def _not_null(cls, value: object) -> object:
        return _reject_null(value)


class AdjustmentReasonOut(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True, from_attributes=True)

    code: str
    name_he: str
    name_en: str | None
    requires_note: bool
    is_active: bool
    sort: int


# --------------------------------------------------------------------------------------
# Documents (spec 5.4, 6.5)
# --------------------------------------------------------------------------------------

_LineNote = Annotated[str, Field(max_length=500)]
_ExternalRef = Annotated[str, Field(min_length=1, max_length=64)]
_Notes = Annotated[str, Field(max_length=2000)]
_MAX_LINES = 500


class LineIn(BaseModel):
    """A receipt/shipment line; `qty` in `uom_code` (> 0). A receipt line may name its
    putaway slot (`location_to_id`), a shipment line its pick slot (`location_from_id`);
    without one the default location is used (backlog W4). A shipment line may name the
    truck that carries it (`vehicle_id`, backlog F2); when the fleet has exactly one active
    vehicle, a shipment line without one gets it."""

    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    item_id: UUID
    qty: Qty
    uom_code: UomCode
    expected_qty: QtyNonNeg | None = None
    weight_kg: QtyNonNeg | None = None
    note: _LineNote | None = None
    location_from_id: UUID | None = None
    location_to_id: UUID | None = None
    vehicle_id: UUID | None = None


class TransferLineIn(BaseModel):
    """A transfer line: `qty` (> 0) in `uom_code` moves from one internal location to
    another (backlog W4)."""

    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    item_id: UUID
    qty: Qty
    uom_code: UomCode
    location_from_id: UUID
    location_to_id: UUID
    note: _LineNote | None = None

    @model_validator(mode="after")
    def _distinct(self) -> TransferLineIn:
        if self.location_from_id == self.location_to_id:
            msg = "location_to_id must differ from location_from_id"
            raise ValueError(msg)
        return self


class AdjustmentLineIn(BaseModel):
    """An adjustment line: signed `qty` (≠ 0); negative takes stock out."""

    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    item_id: UUID
    qty: QtySigned
    uom_code: UomCode
    note: _LineNote | None = None

    @field_validator("qty")
    @classmethod
    def _non_zero(cls, value: Decimal) -> Decimal:
        if value == 0:
            msg = "qty must not be 0"
            raise ValueError(msg)
        return value


class PatchLineIn(BaseModel):
    """A line in `DocumentPatch.lines`: signed `qty`; the service checks it per kind
    (receipt/shipment `> 0`, adjustment `≠ 0`; `expected_qty`/`weight_kg` not on adjustments)."""

    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    item_id: UUID
    qty: QtySigned
    uom_code: UomCode
    expected_qty: QtyNonNeg | None = None
    weight_kg: QtyNonNeg | None = None
    note: _LineNote | None = None
    location_from_id: UUID | None = None
    location_to_id: UUID | None = None
    vehicle_id: UUID | None = None


class _DocumentIn(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    occurred_at: AwareDatetime | None = None
    notes: _Notes | None = None


class ReceiptIn(_DocumentIn):
    model_config = ConfigDict(json_schema_extra=examples_for("ReceiptIn"))

    supplier_id: UUID
    external_ref: _ExternalRef | None = None
    lines: list[LineIn] = Field(default_factory=list, max_length=_MAX_LINES)


class ShipmentIn(_DocumentIn):
    model_config = ConfigDict(json_schema_extra=examples_for("ShipmentIn"))

    customer_id: UUID
    external_ref: _ExternalRef | None = None
    lines: list[LineIn] = Field(default_factory=list, max_length=_MAX_LINES)


class AdjustmentIn(_DocumentIn):
    model_config = ConfigDict(json_schema_extra=examples_for("AdjustmentIn"))

    reason_code: ReasonCode
    lines: list[AdjustmentLineIn] = Field(default_factory=list, max_length=_MAX_LINES)


class TransferIn(_DocumentIn):
    model_config = ConfigDict(json_schema_extra=examples_for("TransferIn"))

    lines: list[TransferLineIn] = Field(default_factory=list, max_length=_MAX_LINES)


DocumentIn = ReceiptIn | ShipmentIn | AdjustmentIn | TransferIn


class DocumentPatch(BaseModel):
    """Partial header update plus optional full line replacement, guarded by `version`.

    `partner_id` is the supplier (receipt) or customer (shipment); `external_ref` is not
    valid on adjustments and `reason_code` only on adjustments (service checks).
    """

    model_config = ConfigDict(
        extra="forbid", str_strip_whitespace=True, json_schema_extra=examples_for("DocumentPatch")
    )

    version: int
    partner_id: UUID | None = None
    external_ref: _ExternalRef | None = None
    occurred_at: AwareDatetime | None = None
    notes: _Notes | None = None
    reason_code: ReasonCode | None = None
    lines: list[PatchLineIn] | None = Field(None, max_length=_MAX_LINES)

    @field_validator("partner_id", "occurred_at", "reason_code", "lines")
    @classmethod
    def _not_null(cls, value: object) -> object:
        return _reject_null(value)


class VersionIn(BaseModel):
    """Body of the approve / post / cancel commands."""

    model_config = ConfigDict(extra="forbid", json_schema_extra=examples_for("VersionIn"))

    version: int


class DocumentFilters(BaseModel):
    """Query parameters; shares the query string with `PageParams`, so extras are ignored."""

    kind: DocKind | None = None
    status: DocStatus | None = None
    partner_id: UUID | None = None
    item_id: UUID | None = None
    occurred_from: AwareDatetime | None = None
    occurred_to: AwareDatetime | None = None


_OUT = ConfigDict(extra="forbid", str_strip_whitespace=True, from_attributes=True)


class StockMoveOut(BaseModel):
    model_config = _OUT

    id: UUID
    item_id: UUID
    document_id: UUID
    document_kind: DocKind
    document_number: str | None
    line_id: UUID
    qty_base: DecimalOut
    qty_display: DecimalOut
    uom_code: str
    uom_factor_snapshot: DecimalOut
    location_from_id: UUID
    location_to_id: UUID
    reason_code: str | None
    user_id: UUID
    occurred_at: datetime
    reverses_move_id: UUID | None


class LineOut(BaseModel):
    model_config = _OUT

    id: UUID
    line_no: int
    item_id: UUID
    qty: DecimalOut
    uom_code: str
    uom_factor_snapshot: DecimalOut | None
    qty_base: DecimalOut | None
    expected_qty_base: DecimalOut | None
    weight_kg: DecimalOut | None
    note: str | None
    location_from_id: UUID | None
    location_to_id: UUID | None
    vehicle_id: UUID | None
    moves: list[StockMoveOut]


class _DocumentOutBase(BaseModel):
    model_config = _OUT

    id: UUID
    number: int | None
    display_number: str | None
    status: DocStatus
    external_ref: str | None
    occurred_at: datetime
    notes: str | None
    source: str
    ref_document_id: UUID | None
    reversed_by_document_id: UUID | None
    posted_at: datetime | None
    posted_by: UUID | None
    cancelled_at: datetime | None
    version: int
    created_at: datetime
    updated_at: datetime
    lines: list[LineOut]


class ReceiptOut(_DocumentOutBase):
    kind: Literal["receipt"]
    supplier_id: UUID


class ShipmentOut(_DocumentOutBase):
    kind: Literal["shipment"]
    customer_id: UUID


class AdjustmentOut(_DocumentOutBase):
    kind: Literal["adjustment"]
    reason_code: str


class TransferOut(_DocumentOutBase):
    kind: Literal["transfer"]


DocumentOutT = ReceiptOut | ShipmentOut | AdjustmentOut | TransferOut
DocumentOut = Annotated[DocumentOutT, Field(discriminator="kind")]


class DocumentSummaryOut(BaseModel):
    model_config = _OUT

    id: UUID
    kind: DocKind
    status: DocStatus
    number: int | None
    display_number: str | None
    partner_id: UUID | None
    external_ref: str | None
    occurred_at: datetime
    line_count: int
    version: int
