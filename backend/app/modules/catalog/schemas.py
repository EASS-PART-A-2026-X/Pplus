"""Catalog schemas: the `item` JSONB value types (spec §5.2) and the API models (spec §6.3).

Every numeric is a Decimal.
"""

from __future__ import annotations

from datetime import datetime
from decimal import Decimal
from typing import Annotated, Literal
from uuid import UUID

from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    PlainSerializer,
    RootModel,
    ValidationInfo,
    field_validator,
    model_validator,
)

from app.modules.catalog.facets import StockState, ThicknessBand
from app.modules.catalog.units import Rounding, UnitNodeIn
from app.platform.openapi_examples import examples_for
from app.platform.pagination import PageParams
from app.platform.types import Money, Qty, QtyNonNeg


def _plain(value: Decimal) -> str:
    """Decimal as a plain string without trailing zeros ("250.000000" -> "250")."""
    text = format(value.normalize(), "f")
    return "0" if text in {"-0", ""} else text


# What the product looks like in the admin app's drawings (backlog: "Product icon").
ProductIcon = Literal["drawstring", "handle", "flat", "roll", "film", "carton"]
HexColor = Annotated[str, Field(pattern=r"^#[0-9a-fA-F]{6}$")]
FacetText = Annotated[str, Field(min_length=1, max_length=40)]


# Output-only Decimal: NUMERIC(18,6) columns read back as "1.000000"; render "1".
DecimalOut = Annotated[Decimal, PlainSerializer(_plain, return_type=str, when_used="json")]


class ItemSpec(BaseModel):
    """`item.spec`: validated product specification (all fields optional)."""

    model_config = ConfigDict(extra="forbid")

    size_w_cm: Decimal | None = None
    size_h_cm: Decimal | None = None
    micron: Decimal | None = None
    volume_l: Decimal | None = None
    recycled_pct: Decimal | None = None
    net_weight_g: Decimal | None = None
    weight_tolerance_pct: Decimal | None = None
    units_per_roll: int | None = None
    rolls_per_carton: int | None = None
    cartons_per_pallet: int | None = None
    material: str | None = None
    color: str | None = None
    color_hex: HexColor | None = None
    icon: ProductIcon | None = None
    compatible_bins_he: list[str] = []
    search_aliases_he: list[str] = []
    standards: list[str] = []


# --------------------------------------------------------------------------------------
# Categories and units of measure (spec 6.3)
# --------------------------------------------------------------------------------------

Slug = Annotated[str, Field(pattern=r"^[a-z0-9-]{1,64}$")]
UomCode = Annotated[str, Field(pattern=r"^[a-z_]{1,16}$")]
_Name = Annotated[str, Field(min_length=1, max_length=200)]
_OptName = Annotated[str, Field(max_length=200)]


def _reject_null(value: object) -> object:
    if value is None:
        msg = "must not be null"
        raise ValueError(msg)
    return value


class CategoryIn(BaseModel):
    model_config = ConfigDict(
        extra="forbid",
        str_strip_whitespace=True,
        json_schema_extra=examples_for("CategoryIn"),
    )

    slug: Slug
    name_he: _Name
    name_en: _OptName | None = None
    sort: int = 0


class CategoryPatch(BaseModel):
    """Every field optional; an explicit null is only valid for `name_en`."""

    model_config = ConfigDict(
        extra="forbid",
        str_strip_whitespace=True,
        json_schema_extra=examples_for("CategoryPatch"),
    )

    slug: Slug | None = None
    name_he: _Name | None = None
    name_en: _OptName | None = None
    sort: int | None = None

    @field_validator("slug", "name_he", "sort")
    @classmethod
    def _not_null(cls, value: object) -> object:
        return _reject_null(value)


class CategoryOut(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True, from_attributes=True)

    id: UUID
    slug: str
    name_he: str
    name_en: str | None
    sort: int
    created_at: datetime
    updated_at: datetime


class UomIn(BaseModel):
    model_config = ConfigDict(
        extra="forbid",
        str_strip_whitespace=True,
        json_schema_extra=examples_for("UomIn"),
    )

    code: UomCode
    name_he: _Name
    name_en: _OptName | None = None
    precision: int = Field(0, ge=0, le=6)
    is_weight: bool = False


class UomPatch(BaseModel):
    """No `code`: a unit's code is its identity."""

    model_config = ConfigDict(
        extra="forbid",
        str_strip_whitespace=True,
        json_schema_extra=examples_for("UomPatch"),
    )

    name_he: _Name | None = None
    name_en: _OptName | None = None
    precision: int | None = Field(None, ge=0, le=6)
    is_weight: bool | None = None

    @field_validator("name_he", "precision", "is_weight")
    @classmethod
    def _not_null(cls, value: object) -> object:
        return _reject_null(value)


