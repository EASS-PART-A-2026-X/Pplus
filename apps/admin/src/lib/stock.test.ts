import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Item, Move } from '@/api/client';
import {
  coverageByItem,
  dailyOnHand,
  factorFromStat,
  seriesByItem,
  signedBase,
  signedDisplay,
  stockState,
  withRunningBalance,
} from './stock';

const INTERNAL = new Set(['WH', 'WH2']);

function move(p: Partial<Move> & { id: string }): Move {
  return {
    item_id: 'it1',
    location_from_id: 'EXT',
    location_to_id: 'WH',
    qty_base: '10',
    qty_display: '10',
    occurred_at: '2026-11-05T10:00:00Z',
    document_kind: 'receipt',
    ...p,
  } as unknown as Move;
}

function item(p: Partial<Item> & { id: string }): Item {
  return {
    base_uom_code: 'unit',
    display_uom_code: 'carton',
    reorder_point: '5',
    stat: { available: '0', on_hand: '0', on_hand_display: '0' },
    ...p,
  } as unknown as Item;
}

afterEach(() => vi.useRealTimers());

describe('signedBase', () => {
  it('into an internal location is positive, out of one is negative', () => {
    expect(signedBase(move({ id: 'a', location_from_id: 'EXT', location_to_id: 'WH' }), INTERNAL)).toBe(10);
    expect(signedBase(move({ id: 'b', location_from_id: 'WH', location_to_id: 'EXT' }), INTERNAL)).toBe(-10);
  });
  it('a transfer between two internal locations nets to zero', () => {
    expect(signedBase(move({ id: 'c', location_from_id: 'WH', location_to_id: 'WH2' }), INTERNAL)).toBe(0);
  });
  it('a move between two external locations nets to zero', () => {
    expect(signedBase(move({ id: 'd', location_from_id: 'EXT', location_to_id: 'EXT2' }), INTERNAL)).toBe(0);
  });
  it('treats a non-numeric quantity as zero', () => {
    expect(signedBase(move({ id: 'e', qty_base: 'x' }), INTERNAL)).toBe(0);
  });
});

describe('signedDisplay', () => {
  it('carries the sign of the base direction onto the display quantity', () => {
    expect(signedDisplay(move({ id: 'a', qty_display: '2' }), INTERNAL)).toBe(2);
    expect(signedDisplay(move({ id: 'b', location_from_id: 'WH', location_to_id: 'EXT', qty_display: '2' }), INTERNAL)).toBe(-2);
    expect(signedDisplay(move({ id: 'c', location_from_id: 'WH', location_to_id: 'WH2', qty_display: '2' }), INTERNAL)).toBe(0);
  });
});

describe('withRunningBalance', () => {
  it('lists moves newest first and walks the balance back from today', () => {
    const moves = [
      move({ id: 'm1', occurred_at: '2026-11-01T10:00:00Z', qty_base: '10' }), // +10
      move({ id: 'm2', occurred_at: '2026-11-03T10:00:00Z', location_from_id: 'WH', location_to_id: 'EXT', qty_base: '4' }), // -4
      move({ id: 'm3', occurred_at: '2026-11-02T10:00:00Z', qty_base: '1' }), // +1
    ];
    const rows = withRunningBalance(moves, 7, INTERNAL);
    expect(rows.map((r) => r.move.id)).toEqual(['m2', 'm3', 'm1']);
    expect(rows.map((r) => [r.delta, r.after])).toEqual([
      [-4, 7],
      [1, 11],
      [10, 10],
    ]);
  });
  it('breaks ties on the same instant by id, descending', () => {
    const t = '2026-11-01T10:00:00Z';
    const rows = withRunningBalance([move({ id: 'a', occurred_at: t }), move({ id: 'b', occurred_at: t })], 0, INTERNAL);
    expect(rows.map((r) => r.move.id)).toEqual(['b', 'a']);
  });
  it('does not mutate the caller array', () => {
    const moves = [move({ id: 'x', occurred_at: '2026-11-01T10:00:00Z' }), move({ id: 'y', occurred_at: '2026-11-02T10:00:00Z' })];
    withRunningBalance(moves, 0, INTERNAL);
    expect(moves.map((m) => m.id)).toEqual(['x', 'y']);
  });
});

