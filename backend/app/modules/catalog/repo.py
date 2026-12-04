from __future__ import annotations

from collections.abc import Iterable
from dataclasses import dataclass
from decimal import Decimal
from typing import Any
from uuid import UUID

from sqlalchemy import (
    DateTime,
    Numeric,
    Row,
    Select,
    SQLColumnExpression,
    Text,
    Uuid,
    and_,
    cast,
    column,
    delete,
    exists,
    func,
    literal,
    or_,
    select,
    table,
    type_coerce,
    union_all,
)
from sqlalchemy.dialects.postgresql import JSONB, aggregate_order_by
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.sql.elements import ColumnElement

from app.modules.catalog import facets
from app.modules.catalog.models import Category, Item, ItemUom, Uom
from app.modules.catalog.schemas import ItemFilters, ItemPageParams
from app.platform.pagination import apply_cursor

_QTY = Numeric(18, 6)

# Core stubs for tables owned by other modules (D9 and the in-use checks): the catalog
# reads them but must not import their ORM models (layering). RLS scopes them like the rest.
_item_stat = table(
    "item_stat",
    column("tenant_id", Uuid),
    column("item_id", Uuid),
    column("on_hand", _QTY),
    column("reserved", _QTY),
    column("available", _QTY),
    column("low_since", DateTime(timezone=True)),
)
_stock_move = table("stock_move", column("item_id", Uuid))
_document_line = table("document_line", column("item_id", Uuid))


class CategoryRepo:
    """Data access for `category`; RLS scopes every query to the bound tenant."""

    @staticmethod
    async def list(session: AsyncSession) -> list[Category]:
        result = await session.scalars(select(Category).order_by(Category.sort, Category.name_he))
        return list(result)

    @staticmethod
    async def get(session: AsyncSession, category_id: UUID) -> Category | None:
        return await session.get(Category, category_id)


class UomRepo:
    @staticmethod
    async def list(session: AsyncSession) -> list[Uom]:
        result = await session.scalars(select(Uom).order_by(Uom.code))
        return list(result)

    @staticmethod
    async def get(session: AsyncSession, code: str) -> Uom | None:
        return await session.scalar(select(Uom).where(Uom.code == code))


def _zero(col: Any) -> Any:
    return func.coalesce(col, literal(Decimal(0), _QTY))


_STAT_JOIN = and_(_item_stat.c.tenant_id == Item.tenant_id, _item_stat.c.item_id == Item.id)


def _item_rows() -> Select[Any]:
    """Items with `item_stat` (LEFT JOIN, 0 when absent, D9) and the display unit data."""
    return (
        select(
            Item,
            _zero(_item_stat.c.on_hand).label("on_hand"),
            _zero(_item_stat.c.reserved).label("reserved"),
            _zero(_item_stat.c.available).label("available"),
            _item_stat.c.low_since,
            ItemUom.factor_to_base.label("display_factor"),
            ItemUom.rounding.label("display_rounding"),
            Uom.precision.label("display_precision"),
        )
        .outerjoin(_item_stat, _STAT_JOIN)
        .outerjoin(
            ItemUom,
            and_(ItemUom.item_id == Item.id, ItemUom.uom_code == Item.display_uom_code),
        )
        .outerjoin(Uom, and_(Uom.tenant_id == Item.tenant_id, Uom.code == Item.display_uom_code))
    )


_LIKE_ESCAPE = "\\"


def _like_escape(text: str) -> str:
    """Escape the LIKE metacharacters (with `ESCAPE '\\'`) so `q` matches literally."""
    for ch in (_LIKE_ESCAPE, "%", "_"):
        text = text.replace(ch, _LIKE_ESCAPE + ch)
    return text


@dataclass(frozen=True)
class _Facts:
    """The faceted columns of an item, as expressions over `item` or over a `_facts` subquery."""

    category: SQLColumnExpression[Any]
    published: SQLColumnExpression[Any]
    size: SQLColumnExpression[Any]
    band: SQLColumnExpression[Any]
    color: SQLColumnExpression[Any]
    stock: SQLColumnExpression[Any]


def _item_facts() -> _Facts:
    spec = type_coerce(Item.spec, JSONB)
    return _Facts(
        category=Item.category_id,
        published=Item.is_published,
        size=facets.size_expr(spec, Item.name_he),
        band=facets.band_expr(spec),
        color=facets.color_expr(spec),
        stock=facets.stock_expr(_zero(_item_stat.c.available), Item.reorder_point),
    )


def _facet_preds(c: _Facts, f: ItemFilters) -> dict[str, ColumnElement[bool]]:
    """One predicate per active facet, keyed by its `ItemFacetsOut` field."""
    preds: dict[str, ColumnElement[bool]] = {}
    if f.category_id is not None:
        preds["category"] = c.category == f.category_id
    if f.is_published is not None:
        preds["is_published"] = c.published.is_(f.is_published)
    if f.size:
        preds["size"] = c.size.in_(f.size)
    if f.thickness:
        preds["thickness"] = c.band.in_(f.thickness)
    if f.color:
        preds["color"] = c.color.in_(f.color)
    if f.stock_state:
        preds["stock_state"] = c.stock.in_(f.stock_state)
    return preds


