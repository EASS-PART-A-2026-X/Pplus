from __future__ import annotations

from datetime import UTC, datetime
from decimal import Decimal

from app.modules.ledger.balances import aggregate_by_balance_key, low_stock_changes
from app.modules.ledger.types import SENTINEL_LOT, BalanceKey, StatRow
from tests.unit._builders import MAIN, SUP, A, B, C, T, mp


def test_aggregate_nets_and_sorts_keys() -> None:
    moves = [
        mp(item=B, frm=SUP, to=MAIN, q="5"),
        mp(item=A, frm=SUP, to=MAIN, q="2"),
        mp(item=A, frm=SUP, to=MAIN, q="3"),
    ]
    deltas = aggregate_by_balance_key(T, moves)
    assert list(deltas) == sorted(deltas)
    assert len(deltas) == 4
    assert deltas[BalanceKey(T, A, MAIN, SENTINEL_LOT)] == Decimal("5")
    assert deltas[BalanceKey(T, A, SUP, SENTINEL_LOT)] == Decimal("-5")


def test_aggregate_keeps_zero_net_keys() -> None:
    moves = [mp(item=A, frm=SUP, to=MAIN, q="4"), mp(item=A, frm=MAIN, to=SUP, q="4")]
    deltas = aggregate_by_balance_key(T, moves)
    assert len(deltas) == 2
    assert set(deltas.values()) == {Decimal(0)}


def test_low_stock_changes_once_per_crossing() -> None:
    now = datetime(2026, 11, 8, tzinfo=UTC)
    rp = {A: Decimal("300"), B: Decimal("300"), C: Decimal("300")}
    rows = [
        StatRow(A, Decimal("250"), None),
        StatRow(B, Decimal("150"), now),
        StatRow(C, Decimal("400"), now),
    ]
    assert low_stock_changes(rows, rp, now) == ({A: now, C: None}, [A])


def test_low_stock_ignores_items_without_reorder_point() -> None:
    now = datetime(2026, 11, 8, tzinfo=UTC)
    assert low_stock_changes([StatRow(A, Decimal(-1), None)], {}, now) == ({}, [])
