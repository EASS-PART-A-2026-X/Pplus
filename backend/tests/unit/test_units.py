from __future__ import annotations

import random
from decimal import Decimal

import pytest
from pydantic import ValidationError

from app.modules.catalog.units import (
    Rounding,
    UnitNodeIn,
    UnitTreeError,
    resolve_factors,
    to_base,
    to_display,
)
from app.platform.errors import Unprocessable

D = Decimal


def node(code: str, parent: str | None = None, factor: str | None = None) -> UnitNodeIn:
    return UnitNodeIn(
        uom_code=code,
        parent_uom_code=parent,
        factor_to_parent=D(factor) if factor is not None else None,
    )


def three_level() -> list[UnitNodeIn]:
    return [
        node("unit"),
        node("roll", "unit", "25"),
        node("carton", "roll", "10"),
        node("pallet", "carton", "48"),
    ]


def test_three_level_hierarchy() -> None:
    result = resolve_factors(three_level(), "unit")
    assert result == {
        "unit": D(1),
        "roll": D(25),
        "carton": D(250),
        "pallet": D(12000),
    }


@pytest.mark.parametrize("seed", range(5))
def test_node_order_does_not_matter(seed: int) -> None:
    nodes = three_level()
    random.Random(seed).shuffle(nodes)
    assert resolve_factors(nodes, "unit")["pallet"] == D(12000)


def test_error_is_unprocessable() -> None:
    with pytest.raises(UnitTreeError) as exc:
        resolve_factors([], "unit")
    assert isinstance(exc.value, Unprocessable)
    assert exc.value.status == 422


@pytest.mark.parametrize(
    ("nodes", "base", "code"),
    [
        ([], "unit", "uom.base_missing"),
        ([node("box")], "unit", "uom.base_missing"),
        ([node("unit", "box", "2"), node("box")], "unit", "uom.base_missing"),
        ([node("unit", factor="2")], "unit", "uom.base_missing"),
        ([node("unit"), node("box", None, "2")], "unit", "uom.parent_missing"),
        ([node("unit"), node("box", "unit", None)], "unit", "uom.factor_invalid"),
        ([node("unit"), node("box", "ghost", "2")], "unit", "uom.parent_missing"),
        ([node("unit"), node("box", "box", "2")], "unit", "uom.cycle"),
        (
            [node("unit"), node("a", "b", "2"), node("b", "a", "2")],
            "unit",
            "uom.cycle",
        ),
        ([node("unit"), node("box", "unit", "2"), node("box", "unit", "3")], "unit", "uom.cycle"),
        ([node("unit"), node("unit")], "unit", "uom.cycle"),
    ],
)
def test_resolve_errors(nodes: list[UnitNodeIn], base: str, code: str) -> None:
    with pytest.raises(UnitTreeError) as exc:
        resolve_factors(nodes, base)
    assert exc.value.code == code


@pytest.mark.parametrize("factor", ["0", "-1"])
def test_non_positive_factor_rejected_by_model(factor: str) -> None:
    with pytest.raises(ValidationError):
        node("box", "unit", factor)


def test_non_positive_factor_rejected_by_function() -> None:
    bad = UnitNodeIn.model_construct(
        uom_code="box",
        parent_uom_code="unit",
        factor_to_parent=D(0),
        rounding=Rounding.nearest,
        sort=0,
    )
    with pytest.raises(UnitTreeError) as exc:
        resolve_factors([node("unit"), bad], "unit")
    assert exc.value.code == "uom.factor_invalid"


def test_uom_code_pattern_and_extra_forbidden() -> None:
    with pytest.raises(ValidationError):
        UnitNodeIn(uom_code="Bad-Code")
    with pytest.raises(ValidationError):
        UnitNodeIn.model_validate({"uom_code": "ok", "bogus": 1})


def test_fractional_factor_exact() -> None:
    nodes = [node("unit"), node("third", "unit", "0.333333")]
    assert resolve_factors(nodes, "unit")["third"] == D("0.333333")


def test_to_base_exactness() -> None:
    total = to_base(D("0.1"), D(3)) + to_base(D("0.2"), D(3))
    assert total == D("0.9")


