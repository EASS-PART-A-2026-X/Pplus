"""Ledger read services (spec 6.3, 6.6): the move history and per-location balances."""

from __future__ import annotations

from decimal import Decimal
from typing import TYPE_CHECKING, Final
from uuid import UUID

from app.modules.ledger.queries import MoveQueries
from app.modules.ledger.schemas import MoveFilters, StockMoveOut
from app.platform.pagination import Page, PageParams, page_from_rows

if TYPE_CHECKING:
    from app.platform.db import UnitOfWork

# `explain` shows the newest moves only (spec 6.3).
EXPLAIN_MOVES: Final = 10


class LedgerViews:
    @staticmethod
    async def list_moves(
        uow: UnitOfWork, filters: MoveFilters, page: PageParams
    ) -> Page[StockMoveOut]:
        """Cursor page of moves, newest first (D20)."""
        rows = await MoveQueries.page(uow.session, filters, page)
        return page_from_rows(rows, page.limit, lambda m: m.id)

    @staticmethod
    async def item_moves(uow: UnitOfWork, item_id: UUID, page: PageParams) -> Page[StockMoveOut]:
        return await LedgerViews.list_moves(uow, MoveFilters(item_id=item_id), page)

    @staticmethod
    async def last_moves(uow: UnitOfWork, item_id: UUID) -> list[StockMoveOut]:
        return (await LedgerViews.item_moves(uow, item_id, PageParams(limit=EXPLAIN_MOVES))).items

    @staticmethod
    async def location_balances(uow: UnitOfWork, item_id: UUID) -> list[tuple[UUID, str, Decimal]]:
        """`(location_id, name, on_hand)` per internal location holding a balance row."""
        return await MoveQueries.location_balances(uow.session, item_id)
