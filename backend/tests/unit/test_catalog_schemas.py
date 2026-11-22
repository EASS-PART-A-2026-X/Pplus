"""Item schemas (spec 5.2, 6.3; Task 2.4)."""

from __future__ import annotations

from decimal import Decimal
from typing import Any

import pytest
from pydantic import ValidationError

from app.modules.catalog.schemas import ItemIn, ItemPatch, ItemSpec, PriceTier, UnitNodeOut
from app.modules.catalog.units import Rounding
from app.platform.ids import uuid7


def _item(**over: Any) -> ItemIn:
    body: dict[str, Any] = {
        "sku": "A",
        "name_he": "א",
        "category_id": uuid7(),
        "base_uom_code": "unit",
        "display_uom_code": "unit",
        "reorder_point": "0",
    }
    body.update(over)
    return ItemIn.model_validate(body)


def test_item_spec_forbids_extra() -> None:
    with pytest.raises(ValidationError):
        ItemSpec.model_validate({"weight": 1})


def test_item_spec_decimal_from_string() -> None:
    assert ItemSpec.model_validate({"micron": "28"}).micron == Decimal("28")


def test_item_spec_icon_and_color_hex() -> None:
    spec = ItemSpec.model_validate({"icon": "drawstring", "color_hex": "#1A2b3C"})
    assert spec.icon == "drawstring" and spec.color_hex == "#1A2b3C"
    with pytest.raises(ValidationError):
        ItemSpec.model_validate({"icon": "spaceship"})
    with pytest.raises(ValidationError):
        ItemSpec.model_validate({"color_hex": "red"})


def test_item_spec_lists_default_empty() -> None:
    spec = ItemSpec()
    assert spec.standards == [] and spec.compatible_bins_he == [] and spec.search_aliases_he == []


def test_price_tier_to_below_from_rejected() -> None:
    with pytest.raises(ValidationError):
        PriceTier.model_validate(
            {"min_qty": "1", "uom": "carton", "price_from": "10.00", "price_to": "9.99"}
        )


def test_price_tier_open_ended_and_equal_ok() -> None:
    tier = PriceTier.model_validate({"min_qty": "1", "uom": "carton", "price_from": "10.00"})
    assert tier.price_to is None
    PriceTier.model_validate(
        {"min_qty": "1", "uom": "carton", "price_from": "10.00", "price_to": "10.00"}
    )


def test_price_tier_min_qty_must_be_positive() -> None:
    with pytest.raises(ValidationError):
        PriceTier.model_validate({"min_qty": "0", "uom": "carton", "price_from": "1"})


def test_item_in_requires_units_when_display_differs() -> None:
    with pytest.raises(ValidationError) as exc:
        _item(display_uom_code="carton")
    assert exc.value.errors()[0]["loc"] == ("units",)


def test_item_in_defaults() -> None:
    item = _item()
    assert item.spec == ItemSpec() and item.units is None and item.reorder_policy == "manual"
    assert item.safety_stock == 0 and item.lead_time_days == 0 and item.is_active


@pytest.mark.parametrize(
    ("field", "value"),
    [
        ("sku", "bad sku"),
        ("sku", "x" * 65),
        ("barcode", "1234567"),
        ("barcode", "12345678a"),
        ("reorder_point", "-1"),
        ("lead_time_days", -1),
        ("reorder_policy", "auto"),
    ],
)
def test_item_in_field_rules(field: str, value: object) -> None:
    with pytest.raises(ValidationError) as exc:
        _item(**{field: value})
    assert exc.value.errors()[0]["loc"][0] == field


def test_item_patch_needs_version_and_rejects_null_for_required() -> None:
    with pytest.raises(ValidationError):
        ItemPatch.model_validate({"name_en": "x"})
    with pytest.raises(ValidationError):
        ItemPatch.model_validate({"version": 1, "name_he": None})
    patch = ItemPatch.model_validate({"version": 1, "name_en": None, "barcode": None})
    assert patch.model_dump(exclude_unset=True) == {"version": 1, "name_en": None, "barcode": None}


def test_item_patch_forbids_base_uom_and_units() -> None:
    with pytest.raises(ValidationError):
        ItemPatch.model_validate({"version": 1, "base_uom_code": "unit"})
    with pytest.raises(ValidationError):
        ItemPatch.model_validate({"version": 1, "units": []})


def test_decimal_out_renders_plain() -> None:
    node = UnitNodeOut(
        uom_code="carton",
        parent_uom_code="roll",
        factor_to_parent=Decimal("10.000000"),
        factor_to_base=Decimal("250.000000"),
        rounding=Rounding.nearest,
        sort=0,
    )
    dumped = node.model_dump(mode="json")
    assert dumped["factor_to_parent"] == "10" and dumped["factor_to_base"] == "250"
    zero = UnitNodeOut.model_validate({**dumped, "factor_to_base": Decimal("0E-6")})
    assert zero.model_dump(mode="json")["factor_to_base"] == "0"
