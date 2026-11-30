"""Load arithmetic for a truck: pure functions, no I/O (backlog F4).

A pallet is a 1.2 x 0.8 m Euro pallet loaded one layer high. A line takes whole pallet spots:
`ceil(qty_base / pallet_factor)` (a part pallet still needs its own spot; two items never
share one). A line whose item has no pallet unit takes no spot. Weight is
`qty_base * net_weight_g / 1000`; an item without `net_weight_g` adds nothing and is counted
as unknown.
"""

from __future__ import annotations

from collections.abc import Iterable
from dataclasses import dataclass, field
from decimal import ROUND_CEILING, Decimal
from typing import Final
from uuid import UUID

PALLET_LONG: Final = Decimal("1.2")
PALLET_SHORT: Final = Decimal("0.8")
_GRAMS_PER_KG: Final = Decimal(1000)


def pallet_spots(length_m: Decimal, width_m: Decimal) -> int:
    """Euro pallets that fit on the floor, in the better of the two orientations."""
    along = int(length_m // PALLET_LONG) * int(width_m // PALLET_SHORT)
    across = int(length_m // PALLET_SHORT) * int(width_m // PALLET_LONG)
    return max(along, across)


def pallets_for(qty_base: Decimal, pallet_factor: Decimal | None) -> int:
    """Whole pallet spots a line needs; 0 when the item has no pallet unit."""
    if pallet_factor is None or pallet_factor <= 0 or qty_base <= 0:
        return 0
    return int((qty_base / pallet_factor).to_integral_value(rounding=ROUND_CEILING))


def weight_kg(qty_base: Decimal, net_weight_g: Decimal | None) -> Decimal | None:
    """The line's weight in kilograms, or None when the item's weight is unknown."""
    if net_weight_g is None:
        return None
    return qty_base * net_weight_g / _GRAMS_PER_KG


@dataclass(frozen=True)
class LoadLine:
    vehicle_id: UUID
    item_id: UUID
    qty_base: Decimal
    net_weight_g: Decimal | None
    pallet_factor: Decimal | None


@dataclass
class VehicleLoad:
    weight_kg: Decimal = Decimal(0)
    pallets: int = 0
    unknown_weight_items: set[UUID] = field(default_factory=set)


def loads(lines: Iterable[LoadLine]) -> dict[UUID, VehicleLoad]:
    """Weight and pallet spots per vehicle."""
    out: dict[UUID, VehicleLoad] = {}
    for ln in lines:
        load = out.setdefault(ln.vehicle_id, VehicleLoad())
        kg = weight_kg(ln.qty_base, ln.net_weight_g)
        if kg is None:
            load.unknown_weight_items.add(ln.item_id)
        else:
            load.weight_kg += kg
        load.pallets += pallets_for(ln.qty_base, ln.pallet_factor)
    return out
