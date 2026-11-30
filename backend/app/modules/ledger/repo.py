"""Data access for `location`, `stock_move` and `item_stat`; RLS scopes every query to the
bound tenant."""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from datetime import datetime
from typing import TYPE_CHECKING, NamedTuple
from uuid import UUID

from sqlalchemy import (
    DateTime,
    Integer,
    Uuid,
    bindparam,
    case,
    column,
    func,
    select,
    table,
    text,
)
from sqlalchemy.dialects.postgresql import ARRAY, insert

from app.modules.ledger.models import Location, StockBalance, StockMove
from app.modules.ledger.types import BalanceRow, OriginalMove, StatRow
from app.platform.clock import utcnow
from app.platform.ids import uuid7

if TYPE_CHECKING:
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


_SET_LOW_SINCE = text(
    """
    UPDATE item_stat s SET low_since = u.since
      FROM unnest(:ids, :since) AS u(item_id, since)
     WHERE s.tenant_id = :tenant_id AND s.item_id = u.item_id
    """
).bindparams(
    bindparam("tenant_id", type_=Uuid),
    bindparam("ids", type_=ARRAY(Uuid)),
    bindparam("since", type_=ARRAY(DateTime(timezone=True))),
)

# Core stub for the documents module's `document_line` (read-only: the line order of a
# document's moves); the ledger imports no other module (D10).
_document_line = table("document_line", column("id", Uuid), column("line_no", Integer))


class LocationKindRow(NamedTuple):
    id: UUID
    kind: str
    is_default: bool
    is_system: bool


class LocationRepo:
    @staticmethod
    async def kinds(session: AsyncSession) -> list[LocationKindRow]:
        """`(id, kind, is_default, is_system)` of every location, without hydrating entities
        (a posting needs only these four columns, and a warehouse has one row per slot)."""
        stmt = select(Location.id, Location.kind, Location.is_default, Location.is_system)
        return [LocationKindRow(*r) for r in (await session.execute(stmt)).all()]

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


# Backlog W2: a location and every descendant (RLS scopes the recursion to the tenant).
_SUBTREE = text(
    """
    WITH RECURSIVE t AS (
        SELECT id FROM location WHERE id = :root
        UNION ALL
        SELECT l.id FROM location l JOIN t ON l.parent_id = t.id
    )
    SELECT id FROM t
    """
)


class LocationLookup(NamedTuple):
    id: UUID
    kind: str
    is_active: bool


