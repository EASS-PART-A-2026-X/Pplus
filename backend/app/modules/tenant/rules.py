from __future__ import annotations

from decimal import Decimal
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, field_validator

from app.modules.tenant.capabilities import Capability
from app.platform.openapi_examples import examples_for

Requirement = Literal["required", "optional", "hidden"]


class Rules(BaseModel):
    model_config = ConfigDict(extra="forbid")

    allow_negative_stock: bool = False
    count_recount_threshold_pct: Decimal = Decimal("5")
    picking_policy: Literal["fifo", "fefo"] = "fifo"
    reorder_policy: Literal["manual", "computed"] = "manual"
    reservation_window_days: int = 14
    weight_tolerance_pct: Decimal = Decimal("3")
    quote_validity_days: int = 30
    vat_rate: Decimal = Decimal("18")
    ai_min_confidence: Decimal = Decimal("0.7")
    require_approval_before_post: bool = False


class RulesPatch(BaseModel):
    model_config = ConfigDict(
        extra="forbid",
        json_schema_extra=examples_for("RulesPatch"),
    )

    allow_negative_stock: bool | None = None
    count_recount_threshold_pct: Decimal | None = None
    picking_policy: Literal["fifo", "fefo"] | None = None
    reorder_policy: Literal["manual", "computed"] | None = None
    reservation_window_days: int | None = None
    weight_tolerance_pct: Decimal | None = None
    quote_validity_days: int | None = None
    vat_rate: Decimal | None = None
    ai_min_confidence: Decimal | None = None
    require_approval_before_post: bool | None = None

    @field_validator("*", mode="before")
    @classmethod
    def _no_explicit_null(cls, value: Any) -> Any:  # raw input of any type
        # Omitted means "unchanged"; an explicit null has no meaning for these rules.
        if value is None:
            msg = "null is not allowed; omit the field to leave it unchanged"
            raise ValueError(msg)
        return value


def document_requirements(caps: frozenset[Capability]) -> dict[str, dict[str, Requirement]]:
    lot: Requirement = "required" if Capability.lots in caps else "hidden"
    location: Requirement = "required" if Capability.locations in caps else "hidden"
    return {
        "receipt": {"external_ref": "optional", "lot_no": lot, "location": location},
        "shipment": {"lot_no": lot, "location": location},
        "adjustment": {"reason_code": "required", "location": location},
    }
