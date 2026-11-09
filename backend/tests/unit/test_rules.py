from __future__ import annotations

from datetime import time
from decimal import Decimal
from typing import Any

import pytest
from pydantic import ValidationError

from app.modules.tenant.capabilities import C
from app.modules.tenant.rules import Rules, RulesPatch, document_requirements
from app.modules.tenant.schemas import BusinessHours, Override, Terminology, TimeRange
from app.platform.messages import DEFAULT_TERMINOLOGY


def test_rules_defaults_match_spec() -> None:
    r = Rules()
    assert r.vat_rate == Decimal("18")
    assert r.reservation_window_days == 14
    assert r.allow_negative_stock is False
    assert r.count_recount_threshold_pct == Decimal("5")
    assert r.picking_policy == "fifo"
    assert r.reorder_policy == "manual"
    assert r.weight_tolerance_pct == Decimal("3")
    assert r.quote_validity_days == 30
    assert r.ai_min_confidence == Decimal("0.7")
    assert r.require_approval_before_post is False


def test_rules_forbid_extra() -> None:
    bad: dict[str, Any] = {"foo": 1}
    with pytest.raises(ValidationError):
        Rules(**bad)
    with pytest.raises(ValidationError):
        RulesPatch(**bad)


def test_rules_decimal_from_string() -> None:
    values: dict[str, Any] = {"weight_tolerance_pct": "2.5"}
    assert Rules(**values).weight_tolerance_pct == Decimal("2.5")


def test_rules_patch_all_optional() -> None:
    assert RulesPatch().model_dump(exclude_none=True) == {}
    assert RulesPatch(picking_policy="fefo").picking_policy == "fefo"


def test_document_requirements_lots_off_hides_lot() -> None:
    req = document_requirements(frozenset({C.multi_uom}))
    assert req["receipt"]["lot_no"] == "hidden"
    assert req["shipment"]["lot_no"] == "hidden"
    assert req["receipt"]["location"] == "hidden"
    assert req["receipt"]["external_ref"] == "optional"
    assert req["adjustment"]["reason_code"] == "required"


def test_document_requirements_lots_and_locations_on() -> None:
    req = document_requirements(frozenset({C.lots, C.locations}))
    assert req["receipt"]["lot_no"] == "required"
    assert req["shipment"]["lot_no"] == "required"
    assert req["shipment"]["location"] == "required"
    assert set(req) == {"receipt", "shipment", "adjustment"}


def test_business_hours_defaults() -> None:
    bh = BusinessHours()
    assert bh.timezone == "Asia/Jerusalem"
    assert set(bh.week) == {"sun", "mon", "tue", "wed", "thu"}
    assert bh.week["sun"] == [TimeRange(start=time(8), end=time(17))]
    assert bh.holidays == []
    assert bh.override is None
    assert BusinessHours().week is not bh.week


def test_time_range_requires_start_before_end() -> None:
    with pytest.raises(ValidationError):
        TimeRange(start=time(9), end=time(9))


def test_override_defaults() -> None:
    o = Override(active=True)
    assert o.back_on is None
    assert o.reason is None


def test_terminology_default_roundtrip() -> None:
    t = Terminology(DEFAULT_TERMINOLOGY)
    assert t.root["item"] == DEFAULT_TERMINOLOGY["item"]
    assert len(t.root) == 7
