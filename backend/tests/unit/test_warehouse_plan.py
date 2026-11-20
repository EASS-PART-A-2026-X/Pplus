"""Warehouse plan rules (backlog W1, W2, W7, W9): pure validation and slot derivation."""

from __future__ import annotations

from decimal import Decimal
from typing import Any

import pytest
from pydantic import ValidationError

from app.modules.ledger.types import SlotAddress
from app.modules.warehouse.schemas import LayoutPut, WarehouseFloor, WarehousePlan
from app.modules.warehouse.service import (
    parse_slot_key,
    plan_errors,
    slot_code,
    slot_key,
    wanted_slots,
)
from app.platform.openapi_examples import examples_for

ITEM = "0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a60"


def _rack(**over: Any) -> dict[str, Any]:
    rack = {
        "id": "a-01",
        "code": "A-01",
        "kind": "rack",
        "x": "5",
        "z": "5",
        "rot": 0,
        "bays": 2,
        "levels": 2,
    }
    rack.update(over)
    return rack


def _plan(**over: Any) -> WarehousePlan:
    data: dict[str, Any] = {"width": "40", "depth": "24", "racks": [_rack()]}
    data.update(over)
    return WarehousePlan.model_validate(data)


def test_layout_put_example_validates() -> None:
    for example in examples_for("LayoutPut")["examples"]:
        put = LayoutPut.model_validate(example)
        assert plan_errors(put.plan) == []
        assert put.plan.fixtures[0].locked is True


def test_defaults_and_decimal_json() -> None:
    plan = _plan()
    assert plan.slot_capacity == Decimal(40)
    assert plan.fixtures == [] and plan.assign == {}
    dumped = plan.model_dump(mode="json")
    assert dumped["width"] == "40" and dumped["racks"][0]["x"] == "5"
    assert dumped["slot_capacity"] == "40"


def test_numbers_are_accepted_and_kept_exact() -> None:
    plan = _plan(width=40.5, racks=[_rack(x=8.25)])
    assert plan.width == Decimal("40.5") and plan.racks[0].x == Decimal("8.25")


@pytest.mark.parametrize(
    "rack",
    [
        _rack(bays=0),
        _rack(bays=15),
        _rack(levels=7),
        _rack(rot=45),
        _rack(kind="shelf"),
        _rack(id="a/1"),
        _rack(extra=1),
    ],
)
def test_invalid_racks_are_rejected(rack: dict[str, Any]) -> None:
    with pytest.raises(ValidationError):
        _plan(racks=[rack])


def test_fixture_kind_is_open_but_shaped() -> None:
    f = {"id": "f", "kind": "forklift_bay", "x": "1", "z": "1", "rot": 270}
    assert _plan(fixtures=[f]).fixtures[0].locked is False
    with pytest.raises(ValidationError):
        _plan(fixtures=[{**f, "kind": "Big Thing"}])


def test_wanted_slots_and_codes() -> None:
    slots = wanted_slots(_plan())
    assert len(slots) == 4
    assert slots[SlotAddress("a-01", 2, 1)] == "A-01-2-01"
    assert slot_code("B-7", 1, 12) == "B-7-1-12"


@pytest.mark.parametrize(
    ("key", "parsed"),
    [
        ("a-01/1/2", SlotAddress("a-01", 1, 2)),
        ("a-01/1", None),
        ("a-01/x/2", None),
        ("/1/2", None),
        ("a/1/2/3", None),
    ],
)
def test_parse_slot_key(key: str, parsed: SlotAddress | None) -> None:
    assert parse_slot_key(key) == parsed
    if parsed is not None:
        assert slot_key(parsed) == key


def test_duplicate_ids_are_reported_per_row() -> None:
    plan = _plan(racks=[_rack(), _rack(code="A-02")])
    errors = plan_errors(plan)
    assert [e["loc"] for e in errors] == [
        ["body", "plan", "racks", 0, "id"],
        ["body", "plan", "racks", 1, "id"],
    ]
    assert {e["code"] for e in errors} == {"duplicate"}


def test_assign_keys_must_name_a_slot() -> None:
    plan = _plan(assign={"a-01/1/1": ITEM, "a-01/3/1": ITEM, "zz/1/1": ITEM, "bad": ITEM})
    errors = plan_errors(plan)
    assert [e["loc"][-1] for e in errors] == ["a-01/3/1", "zz/1/1", "bad"]
    assert {e["code"] for e in errors} == {"unknown"}


def test_stored_floor_has_no_assign() -> None:
    with pytest.raises(ValidationError):
        WarehouseFloor.model_validate({"width": "1", "depth": "1", "assign": {}})
