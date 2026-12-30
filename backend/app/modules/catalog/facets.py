"""What each item *is* for the admin list facets (IF1): size, thickness band, colour and stock
state, as SQL expressions so `GET /items` filters and `GET /items/facets` counts in the database.

They mirror the admin's `lib/item-facets.ts` `factsOf` and `lib/product-look.ts` exactly:

- **size**: `"75x90"` (with U+00D7) from `spec.size_w_cm`/`size_h_cm` (each > 0, rounded to
  0.1, no trailing zeros); stretch film (`spec.icon = 'film'`, or no icon and a name matching
  `FACET_FILM_RE`) and items with a width only show the width alone; no width → no size.
- **thickness band**: `spec.micron` > 0: up to 25 `thin`, up to 50 `mid`, above `thick`.
- **colour**: only when the item names one (`spec.color_hex`, or a non-blank `spec.color`).
  `color_hex` wins and maps to the swatch with that hex (none for a custom hex); otherwise the
  text maps to the clear swatch for clear film, else the first swatch whose stem it starts with,
  else the neutral grey swatch.
- **stock state**: `available` (base units, 0 without an `item_stat` row) ≤ 0 is `out`, below
  `reorder_point` is `low`, else `ok`.
"""

from __future__ import annotations

from decimal import Decimal
from typing import Any, Literal

from sqlalchemy import Numeric, Text, and_, case, cast, func, literal, null
from sqlalchemy.sql.elements import ColumnElement

from app.platform.messages import (
    FACET_CLEAR,
    FACET_CLEAR_RE,
    FACET_FILM_RE,
    FACET_NEUTRAL,
    FACET_SWATCHES,
)

ThicknessBand = Literal["thin", "mid", "thick"]
StockState = Literal["out", "low", "ok"]

SIZE_SEP = "×"  # noqa: RUF001 - the multiplication sign the admin prints
# Swatch names and the Hebrew patterns live with the other Hebrew strings (test_no_floats).
SWATCHES = FACET_SWATCHES
CLEAR, NEUTRAL = FACET_CLEAR, FACET_NEUTRAL
_CLEAR_RE, _FILM_RE = FACET_CLEAR_RE, FACET_FILM_RE
_QTY = Numeric(18, 6)


_THIN_MAX, _MID_MAX = 25, 50  # microns
_LONG_STEM, _SHORT_STEM = 3, 2


def stem(name: str) -> str:
    """The prefix a free-text colour must start with to match a swatch."""
    return name[: _LONG_STEM if len(name) > _LONG_STEM else _SHORT_STEM]


def _num(spec: Any, key: str) -> ColumnElement[Any]:
    """`spec.<key>` as numeric when > 0, else NULL (the admin's `cm()`)."""
    raw = cast(spec[key].astext, _QTY)
    return case((raw > 0, raw), else_=null())


def _fmt(n: ColumnElement[Any]) -> ColumnElement[Any]:
    """`String(Math.round(n * 10) / 10)`: one decimal at most, no trailing zeros."""
    return cast(func.trim_scale(func.round(n, 1)), Text)


def size_expr(spec: Any, name_he: Any) -> ColumnElement[Any]:
    w, h = _num(spec, "size_w_cm"), _num(spec, "size_h_cm")
    icon = spec["icon"].astext
    film = case((icon.is_not(None), icon == "film"), else_=name_he.regexp_match(_FILM_RE, "i"))
    return case(
        (and_(film, w.is_not(None)), _fmt(w)),
        (and_(w.is_not(None), h.is_not(None)), _fmt(w) + literal(SIZE_SEP) + _fmt(h)),
        (w.is_not(None), _fmt(w)),
        else_=null(),
    )


def size_area_expr(spec: Any) -> ColumnElement[Any]:
    """Width times height (height falls back to width): the admin orders sizes by it."""
    zero = literal(Decimal(0), _QTY)
    w = func.coalesce(_num(spec, "size_w_cm"), zero)
    return w * func.coalesce(_num(spec, "size_h_cm"), w)


def band_expr(spec: Any) -> ColumnElement[Any]:
    m = _num(spec, "micron")
    return case(
        (m <= _THIN_MAX, "thin"), (m <= _MID_MAX, "mid"), (m.is_not(None), "thick"), else_=null()
    )


def color_expr(spec: Any) -> ColumnElement[Any]:
    hex_ = func.lower(spec["color_hex"].astext)
    text = func.regexp_replace(spec["color"].astext, r"^\s+|\s+$", "", "g")
    by_hex = case(*((hex_ == h, n) for n, h in SWATCHES if h), else_=null())
    by_name = case(
        (text.regexp_match(_CLEAR_RE, "i"), CLEAR),
        *((func.starts_with(text, stem(n)), n) for n, h in SWATCHES if h),
        else_=NEUTRAL,
    )
    return case((hex_.is_not(None), by_hex), (text != "", by_name), else_=null())


def stock_expr(available: Any, reorder_point: Any) -> ColumnElement[Any]:
    return case((available <= 0, "out"), (available < reorder_point, "low"), else_=literal("ok"))