class UomOut(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True, from_attributes=True)

    code: str
    name_he: str
    name_en: str | None
    precision: int
    is_weight: bool


# --------------------------------------------------------------------------------------
# Items (spec 5.2, 6.3)
# --------------------------------------------------------------------------------------

Sku = Annotated[str, Field(min_length=1, max_length=64, pattern=r"^[A-Za-z0-9._-]+$")]
Barcode = Annotated[str, Field(pattern=r"^[0-9]{8,14}$")]
ReorderPolicy = Literal["manual", "computed"]


class PriceTier(BaseModel):
    """One element of `item.price_tiers`: a price range from `min_qty` in `uom`."""

    model_config = ConfigDict(extra="forbid")

    min_qty: Qty
    uom: UomCode
    price_from: Money
    price_to: Money | None = None

    @model_validator(mode="after")
    def _range(self) -> PriceTier:
        if self.price_to is not None and self.price_to < self.price_from:
            msg = "price_to must be >= price_from"
            raise ValueError(msg)
        return self


class ItemIn(BaseModel):
    """`POST /items`. `units` is the unit hierarchy; required when display != base."""

    model_config = ConfigDict(
        extra="forbid",
        str_strip_whitespace=True,
        json_schema_extra=examples_for("ItemIn"),
    )

    sku: Sku
    name_he: _Name
    name_en: _OptName | None = None
    category_id: UUID
    base_uom_code: UomCode
    display_uom_code: UomCode
    barcode: Barcode | None = None
    spec: ItemSpec = Field(default_factory=ItemSpec)
    reorder_point: QtyNonNeg
    safety_stock: QtyNonNeg = Decimal(0)
    lead_time_days: int = Field(0, ge=0)
    reorder_policy: ReorderPolicy = "manual"
    is_active: bool = True
    price_tiers: list[PriceTier] = []
    sector_tags: list[str] = []
    tracks_lots: bool = False
    # validate_default: the check below must also run when `units` is omitted.
    units: list[UnitNodeIn] | None = Field(None, validate_default=True)

    @field_validator("units")
    @classmethod
    def _units_when_display_differs(
        cls, value: list[UnitNodeIn] | None, info: ValidationInfo
    ) -> list[UnitNodeIn] | None:
        base, display = info.data.get("base_uom_code"), info.data.get("display_uom_code")
        if value is None and base is not None and display is not None and display != base:
            msg = "units are required when display_uom_code differs from base_uom_code"
            raise ValueError(msg)
        return value


class ItemPatch(BaseModel):
    """Partial update with the `version` read (D13). The base unit and the hierarchy are
    changed through `PUT /items/{id}/units`; an explicit null only clears nullable fields."""

    model_config = ConfigDict(
        extra="forbid",
        str_strip_whitespace=True,
        json_schema_extra=examples_for("ItemPatch"),
    )

    version: int
    sku: Sku | None = None
    name_he: _Name | None = None
    name_en: _OptName | None = None
    category_id: UUID | None = None
    display_uom_code: UomCode | None = None
    barcode: Barcode | None = None
    spec: ItemSpec | None = None
    reorder_point: QtyNonNeg | None = None
    safety_stock: QtyNonNeg | None = None
    lead_time_days: int | None = Field(None, ge=0)
    reorder_policy: ReorderPolicy | None = None
    is_active: bool | None = None
    price_tiers: list[PriceTier] | None = None
    sector_tags: list[str] | None = None
    tracks_lots: bool | None = None

    @field_validator(
        "sku",
        "name_he",
        "category_id",
        "display_uom_code",
        "spec",
        "reorder_point",
        "safety_stock",
        "lead_time_days",
        "reorder_policy",
        "is_active",
        "price_tiers",
        "sector_tags",
        "tracks_lots",
    )
    @classmethod
    def _not_null(cls, value: object) -> object:
        return _reject_null(value)


class UnitNodeOut(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True, from_attributes=True)

    uom_code: str
    parent_uom_code: str | None
    factor_to_parent: DecimalOut | None
    factor_to_base: DecimalOut
    rounding: Rounding
    sort: int


class ItemStatOut(BaseModel):
    """Stock figures from `item_stat` (D9) in base units and in the display unit."""

    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True, from_attributes=True)

    on_hand: DecimalOut
    reserved: DecimalOut
    available: DecimalOut
    on_hand_display: DecimalOut
    reserved_display: DecimalOut
    available_display: DecimalOut
    display_uom_code: str
    low_since: datetime | None


