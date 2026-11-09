from __future__ import annotations

import re

_NINE_ASCII_DIGITS = re.compile(r"[0-9]{9}")
_MAX_DIGIT = 9


def is_valid_il_tax_id(value: str) -> bool:
    """Israeli tax id (company / sole-trader number) check-digit validation.

    Exactly nine ASCII digits; shorter input is not padded. Weights alternate 1,2,1,2,...;
    a product above nine has nine subtracted; the total must be divisible by ten.
    The all-zero value is rejected.
    """
    if _NINE_ASCII_DIGITS.fullmatch(value) is None or value == "000000000":
        return False
    total = 0
    for i, ch in enumerate(value):
        product = int(ch) * (1 if i % 2 == 0 else 2)
        total += product - _MAX_DIGIT if product > _MAX_DIGIT else product
    return total % 10 == 0