describe('dailyOnHand', () => {
  it('reconstructs end-of-day on-hand for the last N days, oldest first, with gross in and out', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-05T12:00:00Z'));
    const today = '2026-11-05T10:00:00Z';
    const yesterday = '2026-11-04T10:00:00Z';
    const moves = [
      move({ id: 'in-today', occurred_at: today, qty_base: '6' }), // +6 today
      move({ id: 'out-today', occurred_at: today, location_from_id: 'WH', location_to_id: 'EXT', qty_base: '2' }), // -2 today
      move({ id: 'in-yday', occurred_at: yesterday, qty_base: '3' }), // +3 yesterday
    ];
    const series = dailyOnHand(moves, 10, INTERNAL, 2);
    expect(series.map((d) => d.day)).toEqual(['2026-11-04', '2026-11-05']);
    // End of 5 Nov is the figure today (10); 4 Nov is 10 - (6-2) = 6.
    expect(series.map((d) => d.onHand)).toEqual([6, 10]);
    expect(series.map((d) => [d.in, d.out])).toEqual([
      [3, 0],
      [6, 2],
    ]);
  });
  it('returns zeros for days with no moves and a single day window', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-05T12:00:00Z'));
    const series = dailyOnHand([], 4, INTERNAL, 1);
    expect(series).toHaveLength(1);
    expect(series[0]).toMatchObject({ onHand: 4, in: 0, out: 0 });
  });
});

describe('coverageByItem', () => {
  it('demand is shipments only; reversals add back; days left = available / daily demand', () => {
    const moves = [
      move({ id: 's1', item_id: 'a', document_kind: 'shipment', location_from_id: 'WH', location_to_id: 'EXT', qty_base: '30' }),
      // A reversed shipment keeps its kind and flips direction: 10 comes back in.
      move({ id: 's2', item_id: 'a', document_kind: 'shipment', location_from_id: 'EXT', location_to_id: 'WH', qty_base: '10' }),
      move({ id: 'x1', item_id: 'a', document_kind: 'reversal', location_from_id: 'WH', location_to_id: 'EXT', qty_base: '50' }),
      move({ id: 'r1', item_id: 'a', document_kind: 'receipt', qty_base: '999' }),
    ];
    const items = [item({ id: 'a', stat: { available: '40', on_hand: '40', on_hand_display: '40' } as Item['stat'] }), item({ id: 'b' })];
    const cov = coverageByItem(moves, items, INTERNAL, 10);
    expect(cov.get('a')).toEqual({ dailyDemand: 2, shippedBase: 20, daysLeft: 20 });
    expect(cov.get('b')).toEqual({ dailyDemand: 0, shippedBase: 0, daysLeft: null });
  });
  it('never reports negative shipped stock', () => {
    const moves = [move({ id: 'x', item_id: 'a', document_kind: 'shipment', qty_base: '5' })];
    const cov = coverageByItem(moves, [item({ id: 'a' })], INTERNAL, 5);
    expect(cov.get('a')!.shippedBase).toBe(0);
  });
});

describe('stockState', () => {
  it('out at zero or below, low under the reorder point, ok otherwise', () => {
    expect(stockState(item({ id: 'a', stat: { available: '0' } as Item['stat'] }))).toBe('out');
    expect(stockState(item({ id: 'a', stat: { available: '-3' } as Item['stat'] }))).toBe('out');
    expect(stockState(item({ id: 'a', reorder_point: '5', stat: { available: '4' } as Item['stat'] }))).toBe('low');
    expect(stockState(item({ id: 'a', reorder_point: '5', stat: { available: '5' } as Item['stat'] }))).toBe('ok');
  });
});

describe('factorFromStat', () => {
  it('is 1 when display and base units are the same', () => {
    expect(factorFromStat(item({ id: 'a', display_uom_code: 'unit', base_uom_code: 'unit' }))).toBe(1);
  });
  it('is base / display when the item holds stock', () => {
    expect(factorFromStat(item({ id: 'a', stat: { on_hand: '500', on_hand_display: '2' } as Item['stat'] }))).toBe(250);
  });
  it('is null when there is no stock to read a factor from', () => {
    expect(factorFromStat(item({ id: 'a', stat: { on_hand: '0', on_hand_display: '0' } as Item['stat'] }))).toBeNull();
  });
});

describe('seriesByItem', () => {
  it('gives each item its own end-of-day series', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-05T12:00:00Z'));
    const moves = [move({ id: 'a1', item_id: 'a', occurred_at: '2026-11-05T09:00:00Z', qty_base: '5' })];
    const items = [item({ id: 'a', stat: { on_hand: '20' } as Item['stat'] }), item({ id: 'b', stat: { on_hand: '7' } as Item['stat'] })];
    const series = seriesByItem(moves, items, INTERNAL, 2);
    expect(series.get('a')).toEqual([15, 20]);
    expect(series.get('b')).toEqual([7, 7]);
  });
});