class ItemSummaryOut(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True, from_attributes=True)

    id: UUID
    sku: str
    name_he: str
    name_en: str | None
    category_id: UUID
    base_uom_code: str
    display_uom_code: str
    barcode: str | None
    spec: ItemSpec
    reorder_point: DecimalOut
    safety_stock: DecimalOut
    lead_time_days: int
    reorder_policy: str
    is_active: bool
    price_tiers: list[PriceTier]
    sector_tags: list[str]
    tracks_lots: bool
    is_published: bool
    published_at: datetime | None
    version: int
    created_at: datetime
    updated_at: datetime
    stat: ItemStatOut


class ItemOut(ItemSummaryOut):
    units: list[UnitNodeOut]


class UnitTreeOut(RootModel[list[UnitNodeOut]]):
    """`GET/PUT /items/{id}/units` body: the nodes ordered by `sort`."""


class UnitsPut(BaseModel):
    """`PUT /items/{id}/units`: the whole hierarchy, replacing the current one (D13)."""

    model_config = ConfigDict(
        extra="forbid",
        json_schema_extra=examples_for("UnitsPut"),
    )

    version: int
    units: list[UnitNodeIn] = Field(min_length=1)


class ItemFilters(BaseModel):
    """`GET /items` query; shares the query string with `PageParams`, so extras are ignored."""

    q: str | None = Field(None, min_length=1, max_length=100)
    barcode: str | None = None
    category_id: UUID | None = None
    is_active: bool | None = None
    is_published: bool | None = None
    below_reorder_point: bool | None = None
    # Facets (backlog IF1, see `facets.py`); each list matches any of its values (repeat the key).
    size: list[FacetText] = Field(default_factory=list, max_length=100)
    thickness: list[ThicknessBand] = Field(default_factory=list, max_length=3)
    color: list[FacetText] = Field(default_factory=list, max_length=100)
    stock_state: list[StockState] = Field(default_factory=list, max_length=3)


# `GET /items?sort=` keys (backlog IF5); a leading `-` sorts descending.
ItemSortKey = Literal[
    "name", "sku", "category", "on_hand", "reserved", "available", "state", "days"
]
ItemSort = Literal[
    "name",
    "-name",
    "sku",
    "-sku",
    "category",
    "-category",
    "on_hand",
    "-on_hand",
    "reserved",
    "-reserved",
    "available",
    "-available",
    "state",
    "-state",
    "days",
    "-days",
]


class ItemPageParams(PageParams):
    """`GET /items` paging: the cursor, or a 1-based `page` of `limit` rows (IF1), not both.

    `sort` (IF5) orders the rows by a column of the admin list; it pages by `page` only
    (no `page` means page 1), since the cursor walks ids."""

    page: int | None = Field(None, ge=1, le=10_000)
    sort: ItemSort | None = Field(
        None,
        description=(
            "name | sku | category (names, natural order) | on_hand | reserved | available"
            " (display units) | state (out, low, ok, then available / reorder point) | days"
            " (days the available stock lasts at the last 30 days' shipments; none last)."
            " Prefix `-` for descending. Empty values go last either way; ties by id."
        ),
    )

    @model_validator(mode="after")
    def _cursor_or_page(self) -> ItemPageParams:
        if self.cursor is not None and (self.page is not None or self.sort is not None):
            msg = "give either cursor or page / sort, not both"
            raise ValueError(msg)
        return self

    @property
    def sort_key(self) -> tuple[ItemSortKey, bool] | None:
        """`(key, descending)` of `sort`."""
        if self.sort is None:
            return None
        desc = self.sort.startswith("-")
        key: ItemSortKey = self.sort.removeprefix("-")  # type: ignore[assignment]
        return key, desc


class FacetSample(BaseModel):
    """The first item (lowest id) with the option, for drawing it."""

    item_id: UUID
    name_he: str
    spec: ItemSpec


class FacetOption(BaseModel):
    value: str
    count: int = Field(description="Items the option leaves, given every *other* facet.")
    area: DecimalOut | None = Field(
        None, description="`size` only: the sample's width times height, to order the sizes."
    )
    sample: FacetSample | None = Field(None, description="`category` and `size` only.")


class ItemFacetsOut(BaseModel):
    """`GET /items/facets`: options that occur among the items matching the non-facet filters
    (`q`, `barcode`, `is_active`, `below_reorder_point`), each with its faceted count."""

    total: int = Field(description="Items matching every filter (as `X-Total-Count`).")
    category: list[FacetOption]
    size: list[FacetOption]
    thickness: list[FacetOption]
    color: list[FacetOption]
    stock_state: list[FacetOption]
    is_published: list[FacetOption]