def _base_filtered(stmt: Select[Any], f: ItemFilters) -> Select[Any]:
    """The non-facet filters of `ItemFilters` (spec 6.3) on a select that LEFT JOINs `item_stat`.

    `q` is a case-insensitive substring of `search_text` or a pg_trgm word-similarity hit
    (D19); `below_reorder_point` compares base units (D14)."""
    if f.q is not None:
        pattern = f"%{_like_escape(f.q)}%"
        stmt = stmt.where(
            or_(
                Item.search_text.ilike(pattern, escape=_LIKE_ESCAPE),
                literal(f.q).op("<%", is_comparison=True)(Item.search_text),
            )
        )
    if f.barcode is not None:
        stmt = stmt.where(Item.barcode == f.barcode)
    if f.is_active is not None:
        stmt = stmt.where(Item.is_active.is_(f.is_active))
    if f.below_reorder_point is not None:
        below = _zero(_item_stat.c.available) < Item.reorder_point
        stmt = stmt.where(below if f.below_reorder_point else ~below)
    return stmt


def _filtered(stmt: Select[Any], f: ItemFilters) -> Select[Any]:
    """Every filter of `ItemFilters`: the base ones and the facets (backlog IF1)."""
    return _base_filtered(stmt, f).where(*_facet_preds(_item_facts(), f).values())


def _paged(stmt: Select[Any], params: ItemPageParams) -> Select[Any]:
    """The cursor page, or with `page` the `limit` rows after `(page - 1) * limit` (by id)."""
    if params.page is None:
        return apply_cursor(stmt, Item.id, params)
    offset = (params.page - 1) * params.limit
    return stmt.order_by(Item.id).offset(offset).limit(params.limit + 1)


