"""Data access for `location`, `stock_move` and `item_stat`; RLS scopes every query to the
bound tenant."""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from datetime import datetime
from typing import TYPE_CHECKING

from sqlalchemy import Integer, Uuid, bindparam, case, column, select, table, text, update
from sqlalchemy.dialects.postgresql import insert

from app.modules.ledger.models import ItemStat, Location, StockMove
from app.modules.ledger.types import OriginalMove, StatRow
from app.platform.clock import utcnow
from app.platform.ids import uuid7

if TYPE_CHECKING:
    from uuid import UUID

    from sqlalchemy.ext.asyncio import AsyncSession

    from app.modules.ledger.types import MovePlan

# Spec 5.5/7.3: `item_stat` = sum over internal locations. `RETURNING low_since` gives the
# value before this statement (the upsert never sets it): the debounce's "stats before".
_REFRESH_STATS = text(
    """
    INSERT INTO item_stat (tenant_id, item_id, on_hand, reserved, available, last_move_at,
                           updated_at)
    SELECT b.tenant_id, b.item_id, SUM(b.on_hand), 0, SUM(b.on_hand), :now, :now
      FROM stock_balance b
      JOIN location l ON l.id = b.location_id AND l.kind = 'internal'
     WHERE b.item_id IN :ids
     GROUP BY b.tenant_id, b.item_id
    ON CONFLICT (tenant_id, item_id) DO UPDATE
       SET on_hand = EXCLUDED.on_hand,
           available = EXCLUDED.on_hand - item_stat.reserved,
           last_move_at = EXCLUDED.last_move_at,
           updated_at = EXCLUDED.updated_at
    RETURNING item_id, available, low_since
    """
).bindparams(bindparam("ids", expanding=True))


# Core stub for the documents module's `document_line` (read-only: the line order of a
# document's moves); the ledger imports no other module (D10).
_document_line = table("document_line", column("id", Uuid), column("line_no", Integer))


class LocationRepo:
    @staticmethod
    async def list(session: AsyncSession) -> list[Location]:
        """Default location first, then by kind (`name`, `id` break ties)."""
        stmt = select(Location).order_by(
            case((Location.is_default.is_(True), 0), else_=1),
            Location.kind,
            Location.name,
            Location.id,
        )
        return list(await session.scalars(stmt))

    @staticmethod
    async def insert_missing(
        session: AsyncSession,
        tenant_id: UUID,
        defaults: tuple[tuple[str, str, bool, bool], ...],
    ) -> None:
        """Insert the default rows that violate no unique index (one default, one system/kind)."""
        now = utcnow()
        await session.execute(
            insert(Location)
            .values(
                [
                    {
                        "id": uuid7(),
                        "tenant_id": tenant_id,
                        "kind": kind,
                        "name": name,
                        "is_default": is_default,
                        "is_system": is_system,
                        "created_at": now,
                        "updated_at": now,
                    }
                    for kind, name, is_default, is_system in defaults
                ]
            )
            .on_conflict_do_nothing()
        )


class LedgerRepo:
    @staticmethod
    async def insert_move(
        session: AsyncSession,
        m: MovePlan,
        *,
        tenant_id: UUID,
        document_id: UUID,
        user_id: UUID,
        occurred_at: datetime,
        idempotency_key: str,
    ) -> UUID:
        """Append one `stock_move` (the table is insert-only) and return its id."""
        move_id = uuid7()
        await session.execute(
            insert(StockMove).values(
                id=move_id,
                tenant_id=tenant_id,
                item_id=m.item_id,
                qty_base=m.qty_base,
                uom_code=m.uom_code,
                uom_factor_snapshot=m.uom_factor_snapshot,
                qty_display=m.qty_display,
                location_from_id=m.location_from_id,
                location_to_id=m.location_to_id,
                lot_id=m.lot_id,
                reason_code=m.reason_code,
                document_id=document_id,
                line_id=m.line_id,
                user_id=user_id,
                occurred_at=occurred_at,
                idempotency_key=idempotency_key,
                reverses_move_id=m.reverses_move_id,
                created_at=utcnow(),
            )
        )
        return move_id

    @staticmethod
    async def refresh_stats(
        session: AsyncSession, item_ids: Sequence[UUID], now: datetime
    ) -> list[StatRow]:
        """Upsert `item_stat` of the items from their internal balances; rows after the
        update with the `low_since` from before it."""
        if not item_ids:
            return []
        result = await session.execute(_REFRESH_STATS, {"ids": list(item_ids), "now": now})
        return [
            StatRow(item_id=r.item_id, available=r.available, low_since=r.low_since) for r in result
        ]

    @staticmethod
    async def set_low_since(
        session: AsyncSession, tenant_id: UUID, changes: Mapping[UUID, datetime | None]
    ) -> None:
        for item_id in sorted(changes):
            await session.execute(
                update(ItemStat)
                .where(ItemStat.tenant_id == tenant_id, ItemStat.item_id == item_id)
                .values(low_since=changes[item_id])
                .execution_options(synchronize_session=False)
            )

    @staticmethod
    async def moves_for_document(session: AsyncSession, document_id: UUID) -> list[OriginalMove]:
        """The document's moves in the order of their lines (`line_no`)."""
        m = StockMove.__table__.c
        stmt = (
            select(
                m.id,
                m.line_id,
                m.item_id,
                m.qty_base,
                m.qty_display,
                m.uom_code,
                m.uom_factor_snapshot,
                m.location_from_id,
                m.location_to_id,
                m.reason_code,
            )
            .join(_document_line, _document_line.c.id == m.line_id)
            .where(m.document_id == document_id)
            .order_by(_document_line.c.line_no, m.id)
        )
        return [OriginalMove(**r._mapping) for r in (await session.execute(stmt)).all()]
