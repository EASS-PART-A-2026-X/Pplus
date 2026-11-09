from __future__ import annotations

from decimal import Decimal

import pytest
from pydantic import TypeAdapter, ValidationError

from app.platform.types import Factor, Money, Qty, QtyNonNeg, QtySigned


def test_qty_accepts_string_decimal() -> None:
    assert TypeAdapter(Qty).validate_python("1.500000") == Decimal("1.5")


@pytest.mark.parametrize("bad", ["0", "-1"])
def test_qty_rejects_zero_and_negative(bad: str) -> None:
    with pytest.raises(ValidationError):
        TypeAdapter(Qty).validate_python(bad)


def test_qty_rejects_more_than_6_places() -> None:
    with pytest.raises(ValidationError):
        TypeAdapter(Qty).validate_python("0.0000001")


def test_qty_rejects_too_many_digits() -> None:
    with pytest.raises(ValidationError):
        TypeAdapter(Qty).validate_python("1" * 13 + ".5")


def test_qty_nonneg_allows_zero_rejects_negative() -> None:
    assert TypeAdapter(QtyNonNeg).validate_python("0") == Decimal(0)
    with pytest.raises(ValidationError):
        TypeAdapter(QtyNonNeg).validate_python("-0.1")


def test_qty_signed_allows_negative_and_zero() -> None:
    assert TypeAdapter(QtySigned).validate_python("-2.5") == Decimal("-2.5")
    assert TypeAdapter(QtySigned).validate_python("0") == Decimal(0)
    with pytest.raises(ValidationError):
        TypeAdapter(QtySigned).validate_python("0.0000001")


def test_factor_behaves_like_qty() -> None:
    assert TypeAdapter(Factor).validate_python("0.25") == Decimal("0.25")
    with pytest.raises(ValidationError):
        TypeAdapter(Factor).validate_python("0")


def test_money_two_places() -> None:
    assert TypeAdapter(Money).validate_python("1.50") == Decimal("1.5")
    with pytest.raises(ValidationError):
        TypeAdapter(Money).validate_python("1.005")
