"""Balance arithmetic (pure) and the `stock_balance` statements of posting (spec 7.3).

Lock order (ADR 0002): every statement here visits the keys in sorted order, so two
postings touching the same rows never wait on each other in opposite order.
"""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from datetime import datetime
from decimal import Decimal
from typing import TYPE_CHECKING
from uuid import UUID

from sqlalchemy import ColumnElement, Uuid, and_, column, select, tuple_, update, values
from sqlalchemy.dialects.postgresql import insert

from app.modules.ledger.models import StockBalance
from app.modules.ledger.types import SENTINEL_LOT, BalanceKey, MovePlan, StatRow

if TYPE_CHECKING:
    from sqlalchemy.ext.asyncio import AsyncSession


def aggregate_by_balance_key(
    tenant_id: UUID, moves: Sequence[MovePlan]
) -> dict[BalanceKey, Decimal]:
    """Net quantity change per balance key, keys in sorted order (the lock order).

    Keys whose net is zero are kept: they still take the row lock.
    """
    deltas: dict[BalanceKey, Decimal] = {}
    for m in moves:
        lot = m.lot_id or SENTINEL_LOT
        src = BalanceKey(tenant_id, m.item_id, m.location_from_id, lot)
        dst = BalanceKey(tenant_id, m.item_id, m.location_to_id, lot)
        deltas[src] = deltas.get(src, Decimal(0)) - m.qty_base
        deltas[dst] = deltas.get(dst, Decimal(0)) + m.qty_base
    return {key: deltas[key] for key in sorted(deltas)}


def low_stock_changes(
    rows: Sequence[StatRow],
    reorder_points: Mapping[UUID, Decimal],
    now: datetime,
) -> tuple[dict[UUID, datetime | None], list[UUID]]:
    """New `low_since` per item whose value changes, and the items that just became low."""
    changes: dict[UUID, datetime | None] = {}
    became_low: list[UUID] = []
    for row in rows:
        point = reorder_points.get(row.item_id)
        if point is None:
            continue
        if row.available < point and row.low_since is None:
            changes[row.item_id] = now
            became_low.append(row.item_id)
        elif row.available >= point and row.low_since is not None:
            changes[row.item_id] = None
    return changes, became_low


def _is(key: BalanceKey) -> ColumnElement[bool]:
    return and_(
        StockBalance.tenant_id == key.tenant_id,
        StockBalance.item_id == key.item_id,
        StockBalance.location_id == key.location_id,
        StockBalance.lot_id == key.lot_id,
    )


async def ensure_rows(session: AsyncSession, keys: Sequence[BalanceKey], now: datetime) -> None:
    """Create the missing balance rows (on_hand 0) so the lock below always finds a row.

    One multi-row `INSERT ... ON CONFLICT DO NOTHING`, rows in sorted key order. An
    existing row is left alone and not locked.
    """
    if not keys:
        return
    await session.execute(
        insert(StockBalance)
        .values(
            [
                {
                    "tenant_id": k.tenant_id,
                    "item_id": k.item_id,
                    "location_id": k.location_id,
                    "lot_id": k.lot_id,
                    "on_hand": Decimal(0),
                    "version": 0,
                    "updated_at": now,
                }
                for k in sorted(keys)
            ]
        )
        .on_conflict_do_nothing()
    )


async def lock(session: AsyncSession, keys: Sequence[BalanceKey]) -> dict[BalanceKey, Decimal]:
    """`SELECT on_hand ... FOR UPDATE NOWAIT` of every key in one statement, ordered by key.

    `FOR UPDATE` locks rows after the sort (the LockRows node sits above Sort), so the locks
    are taken in the same sorted order as before. A row locked by another transaction raises
    SQLSTATE 55P03 at once (no waiting); the caller maps it to `409 stock.busy`.
    """
    if not keys:
        return {}
    wanted = sorted(keys)
    stmt = (
        select(
            StockBalance.tenant_id,
            StockBalance.item_id,
            StockBalance.location_id,
            StockBalance.lot_id,
            StockBalance.on_hand,
        )
        .where(
            tuple_(
                StockBalance.tenant_id,
                StockBalance.item_id,
                StockBalance.location_id,
                StockBalance.lot_id,
            ).in_(wanted)
        )
        .order_by(
            StockBalance.tenant_id,
            StockBalance.item_id,
            StockBalance.location_id,
            StockBalance.lot_id,
        )
        .with_for_update(nowait=True)
    )
    found = {BalanceKey(r[0], r[1], r[2], r[3]): r[4] for r in await session.execute(stmt)}
    missing = [k for k in wanted if k not in found]
    if missing:  # pragma: no cover - ensure_rows created them in this transaction
        msg = f"stock_balance row missing for {missing[0]}"
        raise RuntimeError(msg)
    return found


async def apply(session: AsyncSession, key: BalanceKey, delta: Decimal, now: datetime) -> None:
    """`on_hand += delta`, `version += 1` on a row this transaction has locked."""
    await session.execute(
        update(StockBalance)
        .where(_is(key))
        .values(
            on_hand=StockBalance.on_hand + delta,
            version=StockBalance.version + 1,
            updated_at=now,
        )
        .execution_options(synchronize_session=False)
    )


async def apply_many(
    session: AsyncSession, deltas: Mapping[BalanceKey, Decimal], now: datetime
) -> None:
    """`apply` for every key in one `UPDATE ... FROM (VALUES ...)` on rows this transaction
    has locked (one round trip instead of one per key)."""
    if not deltas:
        return
    v = values(
        column("tenant_id", Uuid),
        column("item_id", Uuid),
        column("location_id", Uuid),
        column("lot_id", Uuid),
        column("delta", StockBalance.on_hand.type),
        name="v",
    ).data([(k.tenant_id, k.item_id, k.location_id, k.lot_id, d) for k, d in deltas.items()])
    await session.execute(
        update(StockBalance)
        .where(
            StockBalance.tenant_id == v.c.tenant_id,
            StockBalance.item_id == v.c.item_id,
            StockBalance.location_id == v.c.location_id,
            StockBalance.lot_id == v.c.lot_id,
        )
        .values(
            on_hand=StockBalance.on_hand + v.c.delta,
            version=StockBalance.version + 1,
            updated_at=now,
        )
        .execution_options(synchronize_session=False)
    )
