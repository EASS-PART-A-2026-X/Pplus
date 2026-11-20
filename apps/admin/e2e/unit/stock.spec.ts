import { expect, test } from '@playwright/test';
import type { Item, Move } from '@/api/client';
import { dayKey } from '@/lib/format';
import {
  coverageByItem,
  dailyOnHand,
  factorFromStat,
  seriesByItem,
  signedBase,
  signedDisplay,
  stockState,
  withRunningBalance,
} from '@/lib/stock';

const MAIN = 'main';
const SHELF = 'shelf';
const SUP = 'sup';
const CUS = 'cus';
const internal = new Set([MAIN, SHELF]);
const DAY = 86_400_000;

let n = 0;
function move(p: Partial<Move> & { from: string; to: string; qty: number; daysAgo?: number }): Move {
  n += 1;
  return {
    id: `m${String(n).padStart(3, '0')}`,
    document_id: `d${n}`,
    document_kind: 'receipt',
    document_number: null,
    item_id: 'i1',
    line_id: `l${n}`,
    location_from_id: p.from,
    location_to_id: p.to,
    lot_id: null,
    occurred_at: new Date(Date.now() - (p.daysAgo ?? 0) * DAY).toISOString(),
    qty_base: String(p.qty),
    qty_display: String(p.qty / 10),
    reason_code: null,
    reverses_move_id: null,
    uom_code: 'carton',
    uom_factor_snapshot: '10',
    user_id: 'u',
    ...p,
  } as Move;
}

function item(p: { id?: string; on_hand: number; available?: number; on_hand_display?: number; reorder?: number; display?: string; base?: string }): Item {
  return {
    id: p.id ?? 'i1',
    reorder_point: String(p.reorder ?? 0),
    display_uom_code: p.display ?? 'unit',
    base_uom_code: p.base ?? 'unit',
    stat: {
      on_hand: String(p.on_hand),
      available: String(p.available ?? p.on_hand),
      on_hand_display: String(p.on_hand_display ?? p.on_hand),
    },
  } as unknown as Item;
}

test.describe('signed quantities', () => {
  test('into the warehouse is +, out is −, transfers and external hops are 0', () => {
    expect(signedBase(move({ from: SUP, to: MAIN, qty: 100 }), internal)).toBe(100);
    expect(signedBase(move({ from: MAIN, to: CUS, qty: 40 }), internal)).toBe(-40);
    expect(signedBase(move({ from: MAIN, to: SHELF, qty: 7 }), internal)).toBe(0);
    expect(signedBase(move({ from: SUP, to: CUS, qty: 7 }), internal)).toBe(0);
  });
  test('the display quantity takes the same sign', () => {
    expect(signedDisplay(move({ from: MAIN, to: CUS, qty: 40 }), internal)).toBe(-4);
    expect(signedDisplay(move({ from: SUP, to: MAIN, qty: 40 }), internal)).toBe(4);
  });
});

test('running balance walks back from today’s on-hand, newest first', () => {
  const ms = [
    move({ from: SUP, to: MAIN, qty: 100, daysAgo: 3 }),
    move({ from: MAIN, to: CUS, qty: 30, daysAgo: 2 }),
    move({ from: MAIN, to: CUS, qty: 20, daysAgo: 1 }),
  ];
  const rows = withRunningBalance(ms, 50, internal);
  expect(rows.map((r) => [r.delta, r.after])).toEqual([
    [-20, 50],
    [-30, 70],
    [100, 100],
  ]);
});

test('daily on-hand: oldest first, ends at today, with gross in/out', () => {
  const ms = [move({ from: SUP, to: MAIN, qty: 100, daysAgo: 2 }), move({ from: MAIN, to: CUS, qty: 30, daysAgo: 1 }), move({ from: MAIN, to: CUS, qty: 10, daysAgo: 1 })];
  const days = dailyOnHand(ms, 60, internal, 4);
  expect(days).toHaveLength(4);
  expect(days.at(-1)!.day).toBe(dayKey(new Date()));
  expect(days.map((d) => d.onHand)).toEqual([0, 100, 60, 60]);
  expect(days[1]!.in).toBe(100);
  expect(days[2]!.out).toBe(40);
});

test.describe('coverage', () => {
  test('demand counts shipments only; reversals give back', () => {
    const ms = [
      move({ from: MAIN, to: CUS, qty: 300, document_kind: 'shipment' }),
      move({ from: CUS, to: MAIN, qty: 60, document_kind: 'shipment', reverses_move_id: 'x' }),
      move({ from: MAIN, to: 'adj', qty: 500, document_kind: 'adjustment' }),
      move({ from: SUP, to: MAIN, qty: 900, document_kind: 'receipt' }),
    ];
    const cov = coverageByItem(ms, [item({ on_hand: 480 })], internal, 30).get('i1')!;
    expect(cov.shippedBase).toBe(240);
    expect(cov.dailyDemand).toBe(8);
    expect(cov.daysLeft).toBe(60);
  });
  test('no shipments → days left is null; net returns never go negative', () => {
    const ms = [move({ from: CUS, to: MAIN, qty: 60, document_kind: 'shipment' })];
    const cov = coverageByItem(ms, [item({ on_hand: 10 })], internal, 30).get('i1')!;
    expect(cov.shippedBase).toBe(0);
    expect(cov.daysLeft).toBeNull();
  });
});

test.describe('stock state', () => {
  test('out at or below zero, low under the reorder point, ok at or above it', () => {
    expect(stockState(item({ on_hand: 0, reorder: 10 }))).toBe('out');
    expect(stockState(item({ on_hand: 5, available: -1, reorder: 10 }))).toBe('out');
    expect(stockState(item({ on_hand: 9, reorder: 10 }))).toBe('low');
    expect(stockState(item({ on_hand: 10, reorder: 10 }))).toBe('ok');
    // Available, not on-hand, decides: reserved stock is not for sale.
    expect(stockState(item({ on_hand: 50, available: 5, reorder: 10 }))).toBe('low');
  });
});

test.describe('display factor from the stat', () => {
  test('same unit → 1; stock held → base/display; no stock → unknown', () => {
    expect(factorFromStat(item({ on_hand: 0 }))).toBe(1);
    expect(factorFromStat(item({ on_hand: 7500, on_hand_display: 30, display: 'carton' }))).toBe(250);
    expect(factorFromStat(item({ on_hand: 0, on_hand_display: 0, display: 'carton' }))).toBeNull();
  });
});

test('series per item uses each item’s own moves', () => {
  const ms = [move({ from: SUP, to: MAIN, qty: 5, daysAgo: 1 }), move({ from: SUP, to: MAIN, qty: 9, daysAgo: 1, item_id: 'i2' })];
  const s = seriesByItem(ms, [item({ on_hand: 5 }), item({ id: 'i2', on_hand: 9 }), item({ id: 'i3', on_hand: 3 })], internal, 3);
  expect(s.get('i1')).toEqual([0, 5, 5]);
  expect(s.get('i2')).toEqual([0, 9, 9]);
  expect(s.get('i3')).toEqual([3, 3, 3]);
});