def test_to_base_half_even() -> None:
    assert to_base(D(1), D("0.0000005")) == D("0.000000")
    assert to_base(D(3), D("0.0000005")) == D("0.000002")


@pytest.mark.parametrize(
    ("rounding", "precision", "expected"),
    [
        (Rounding.nearest, 0, D(1)),
        (Rounding.up, 0, D(2)),
        (Rounding.down, 0, D(1)),
        (Rounding.nearest, 2, D("1.04")),
        (Rounding.up, 2, D("1.04")),
        (Rounding.down, 2, D("1.04")),
    ],
)
def test_to_display(rounding: Rounding, precision: int, expected: Decimal) -> None:
    result = to_display(D(260), D(250), precision, rounding)
    assert result == expected
    assert result.as_tuple().exponent == -precision


def test_to_display_precision_zero_is_integral() -> None:
    result = to_display(D(500), D(250), 0, Rounding.nearest)
    assert result == D(2)
    assert str(result) == "2"


def test_cumulative_factor_overflow_is_unit_tree_error() -> None:
    with pytest.raises(UnitTreeError) as exc:
        resolve_factors(_chain(7, "999999999999.999999"), "ua")
    assert exc.value.code == "uom.factor_invalid"


def _chain(length: int, factor: str) -> list[UnitNodeIn]:
    codes = ["ua", "ub", "uc", "ud", "ue", "uf", "ug", "uh", "ui", "uj"]
    out = [node(codes[0])]
    out += [node(codes[i], codes[i - 1], factor) for i in range(1, length + 1)]
    return out


def test_cumulative_factor_rounding_to_zero_rejected() -> None:
    nodes = [node("unit"), node("a", "unit", "0.000001"), node("b", "a", "0.1")]
    with pytest.raises(UnitTreeError) as exc:
        resolve_factors(nodes, "unit")
    assert exc.value.code == "uom.factor_invalid"


def test_largest_valid_factor_accepted() -> None:
    nodes = [node("unit"), node("a", "unit", "999999999999.999999")]
    assert resolve_factors(nodes, "unit")["a"] == D("999999999999.999999")


def test_to_display_guards() -> None:
    for factor, precision in [(D(0), 0), (D(-1), 0), (D(1), -1)]:
        with pytest.raises(UnitTreeError) as exc:
            to_display(D(1), factor, precision, Rounding.nearest)
        assert exc.value.code == "uom.factor_invalid"


@pytest.mark.parametrize(
    ("rounding", "expected"),
    [(Rounding.up, D(-1)), (Rounding.down, D(-2)), (Rounding.nearest, D(-1))],
)
def test_to_display_negative_quantity(rounding: Rounding, expected: Decimal) -> None:
    assert to_display(D(-260), D(250), 0, rounding) == expected


def test_disconnected_cycle_unreachable_from_base() -> None:
    nodes = [node("unit"), node("a", "b", "2"), node("b", "c", "2"), node("c", "a", "2")]
    with pytest.raises(UnitTreeError) as exc:
        resolve_factors(nodes, "unit")
    assert exc.value.code == "uom.cycle"


def test_factor_rounding_up_to_bound_rejected() -> None:
    # 999999.999999 * 1000000.000001 = 999999999999.999999999999 -> rounds to 10^12
    # (the 7-decimal value 999999999999.9999995 is not constructible via Factor).
    nodes = [
        node("unit"),
        node("a", "unit", "999999.999999"),
        node("b", "a", "1000000.000001"),
    ]
    with pytest.raises(UnitTreeError) as exc:
        resolve_factors(nodes, "unit")
    assert exc.value.code == "uom.factor_invalid"


def test_to_base_overflow_rejected() -> None:
    big = D("999999999999.999999")
    with pytest.raises(UnitTreeError) as exc:
        to_base(big, big)
    assert exc.value.code == "uom.factor_invalid"
    assert exc.value.detail is not None
    assert "overflow" in exc.value.detail


def test_to_base_large_valid_product() -> None:
    assert to_base(D("999999.999999"), D("999999")) == D("999998999999.000001")


def test_to_display_large_quotient() -> None:
    result = to_display(D("1e12"), D("0.000001"), 6, Rounding.nearest)
    assert result == D("1e18")