class LocationQueries:
    """Location reads and writes beyond the default rows (backlog W2)."""

    @staticmethod
    async def list_filtered(
        session: AsyncSession, parent_id: UUID | None, include_retired: bool
    ) -> list[Location]:
        stmt = select(Location).order_by(
            case((Location.is_default.is_(True), 0), else_=1),
            Location.kind,
            Location.name,
            Location.id,
        )
        if parent_id is not None:
            stmt = stmt.where(Location.parent_id == parent_id)
        if not include_retired:
            stmt = stmt.where(Location.is_active.is_(True))
        return list(await session.scalars(stmt))

    @staticmethod
    async def get(
        session: AsyncSession, location_id: UUID, *, for_update: bool = False
    ) -> Location | None:
        stmt = select(Location).where(Location.id == location_id)
        if for_update:
            stmt = stmt.with_for_update()
        return await session.scalar(stmt)

    @staticmethod
    async def lookup(
        session: AsyncSession, ids: Sequence[UUID], *, for_share: bool
    ) -> list[LocationLookup]:
        """`(id, kind, is_active)` of the ids that exist, in id order; `FOR SHARE` locks them
        (a posting against a concurrent retire)."""
        if not ids:
            return []
        stmt = (
            select(Location.id, Location.kind, Location.is_active)
            .where(Location.id.in_(ids))
            .order_by(Location.id)
        )
        if for_share:
            stmt = stmt.with_for_update(read=True)
        return [LocationLookup(*r) for r in (await session.execute(stmt)).all()]

    @staticmethod
    async def subtree_ids(session: AsyncSession, root: UUID) -> list[UUID]:
        return list((await session.execute(_SUBTREE, {"root": root})).scalars())

    @staticmethod
    async def lock_many(session: AsyncSession, ids: Sequence[UUID]) -> list[Location]:
        """`FOR UPDATE` in id order (the posting locks `FOR SHARE` in the same order)."""
        if not ids:
            return []
        stmt = select(Location).where(Location.id.in_(ids)).order_by(Location.id).with_for_update()
        return list(await session.scalars(stmt))

    @staticmethod
    async def slots(
        session: AsyncSession, warehouse_id: UUID, *, for_update: bool
    ) -> list[Location]:
        """Every slot of the warehouse, active or retired, in id order."""
        stmt = (
            select(Location)
            .where(Location.parent_id == warehouse_id, Location.rack_id.is_not(None))
            .order_by(Location.id)
        )
        if for_update:
            stmt = stmt.with_for_update()
        return list(await session.scalars(stmt))

    @staticmethod
    async def stocked(
        session: AsyncSession, location_ids: Sequence[UUID]
    ) -> dict[UUID, list[UUID]]:
        """`{location_id: [item_id, ...]}` for the locations with a non-zero balance."""
        if not location_ids:
            return {}
        b = StockBalance
        stmt = (
            select(b.location_id, b.item_id)
            .where(b.location_id.in_(location_ids))
            .group_by(b.location_id, b.item_id)
            .having(func.sum(b.on_hand) != 0)
            .order_by(b.location_id, b.item_id)
        )
        out: dict[UUID, list[UUID]] = {}
        for loc, item in (await session.execute(stmt)).all():
            out.setdefault(loc, []).append(item)
        return out

    @staticmethod
    async def balances(
        session: AsyncSession, location_ids: Sequence[UUID], item_id: UUID | None
    ) -> list[BalanceRow]:
        """Non-zero balances at the locations (lots summed), by item then location."""
        if not location_ids:
            return []
        b = StockBalance
        stmt = (
            select(b.item_id, b.location_id, func.sum(b.on_hand))
            .where(b.location_id.in_(location_ids))
            .group_by(b.item_id, b.location_id)
            .having(func.sum(b.on_hand) != 0)
            .order_by(b.item_id, b.location_id)
        )
        if item_id is not None:
            stmt = stmt.where(b.item_id == item_id)
        return [BalanceRow(r[0], r[1], r[2]) for r in (await session.execute(stmt)).all()]


class LedgerRepo:
    @staticmethod
    async def insert_moves(
        session: AsyncSession,
        moves: Sequence[MovePlan],
        *,
        tenant_id: UUID,
        document_id: UUID,
        user_id: UUID,
        occurred_at: datetime,
    ) -> list[UUID]:
        """Append the `stock_move` rows (the table is insert-only) in one multi-row INSERT and
        return their ids in the order of `moves`."""
        if not moves:
            return []
        now = utcnow()
        ids = [uuid7() for _ in moves]
        rows = [
            {
                "id": move_id,
                "tenant_id": tenant_id,
                "item_id": m.item_id,
                "qty_base": m.qty_base,
                "uom_code": m.uom_code,
                "uom_factor_snapshot": m.uom_factor_snapshot,
                "qty_display": m.qty_display,
                "location_from_id": m.location_from_id,
                "location_to_id": m.location_to_id,
                "lot_id": m.lot_id,
                "reason_code": m.reason_code,
                "document_id": document_id,
                "line_id": m.line_id,
                "user_id": user_id,
                "occurred_at": occurred_at,
                "idempotency_key": f"{document_id}:{m.line_id}",
                "reverses_move_id": m.reverses_move_id,
                "created_at": now,
            }
            for move_id, m in zip(ids, moves, strict=True)
        ]
        await session.execute(insert(StockMove).values(rows))
        return ids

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
        """One `UPDATE ... FROM unnest(...)` for every changed item (typed arrays, so a NULL
        `low_since` needs no cast)."""
        if not changes:
            return
        order = sorted(changes)
        await session.execute(
            _SET_LOW_SINCE,
            {"tenant_id": tenant_id, "ids": order, "since": [changes[i] for i in order]},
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
