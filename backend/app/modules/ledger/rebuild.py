"""Ledger rebuild/compare (spec §7.4): recompute balances from `stock_move`, diff them
against `stock_balance`. Read-only: it never writes `stock_balance` (the ledger wins; a
drift is a bug report). RLS limits both tables to the tenant bound to the session.

One statement on purpose (ruling R41): at READ COMMITTED every statement takes its own
snapshot, so reading `stock_move` and `stock_balance` in two statements would report a
posting that commits in between as a (false) drift.
"""

from __future__ import annotations

from typing import TYPE_CHECKING

from sqlalchemy import text

from app.modules.ledger.schemas import DriftRow
from app.modules.ledger.types import SENTINEL_LOT

if TYPE_CHECKING:
    from sqlalchemy.ext.asyncio import AsyncSession

_DRIFT = text(
    """
    WITH ledger AS (
        SELECT item_id, location_id, lot_id, SUM(delta) AS on_hand
          FROM (SELECT item_id, location_to_id AS location_id,
                       COALESCE(lot_id, CAST(:no_lot AS uuid)) AS lot_id, qty_base AS delta
                  FROM stock_move
                UNION ALL
                SELECT item_id, location_from_id,
                       COALESCE(lot_id, CAST(:no_lot AS uuid)), -qty_base
                  FROM stock_move) m
         GROUP BY item_id, location_id, lot_id
    )
    SELECT COALESCE(l.item_id, b.item_id)         AS item_id,
           COALESCE(l.location_id, b.location_id) AS location_id,
           COALESCE(l.lot_id, b.lot_id)           AS lot_id,
           COALESCE(l.on_hand, 0)                 AS ledger_on_hand,
           COALESCE(b.on_hand, 0)                 AS balance_on_hand
      FROM ledger l
      FULL OUTER JOIN stock_balance b USING (item_id, location_id, lot_id)
     WHERE COALESCE(l.on_hand, 0) <> COALESCE(b.on_hand, 0)
     ORDER BY 1, 2, 3
    """
)


async def compute_drift(session: AsyncSession) -> list[DriftRow]:
    """Balances where the ledger and `stock_balance` disagree (a missing side counts as 0)."""
    rows = (await session.execute(_DRIFT, {"no_lot": str(SENTINEL_LOT)})).mappings().all()
    return [DriftRow.model_validate(dict(r)) for r in rows]
