/**
 * The quick-shipment panel's pure parts: lines, quantities, stock outlook, the draft kept in the
 * browser, and the request body. Unit-tested in ship-logic.test.ts.
 *
 * Quantities stay decimal strings end to end (what the API takes); sums go through `addDec`.
 * Floats appear only in the stock outlook, which is display (as in the document editor's lines).
 */
import type { Doc, Item } from '@/api/client';
import { fmtQty, toDateInput } from '@/lib/format';
import { addDec, isPositiveDec } from './stats';

export type ShipLine = { item_id: string; qty: string; uom_code: string };

/** Adds an item, or adds to its line when it is already on the shipment (one line per item). */
export function addLine(lines: readonly ShipLine[], add: ShipLine): ShipLine[] {
  const i = lines.findIndex((l) => l.item_id === add.item_id);
  if (i < 0) return [...lines, add];
  return lines.map((l, j) => (j === i ? { ...l, qty: addDec(l.qty, add.qty) } : l));
}

export const setLine = (lines: readonly ShipLine[], itemId: string, patch: Partial<ShipLine>): ShipLine[] =>
  lines.map((l) => (l.item_id === itemId ? { ...l, ...patch } : l));

export const removeLine = (lines: readonly ShipLine[], itemId: string): ShipLine[] => lines.filter((l) => l.item_id !== itemId);

/** −/+ by one, never below 1 (remove the line to drop it). A fraction steps to the next whole number down/up. */
export function stepQty(qty: string, dir: 1 | -1): string {
  const t = qty.trim();
  if (!isPositiveDec(t)) return '1';
  const [i = '0', f = ''] = t.split('.');
  const whole = BigInt(i || '0');
  const frac = /[1-9]/.test(f);
  const next = dir === 1 ? whole + 1n : frac ? whole : whole - 1n;
  return next < 1n ? '1' : next.toString();
}

/** What a typed quantity field holds: digits with at most one decimal point (3 places); '' while empty. */
export function cleanQty(input: string): string {
  const t = input.replace(/[^\d.]/g, '');
  const [i = '', ...rest] = t.split('.');
  return rest.length ? `${i}.${rest.join('').slice(0, 3)}` : i;
}

/** A shipment's lines as quantities to ship (the API signs shipment lines; the panel never does). */
export const linesFromDoc = (d: Pick<Doc, 'lines'>): ShipLine[] =>
  d.lines.reduce<ShipLine[]>((acc, l) => addLine(acc, { item_id: l.item_id, qty: l.qty.replace(/^-/, ''), uom_code: l.uom_code }), []);

/** "8 קרטונים, 4 גלילים" — totals per unit as entered, units never mixed. */
export function totalsText(lines: readonly ShipLine[]): string {
  const t = new Map<string, string>();
  for (const l of lines) if (isPositiveDec(l.qty)) t.set(l.uom_code, addDec(t.get(l.uom_code) ?? '0', l.qty));
  return [...t].map(([u, q]) => fmtQty(q, u)).join(', ');
}

/* ── stock ────────────────────────────────────────────────────────────── */

export type Outlook = {
  /** 'short': not enough on hand; 'low': ships, but drops below the reorder point. */
  tone: 'ok' | 'low' | 'short';
  /** On hand after the shipment, in base units (negative when short). */
  afterBase: number;
};

export function outlook(onHandBase: number, shipBase: number, reorderBase: number): Outlook {
  const afterBase = onHandBase - shipBase;
  return { afterBase, tone: afterBase < 0 ? 'short' : reorderBase > 0 && afterBase < reorderBase ? 'low' : 'ok' };
}

/* ── finding items ────────────────────────────────────────────────────── */

const norm = (s: string) => s.toLowerCase().replace(/[×x*]/g, 'x').replace(/[״"׳']/g, '');

/** Active items matching every word of the query in name, SKU or barcode ("75x90 28"). An exact barcode wins. */
export function findItems(items: readonly Item[], q: string, limit = 8): Item[] {
  const words = norm(q).split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const active = items.filter((it) => it.is_active);
  const exact = active.find((it) => it.barcode && it.barcode === q.trim());
  if (exact) return [exact];
  return active.filter((it) => words.every((w) => norm(`${it.name_he} ${it.sku} ${it.barcode ?? ''}`).includes(w))).slice(0, limit);
}

/** The name without its spec tail, for tiles and toasts: "שקית אשפה 75×90 ס״מ". */
export const shortName = (name: string) => name.split(',')[0]!.trim();

/* ── the request ──────────────────────────────────────────────────────── */

export type ShipHead = { date: string; external_ref: string; notes: string };

export const emptyHead = (now: Date = new Date()): ShipHead => ({ date: toDateInput(now), external_ref: '', notes: '' });

/** Today keeps the real time; another day is noon Israel time (the editor's rule). */
export function occurredAt(date: string, now: Date = new Date()): string | undefined {
  if (!date) return undefined;
  return date === toDateInput(now) ? now.toISOString() : new Date(`${date}T12:00:00+02:00`).toISOString();
}

export function shipmentBody(customerId: string, head: ShipHead, lines: readonly ShipLine[], now: Date = new Date()) {
  const at = occurredAt(head.date, now);
  return {
    customer_id: customerId,
    external_ref: head.external_ref.trim() || null,
    notes: head.notes.trim() || null,
    ...(at ? { occurred_at: at } : {}),
    lines: lines.filter((l) => isPositiveDec(l.qty)).map((l) => ({ item_id: l.item_id, qty: l.qty, uom_code: l.uom_code, note: null })),
  };
}

/* ── the draft kept in this browser (per customer, until posted) ─────── */

export const DRAFT_KEY = 'pplus.ship-draft.v1';
export type ShipDraft = { lines: ShipLine[]; head: ShipHead };

function readAll(): Record<string, ShipDraft> {
  try {
    const v: unknown = JSON.parse(sessionStorage.getItem(DRAFT_KEY) ?? '{}');
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, ShipDraft>) : {};
  } catch {
    return {};
  }
}

export function readDraft(customerId: string): ShipDraft | null {
  const d = readAll()[customerId];
  return d && Array.isArray(d.lines) && d.head && typeof d.head === 'object' ? d : null;
}

/** Saves the draft; an empty one (no lines, no details) is removed instead. */
export function writeDraft(customerId: string, draft: ShipDraft) {
  try {
    const all = readAll();
    if (draft.lines.length || draft.head.external_ref.trim() || draft.head.notes.trim()) all[customerId] = draft;
    else delete all[customerId];
    sessionStorage.setItem(DRAFT_KEY, JSON.stringify(all));
  } catch {
    /* storage blocked: the panel still works, the draft just isn't kept */
  }
}

export const clearDraft = (customerId: string) => writeDraft(customerId, { lines: [], head: emptyHead() });
