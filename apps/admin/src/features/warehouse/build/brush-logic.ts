import { findRack, parseSlotKey, slotKey, slotsOf, type EditResult, type Item, type Layout, type SlotRef, type StockMap } from '../model';
import { accessPoint, dockPoint } from '../tools';

/*
 * Product brush: the pure rules behind painting products into slots (build/brush.tsx).
 * No three.js, no React — unit-tested in e2e/unit/warehouse-brush.spec.ts.
 */

export type PaintResult = EditResult & { changed?: number };

/**
 * Puts `itemId` into every slot of a stroke, or clears them with `null`. One result for the whole
 * stroke, so the page records it as one undo step. Slots that do not exist are skipped; a stroke
 * that changes nothing is refused (with a reason the page can toast).
 */
export function paintSlots(layout: Layout, keys: readonly string[], itemId: string | null): PaintResult {
  const assign = { ...layout.assign };
  let changed = 0;
  for (const key of new Set(keys)) {
    const ref = parseSlotKey(key);
    if (!ref || !hasSlot(layout, ref)) continue;
    const k = slotKey(ref);
    if (itemId === null) {
      if (assign[k]) {
        delete assign[k];
        changed += 1;
      }
    } else if (assign[k] !== itemId) {
      assign[k] = itemId;
      changed += 1;
    }
  }
  if (!changed) return { ok: false, reason: itemId === null ? 'אין שיבוצים לנקות כאן' : 'המוצר כבר משובץ בתאים האלה' };
  return { ok: true, layout: { ...layout, assign }, changed };
}

function hasSlot(layout: Layout, ref: SlotRef) {
  const r = findRack(layout, ref.rackId);
  return Boolean(r && ref.level >= 1 && ref.level <= r.levels && ref.bay >= 1 && ref.bay <= r.bays);
}

/**
 * A straight run along one level (the brush's Shift+drag): every bay between the anchor and the
 * pointer on the anchor's rack and level. A pointer on another rack or level keeps its bay only
 * when it is on the same rack; otherwise the run is just the anchor.
 */
export function lineKeys(layout: Layout, anchor: SlotRef, to: SlotRef | null): string[] {
  const r = findRack(layout, anchor.rackId);
  if (!r) return [];
  const end = to && to.rackId === anchor.rackId ? Math.min(r.bays, Math.max(1, to.bay)) : anchor.bay;
  const [a, b] = anchor.bay <= end ? [anchor.bay, end] : [end, anchor.bay];
  const out: string[] = [];
  for (let bay = a; bay <= b; bay++) out.push(slotKey({ rackId: r.id, level: anchor.level, bay }));
  return out;
}

/** How many slots an item still needs for its stock: ceil(onHand / capacity) less what it has, at least 1. */
export function slotsNeeded(layout: Layout, item: Pick<Item, 'id' | 'onHand'>): number {
  const have = Object.values(layout.assign).filter((id) => id === item.id).length;
  const want = Math.ceil(Math.max(0, item.onHand) / Math.max(1, layout.slotCapacity));
  return Math.max(1, want - have);
}

/**
 * Where a product dropped on `ref` goes: the slot itself, then the free bays next to it on the same
 * level, nearest first, never jumping over a taken bay — up to `n` slots.
 */
export function fillFrom(layout: Layout, ref: SlotRef, n: number): string[] {
  const r = findRack(layout, ref.rackId);
  if (!r || !hasSlot(layout, ref)) return [];
  const out = [slotKey(ref)];
  const free = (bay: number) => bay >= 1 && bay <= r.bays && !layout.assign[slotKey({ rackId: r.id, level: ref.level, bay })];
  let lo = ref.bay - 1;
  let hi = ref.bay + 1;
  let loOpen = true;
  let hiOpen = true;
  while (out.length < n && (loOpen || hiOpen)) {
    // Alternate: higher bay first, then lower, so the run grows around the drop point.
    if (hiOpen) {
      if (free(hi)) out.push(slotKey({ rackId: r.id, level: ref.level, bay: hi++ }));
      else hiOpen = false;
    }
    if (out.length >= n) break;
    if (loOpen) {
      if (free(lo)) out.push(slotKey({ rackId: r.id, level: ref.level, bay: lo-- }));
      else loOpen = false;
    }
  }
  return out;
}

