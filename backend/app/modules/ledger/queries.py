"""Read-only ledger views: moves with their document, per-location balances (spec 6.3, 6.6).

Moves render from their own stored columns; `item_uom` is never consulted."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any
from uuid import UUID

from sqlalchemy import Integer, Text, Uuid, and_, cast, column, func, or_, select, table
from sqlalchemy.dialects.postgresql import ENUM

from app.modules.ledger.models import Location, StockBalance, StockMove
from app.modules.ledger.schemas import MoveFilters, StockMoveOut
from app.platform.doc_numbers import display_number
from app.platform.pagination import PageParams, apply_cursor

if TYPE_CHECKING:
    from decimal import Decimal

    from sqlalchemy import Select
    from sqlalchemy.ext.asyncio import AsyncSession

# The PG enum by name only: casting the bound value to it (not the column to text) keeps the
# index on `kind` usable.
_DOCUMENT_KIND = ENUM(name="document_kind", create_type=False)

# Core stub: the ledger must not import the documents module (D10).
_document = table(
    "document",
    column("tenant_id", Uuid),
    column("id", Uuid),
    column("kind", Text),
    column("number", Integer),
)


def _moves_select() -> Select[Any]:
    return select(
        StockMove, _document.c.kind.label("document_kind"), _document.c.number.label("doc_number")
    ).join(
        _document,
        and_(_document.c.tenant_id == StockMove.tenant_id, _document.c.id == StockMove.document_id),
    )


def _to_out(row: Any) -> StockMoveOut:
    move: StockMove = row[0]
    data = {name: getattr(move, name) for name in StockMoveOut.model_fields if hasattr(move, name)}
    data["document_kind"] = row.document_kind
    data["document_number"] = display_number(row.document_kind, row.doc_number)
    return StockMoveOut.model_validate(data)


class MoveQueries:
    @staticmethod
    async def page(
        session: AsyncSession, filters: MoveFilters, params: PageParams
    ) -> list[StockMoveOut]:
        """One page plus the look-ahead row, newest first (descending id, D20)."""
        stmt = _moves_select()
        if filters.item_id is not None:
            stmt = stmt.where(StockMove.item_id == filters.item_id)
        if filters.document_id is not None:
            stmt = stmt.where(StockMove.document_id == filters.document_id)
        if filters.document_kind is not None:
            stmt = stmt.where(_document.c.kind == cast(filters.document_kind, _DOCUMENT_KIND))
        if filters.user_id is not None:
            stmt = stmt.where(StockMove.user_id == filters.user_id)
        if filters.location_id is not None:
            stmt = stmt.where(
                or_(
                    StockMove.location_from_id == filters.location_id,
                    StockMove.location_to_id == filters.location_id,
                )
            )
        if filters.occurred_from is not None:
            stmt = stmt.where(StockMove.occurred_at >= filters.occurred_from)
        if filters.occurred_to is not None:
            stmt = stmt.where(StockMove.occurred_at <= filters.occurred_to)
        stmt = apply_cursor(stmt, StockMove.id, params, descending=True)
        return [_to_out(r) for r in (await session.execute(stmt)).all()]

    @staticmethod
    async def location_balances(
        session: AsyncSession, item_id: UUID
    ) -> list[tuple[UUID, str, Decimal]]:
        """`(location_id, name, on_hand)` of the item per internal location with a balance
        row (lots summed); the default location first."""
        stmt = (
            select(Location.id, Location.name, func.sum(StockBalance.on_hand))
            .join(
                StockBalance,
                and_(
                    StockBalance.tenant_id == Location.tenant_id,
                    StockBalance.location_id == Location.id,
                ),
            )
            .where(StockBalance.item_id == item_id, Location.kind == "internal")
            .group_by(Location.id, Location.name, Location.is_default)
            .order_by(Location.is_default.desc(), Location.name, Location.id)
        )
        return [(r[0], r[1], r[2]) for r in (await session.execute(stmt)).all()]
