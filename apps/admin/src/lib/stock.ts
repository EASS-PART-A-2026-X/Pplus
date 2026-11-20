import type { Item, Move } from '@/api/client';
import { dayKey, num } from './format';

/**
 * A move's quantity is unsigned; its direction is where it goes. Into an internal (warehouse)
 * location is +, out of one is −. Both sides internal (a transfer) nets to 0 for the item.
 */
export function signedBase(m: Move, internal: Set<string>): number {
  const q = num(m.qty_base);
  const into = internal.has(m.location_to_id);
  const outOf = internal.has(m.location_from_id);
  return into === outOf ? 0 : into ? q : -q;
}
export function signedDisplay(m: Move, internal: Set<string>): number {
  const s = Math.sign(signedBase(m, internal));
  return s * num(m.qty_display);
}

/** Moves newest-first with the on-hand balance right after each one, walking back from today's figure. */
export function withRunningBalance(moves: Move[], onHandBase: number, internal: Set<string>) {
  const sorted = [...moves].sort((a, b) => b.occurred_at.localeCompare(a.occurred_at) || b.id.localeCompare(a.id));
  let after = onHandBase;
  return sorted.map((m) => {
    const delta = signedBase(m, internal);
    const row = { move: m, delta, after };
    after -= delta;
    return row;
  });
}

/** End-of-day on-hand for the last `days` days (oldest first), reconstructed from moves. */
export function dailyOnHand(moves: Move[], onHandBase: number, internal: Set<string>, days: number) {
  const byDay = new Map<string, number>();
  for (const m of moves) {
    const k = dayKey(m.occurred_at);
    byDay.set(k, (byDay.get(k) ?? 0) + signedBase(m, internal));
  }
  const out: { day: string; date: Date; onHand: number; in: number; out: number }[] = [];
  let level = onHandBase;
  const today = new Date();
  for (let i = 0; i < days; i++) {
    const d = new Date(today.getTime() - i * 86_400_000);
    const k = dayKey(d);
    out.push({ day: k, date: d, onHand: level, in: 0, out: 0 });
    level -= byDay.get(k) ?? 0;
  }
  // Second pass for gross in/out per day.
  const idx = new Map(out.map((r, i) => [r.day, i]));
  for (const m of moves) {
    const i = idx.get(dayKey(m.occurred_at));
    if (i === undefined) continue;
    const s = signedBase(m, internal);
    const row = out[i]!;
    if (s > 0) row.in += s;
    else row.out -= s;
  }
  return out.reverse();
}

export type Coverage = {
  /** Average base units shipped per calendar day over the window. */
  dailyDemand: number;
  /** Days the available quantity lasts at that pace; null when nothing shipped. */
  daysLeft: number | null;
  shippedBase: number;
};

/** Demand = shipments only (adjustments are corrections, not demand). */
export function coverageByItem(moves: Move[], items: Item[], internal: Set<string>, windowDays: number) {
  const shipped = new Map<string, number>();
  for (const m of moves) {
    if (m.document_kind !== 'shipment') continue;
    const s = signedBase(m, internal);
    shipped.set(m.item_id, (shipped.get(m.item_id) ?? 0) - s); // reversals add back
  }
  const out = new Map<string, Coverage>();
  for (const it of items) {
    const sb = Math.max(0, shipped.get(it.id) ?? 0);
    const daily = sb / windowDays;
    const avail = num(it.stat.available);
    out.set(it.id, { dailyDemand: daily, shippedBase: sb, daysLeft: daily > 0 ? avail / daily : null });
  }
  return out;
}

export type StockState = 'out' | 'low' | 'ok';
export function stockState(it: Item): StockState {
  const avail = num(it.stat.available);
  if (avail <= 0) return 'out';
  if (avail < num(it.reorder_point)) return 'low';
  return 'ok';
}

/** Base → display factor read off the item's own stat, when it holds stock (display = base / factor). */
export function factorFromStat(it: Item): number | null {
  if (it.display_uom_code === it.base_uom_code) return 1;
  const base = num(it.stat.on_hand);
  const disp = num(it.stat.on_hand_display);
  return base > 0 && disp > 0 ? base / disp : null;
}

/** End-of-day on-hand per item for the last `days` days (oldest first), in base units. */
export function seriesByItem(moves: Move[], items: Item[], internal: Set<string>, days: number) {
  const byItem = new Map<string, Move[]>();
  for (const m of moves) {
    const list = byItem.get(m.item_id);
    if (list) list.push(m);
    else byItem.set(m.item_id, [m]);
  }
  const out = new Map<string, number[]>();
  for (const it of items) {
    out.set(
      it.id,
      dailyOnHand(byItem.get(it.id) ?? [], num(it.stat.on_hand), internal, days).map((d) => d.onHand),
    );
  }
  return out;
}