class ItemRepo:
    @staticmethod
    async def get(session: AsyncSession, item_id: UUID, *, for_update: bool = False) -> Item | None:
        stmt = select(Item).where(Item.id == item_id)
        if for_update:
            stmt = stmt.with_for_update()
        return await session.scalar(stmt)

    @staticmethod
    async def item_rows(session: AsyncSession, item_ids: Iterable[UUID]) -> list[Row[Any]]:
        """`get_item_row`-shaped rows of the ids that exist (bulk display conversion)."""
        wanted = set(item_ids)
        if not wanted:
            return []
        return list((await session.execute(_item_rows().where(Item.id.in_(wanted)))).all())

    @staticmethod
    async def get_item_row(session: AsyncSession, item_id: UUID) -> Row[Any] | None:
        """The item with its `item_stat` figures (0 without a row, D9) and what the display
        conversion needs: the display unit's `factor_to_base`, `rounding` and `precision`."""
        stmt = _item_rows().where(Item.id == item_id)
        row: Row[Any] | None = (await session.execute(stmt)).first()
        return row

    @staticmethod
    async def list_rows(
        session: AsyncSession, filters: ItemFilters, params: ItemPageParams
    ) -> list[Row[Any]]:
        """One page (plus one look-ahead row) of `get_item_row`-shaped rows, by id."""
        stmt = _paged(_filtered(_item_rows(), filters), params)
        return list((await session.execute(stmt)).all())

    @staticmethod
    async def count(session: AsyncSession, filters: ItemFilters) -> int:
        """Rows matching `filters`, ignoring the cursor (`X-Total-Count`)."""
        inner = _filtered(select(Item.id).outerjoin(_item_stat, _STAT_JOIN), filters).subquery()
        return int(await session.scalar(select(func.count()).select_from(inner)) or 0)

    @staticmethod
    async def facet_counts(session: AsyncSession, filters: ItemFilters) -> list[Row[Any]]:
        """`(facet, value, count, first_id, first_area)` per option that occurs among the items
        matching the base filters; `count` applies every active facet except its own (IF1)."""
        raw = _item_facts()
        spec = type_coerce(Item.spec, JSONB)
        inner = _base_filtered(
            select(
                Item.id.label("id"),
                raw.category.label("category"),
                raw.published.label("published"),
                raw.size.label("size"),
                facets.size_area_expr(spec).label("area"),
                raw.band.label("band"),
                raw.color.label("color"),
                raw.stock.label("stock"),
            )
            .select_from(Item)
            .outerjoin(_item_stat, _STAT_JOIN),
            filters,
        ).subquery("facts")
        c = _Facts(
            category=inner.c.category,
            published=inner.c.published,
            size=inner.c.size,
            band=inner.c.band,
            color=inner.c.color,
            stock=inner.c.stock,
        )
        preds = _facet_preds(c, filters)
        by_key = {
            "category": c.category,
            "is_published": c.published,
            "size": c.size,
            "thickness": c.band,
            "color": c.color,
            "stock_state": c.stock,
        }
        parts = []
        for key, col in by_key.items():
            others = [p for k, p in preds.items() if k != key]
            n = func.count()
            parts.append(
                select(
                    literal(key).label("facet"),
                    cast(col, Text).label("value"),
                    (n.filter(and_(*others)) if others else n).label("count"),
                    func.array_agg(aggregate_order_by(inner.c.id, inner.c.id))[1].label("first_id"),
                    func.array_agg(aggregate_order_by(inner.c.area, inner.c.id))[1].label(
                        "first_area"
                    ),
                )
                .where(col.is_not(None))
                .group_by(col)
            )
        return list((await session.execute(union_all(*parts))).all())

    @staticmethod
    async def samples(session: AsyncSession, item_ids: Iterable[UUID]) -> dict[UUID, Item]:
        wanted = set(item_ids)
        if not wanted:
            return {}
        return {i.id: i for i in await session.scalars(select(Item).where(Item.id.in_(wanted)))}

    @staticmethod
    async def replace_units(session: AsyncSession, item_id: UUID, rows: list[ItemUom]) -> None:
        """Delete the item's unit rows, then insert `rows` (one flush each: the unique
        `(item_id, uom_code)` and one-base indexes see the delete before the inserts)."""
        await session.execute(delete(ItemUom).where(ItemUom.item_id == item_id))
        session.add_all(rows)
        await session.flush()

    @staticmethod
    async def units(session: AsyncSession, item_id: UUID) -> list[ItemUom]:
        result = await session.scalars(
            select(ItemUom)
            .where(ItemUom.item_id == item_id)
            .order_by(ItemUom.sort, ItemUom.factor_to_base, ItemUom.uom_code)
        )
        return list(result)

    @staticmethod
    async def known_uom_codes(session: AsyncSession, codes: Iterable[str]) -> set[str]:
        wanted = set(codes)
        if not wanted:
            return set()
        result = await session.scalars(select(Uom.code).where(Uom.code.in_(wanted)))
        return set(result)

    @staticmethod
    async def has_moves(session: AsyncSession, item_id: UUID) -> bool:
        stmt = select(exists().where(_stock_move.c.item_id == item_id))
        return bool(await session.scalar(stmt))

    @staticmethod
    async def is_referenced(session: AsyncSession, item_id: UUID) -> bool:
        """True when a document line or a stock move references the item."""
        stmt = select(
            exists().where(_document_line.c.item_id == item_id)
            | exists().where(_stock_move.c.item_id == item_id)
        )
        return bool(await session.scalar(stmt))

    @staticmethod
    async def active_flags(session: AsyncSession, item_ids: Iterable[UUID]) -> dict[UUID, bool]:
        """`{item_id: is_active}` for the ids that exist."""
        wanted = set(item_ids)
        if not wanted:
            return {}
        rows = await session.execute(select(Item.id, Item.is_active).where(Item.id.in_(wanted)))
        return {row[0]: row[1] for row in rows}

    @staticmethod
    async def factors(
        session: AsyncSession, item_ids: Iterable[UUID]
    ) -> dict[tuple[UUID, str], Decimal]:
        """`{(item_id, uom_code): factor_to_base}` over the items' unit trees."""
        wanted = set(item_ids)
        if not wanted:
            return {}
        rows = await session.execute(
            select(ItemUom.item_id, ItemUom.uom_code, ItemUom.factor_to_base).where(
                ItemUom.item_id.in_(wanted)
            )
        )
        return {(item_id, code): factor for item_id, code, factor in rows}

    @staticmethod
    async def net_weights(
        session: AsyncSession, item_ids: Iterable[UUID]
    ) -> dict[UUID, Decimal | None]:
        """`{item_id: spec.net_weight_g}` (grams per base unit, None when unknown)."""
        rows = await session.execute(select(Item.id, Item.spec).where(Item.id.in_(set(item_ids))))
        return {row.id: row.spec.net_weight_g for row in rows}

    @staticmethod
    async def reorder_points(
        session: AsyncSession, item_ids: Iterable[UUID]
    ) -> dict[UUID, Decimal]:
        """`{item_id: reorder_point}` (base units, D14) for the ids that exist."""
        wanted = set(item_ids)
        if not wanted:
            return {}
        rows = await session.execute(select(Item.id, Item.reorder_point).where(Item.id.in_(wanted)))
        return {row.id: row.reorder_point for row in rows}

    @staticmethod
    async def uoms(session: AsyncSession, codes: Iterable[str]) -> list[Uom]:
        wanted = set(codes)
        if not wanted:
            return []
        return list(await session.scalars(select(Uom).where(Uom.code.in_(wanted))))
