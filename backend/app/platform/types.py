from __future__ import annotations

from decimal import Decimal
from typing import Annotated

from pydantic import Field, PlainSerializer

Qty = Annotated[Decimal, Field(max_digits=18, decimal_places=6, gt=0)]
QtyNonNeg = Annotated[Decimal, Field(max_digits=18, decimal_places=6, ge=0)]
# Signed quantity: no bound here; services check `!= 0` where required.
QtySigned = Annotated[Decimal, Field(max_digits=18, decimal_places=6)]
Money = Annotated[Decimal, Field(max_digits=14, decimal_places=2)]
Factor = Qty


def plain_decimal(value: Decimal) -> str:
    """Decimal as a plain string without trailing zeros or exponent ("500.000000" -> "500")."""
    text = format(value.normalize(), "f")
    return "0" if text in {"-0", ""} else text


# Output-only Decimal: NUMERIC(18,6) values read back as "500.000000"; JSON renders "500".
DecimalStr = Annotated[Decimal, PlainSerializer(plain_decimal, return_type=str, when_used="json")]
