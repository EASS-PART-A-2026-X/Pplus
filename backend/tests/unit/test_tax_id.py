from __future__ import annotations

import pytest
from hypothesis import given
from hypothesis import strategies as st

from app.modules.partners.tax_id import is_valid_il_tax_id


def _reference_check_digit(prefix8: str) -> str:
    """Independent reference: check digit that makes the weighted digit sum divisible by 10."""
    total = 0
    for i, ch in enumerate(prefix8):
        d = int(ch)
        p = d * (1 if i % 2 == 0 else 2)
        total += p // 10 + p % 10  # digit sum of the product (== p-9 when p > 9)
    return str((10 - total % 10) % 10)


@given(st.integers(min_value=0, max_value=99_999_999))
def test_generated_valid_ids(n: int) -> None:
    prefix = f"{n:08d}"
    candidate = prefix + _reference_check_digit(prefix)
    if candidate == "000000000":
        assert not is_valid_il_tax_id(candidate)
    else:
        assert is_valid_il_tax_id(candidate)


@given(st.integers(min_value=1, max_value=99_999_999), st.integers(min_value=1, max_value=9))
def test_generated_wrong_check_digit_invalid(n: int, delta: int) -> None:
    prefix = f"{n:08d}"
    good = int(_reference_check_digit(prefix))
    assert not is_valid_il_tax_id(prefix + str((good + delta) % 10))


def test_fixed_valid_cases() -> None:
    # 000000018: weights 1,2,1,2,1,2,1,2,1 -> products 0,0,0,0,0,0,0,2,8 -> sum 10 -> valid
    assert is_valid_il_tax_id("000000018")
    # 123456782: products 1,4,3,8,5,12->3,7,16->7,2 -> 1+4+3+8+5+3+7+7+2 = 40 -> valid
    assert is_valid_il_tax_id("123456782")


@pytest.mark.parametrize(
    "value",
    [
        "123456783",  # wrong check digit (sum 41)
        "12345678",  # 8 digits, not padded
        "1234567890",  # 10 digits
        "12345678a",  # letter
        "abcdefghi",
        "123 56782",  # space inside
        " 123456782",  # leading space
        "123456782 ",  # trailing space
        "123456782\n",  # trailing newline
        "000000000",  # all zero
        "",
        "١٢٣٤٥٦٧٨٢",  # non-ASCII digits
    ],
)
def test_invalid_cases(value: str) -> None:
    assert not is_valid_il_tax_id(value)