/** Above this pick frequency (0..1 against the busiest item) an item counts as fast-moving. */
export const FAST = 0.34;
/** One level up costs as much as this many metres of walking. */
const LEVEL_COST = 3;

/**
 * Free slots ranked for an item, best first, `n` of them.
 *   - Fast movers (by `heat`, see tools.pickHeat) go near the dock — walking distance from the dock
 *     door to the bay's aisle point (Manhattan) — and low; slow movers go far and high, leaving the
 *     golden zone for the busy ones.
 *   - The item's slots stay together: racks where it already lives come first; then the best rack,
 *     filled from the best slot outward (same level first, nearest bay) before moving on.
 */
export function suggestSlots(
  layout: Layout,
  item: Pick<Item, 'id'>,
  _stock: StockMap,
  heat: ReadonlyMap<string, number> | null,
  n: number,
): string[] {
  if (n <= 0) return [];
  const dock = dockPoint(layout);
  const fast = (heat?.get(item.id) ?? 0) >= FAST;
  interface Cand {
    ref: SlotRef;
    key: string;
    score: number;
  }
  const byRack = new Map<string, Cand[]>();
  const all: Cand[] = [];
  for (const r of layout.racks) {
    const list: Cand[] = [];
    for (const ref of slotsOf(r)) {
      const key = slotKey(ref);
      if (layout.assign[key]) continue;
      const a = accessPoint(r, ref.bay, dock.x, dock.z);
      const walk = Math.abs(a.x - dock.x) + Math.abs(a.z - dock.z);
      const cost = walk + (ref.level - 1) * LEVEL_COST;
      const c = { ref, key, score: fast ? cost : -cost };
      list.push(c);
      all.push(c);
    }
    if (list.length) byRack.set(r.id, list);
  }
  all.sort((a, b) => a.score - b.score);

  // Racks the item already lives on, in the order of its best existing slot.
  const home: string[] = [];
  for (const [k, id] of Object.entries(layout.assign)) {
    if (id !== item.id) continue;
    const ref = parseSlotKey(k);
    if (ref && byRack.has(ref.rackId) && !home.includes(ref.rackId)) home.push(ref.rackId);
  }

  const out: string[] = [];
  const taken = new Set<string>();
  const fillRack = (rackId: string, anchor: SlotRef) => {
    const list = (byRack.get(rackId) ?? []).filter((c) => !taken.has(c.key));
    list.sort(
      (a, b) =>
        Math.abs(a.ref.level - anchor.level) - Math.abs(b.ref.level - anchor.level) ||
        Math.abs(a.ref.bay - anchor.bay) - Math.abs(b.ref.bay - anchor.bay) ||
        a.score - b.score,
    );
    for (const c of list) {
      if (out.length >= n) return;
      out.push(c.key);
      taken.add(c.key);
    }
  };

  for (const rackId of home) {
    if (out.length >= n) break;
    // Anchor next to the item's own slots on that rack (its lowest one).
    const own = Object.entries(layout.assign)
      .filter(([, id]) => id === item.id)
      .map(([k]) => parseSlotKey(k))
      .filter((s): s is SlotRef => !!s && s.rackId === rackId)
      .sort((a, b) => a.level - b.level || a.bay - b.bay)[0]!;
    fillRack(rackId, own);
  }
  for (const c of all) {
    if (out.length >= n) break;
    if (taken.has(c.key)) continue;
    fillRack(c.ref.rackId, c.ref);
  }
  return out;
}
