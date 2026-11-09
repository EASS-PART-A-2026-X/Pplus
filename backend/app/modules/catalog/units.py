from __future__ import annotations

from decimal import (
    ROUND_CEILING,
    ROUND_FLOOR,
    ROUND_HALF_EVEN,
    Context,
    Decimal,
    InvalidOperation,
)
from enum import StrEnum

from pydantic import BaseModel, ConfigDict, Field

from app.platform.errors import Unprocessable
from app.platform.types import Factor

_SIX_PLACES = Decimal("0.000001")
_CTX = Context(prec=60, rounding=ROUND_HALF_EVEN)
_MAX_FACTOR = Decimal(10) ** 12


class Rounding(StrEnum):
    nearest = "nearest"
    up = "up"
    down = "down"


_MODES = {
    Rounding.nearest: ROUND_HALF_EVEN,
    Rounding.up: ROUND_CEILING,
    Rounding.down: ROUND_FLOOR,
}

_DISPLAY_CTX = {r: Context(prec=60, rounding=m) for r, m in _MODES.items()}


class UnitNodeIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    uom_code: str = Field(pattern=r"^[a-z_]{1,16}$")
    parent_uom_code: str | None = None
    factor_to_parent: Factor | None = None
    rounding: Rounding = Rounding.nearest
    sort: int = 0


class UnitTreeError(Unprocessable):
    """Invalid unit hierarchy; `code` is one of the `uom.*` codes."""


def _fail(code: str, detail: str) -> UnitTreeError:
    return UnitTreeError(code, detail=detail)


def _validate_local(nodes: list[UnitNodeIn], by_code: dict[str, UnitNodeIn], base: str) -> None:
    for n in nodes:
        if n.uom_code == base:
            continue
        if n.parent_uom_code is None:
            raise _fail("uom.parent_missing", f"{n.uom_code} has no parent")
        if n.parent_uom_code not in by_code:
            raise _fail("uom.parent_missing", f"parent {n.parent_uom_code} not in hierarchy")
        if n.factor_to_parent is None or n.factor_to_parent <= 0:
            raise _fail("uom.factor_invalid", f"{n.uom_code} needs a factor > 0")


def _finalise(code: str, exact: Decimal) -> Decimal:
    """Quantise a cumulative factor; it must fit NUMERIC(18,6) and stay > 0."""
    try:
        factor = _CTX.quantize(exact, _SIX_PLACES)
    except InvalidOperation as exc:
        raise _fail("uom.factor_invalid", f"cumulative factor for {code} is invalid") from exc
    if factor >= _MAX_FACTOR:
        raise _fail("uom.factor_invalid", f"cumulative factor for {code} is too large")
    if factor <= 0:
        raise _fail("uom.factor_invalid", f"cumulative factor for {code} rounds to zero")
    return factor


def resolve_factors(nodes: list[UnitNodeIn], base: str) -> dict[str, Decimal]:
    """Return `factor_to_base` per `uom_code` (base = 1), quantised to 6 places."""
    by_code: dict[str, UnitNodeIn] = {}
    for n in nodes:
        if n.uom_code in by_code:
            raise _fail("uom.cycle", f"duplicate uom_code {n.uom_code}")
        by_code[n.uom_code] = n

    base_node = by_code.get(base)
    if base_node is None:
        raise _fail("uom.base_missing", f"base unit {base} not in hierarchy")
    if base_node.parent_uom_code is not None or base_node.factor_to_parent is not None:
        raise _fail("uom.base_missing", "base unit must not have a parent or factor")

    _validate_local(nodes, by_code, base)

    exact: dict[str, Decimal] = {base: Decimal(1)}
    for start in by_code:
        path: list[str] = []
        seen: set[str] = set()
        code = start
        while code not in exact:
            if code in seen:
                raise _fail("uom.cycle", f"cycle through {code}")
            seen.add(code)
            path.append(code)
            parent = by_code[code].parent_uom_code
            assert parent is not None  # validated above
            code = parent
        for c in reversed(path):
            parent = by_code[c].parent_uom_code
            factor = by_code[c].factor_to_parent
            assert parent is not None
            assert factor is not None
            exact[c] = _CTX.multiply(exact[parent], factor)

    return {c: _finalise(c, f) for c, f in exact.items()}


def to_base(qty: Decimal, factor_to_base: Decimal) -> Decimal:
    try:
        result = _CTX.quantize(_CTX.multiply(qty, factor_to_base), _SIX_PLACES)
    except InvalidOperation as exc:
        raise _fail("uom.factor_invalid", "base quantity overflows") from exc
    if abs(result) >= _MAX_FACTOR:
        raise _fail("uom.factor_invalid", "base quantity overflows")
    return result


def to_display(
    qty_base: Decimal,
    factor_to_base: Decimal,
    precision: int,
    rounding: Rounding,
) -> Decimal:
    if factor_to_base <= 0:
        raise _fail("uom.factor_invalid", "factor_to_base must be > 0")
    if precision < 0:
        raise _fail("uom.factor_invalid", "precision must be >= 0")
    quotient = _CTX.divide(qty_base, factor_to_base)
    return _DISPLAY_CTX[rounding].quantize(quotient, Decimal(1).scaleb(-precision))
