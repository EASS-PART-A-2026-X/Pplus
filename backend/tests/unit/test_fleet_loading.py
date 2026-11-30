"""Truck load arithmetic (backlog F4): pallet spots, whole pallets per line, weight."""

from __future__ import annotations

from decimal import Decimal

import pytest

from app.modules.fleet.loading import LoadLine, loads, pallet_spots, pallets_for, weight_kg
from app.platform.ids import uuid7

D = Decimal


@pytest.mark.parametrize(
    ("length", "width", "spots"),
    [
        ("4.80", "2.36", 8),  # 4 long x 2 side by side (across: 6 x 1)
        ("3.66", "1.92", 6),  # 3 x 2 (across: 4 x 1)
        ("6.51", "2.40", 16),  # across: 8 x 2 beats 5 x 3
        ("1.50", "1.20", 1),
        ("1.00", "0.70", 0),
    ],
)
def test_pallet_spots(length: str, width: str, spots: int) -> None:
    assert pallet_spots(D(length), D(width)) == spots


def test_pallets_for_rounds_up_a_part_pallet() -> None:
    assert pallets_for(D(1000), D(1000)) == 1
    assert pallets_for(D(1001), D(1000)) == 2
    assert pallets_for(D(1), D(1000)) == 1


def test_pallets_for_without_a_pallet_unit_or_quantity() -> None:
    assert pallets_for(D(50), None) == 0
    assert pallets_for(D(50), D(0)) == 0
    assert pallets_for(D(0), D(10)) == 0


def test_weight_kg() -> None:
    assert weight_kg(D(250), D(44)) == D(11)
    assert weight_kg(D(250), None) is None


def test_loads_per_vehicle() -> None:
    truck, van = uuid7(), uuid7()
    known, unknown = uuid7(), uuid7()
    out = loads(
        [
            LoadLine(truck, known, D(2000), D(40), D(1000)),  # 80 kg, 2 pallets
            LoadLine(truck, unknown, D(10), None, D(1000)),  # weight unknown, 1 pallet
            LoadLine(van, known, D(500), D(40), None),  # 20 kg, no pallet unit
        ]
    )
    assert (out[truck].weight_kg, out[truck].pallets) == (D(80), 3)
    assert out[truck].unknown_weight_items == {unknown}
    assert (out[van].weight_kg, out[van].pallets, out[van].unknown_weight_items) == (
        D(20),
        0,
        set(),
    )
