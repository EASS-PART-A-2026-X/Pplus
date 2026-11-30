/**
 * Customer and supplier figures (PRT-2, PRT-3, PRT-6): pure functions over document summaries and
 * ledger moves, unit-tested in e2e/unit/partners.spec.ts.
 *
 * Quantities stay decimal strings: sums go through `addDec` (exact, BigInt-scaled), never floats.
 */
import type { DocSummary, Move } from '@/api/client';
import { dayKey } from '@/lib/format';

const DAY = 86_400_000;

/* ── exact decimal sums ───────────────────────────────────────────────── */

function parseDec(s: string): [bigint, number] {
  const t = s.trim();
  const neg = t.startsWith('-');
  const u = neg || t.startsWith('+') ? t.slice(1) : t;
  const [i = '0', f = ''] = u.split('.');
  if (!/^\d*$/.test(i) || !/^\d*$/.test(f)) return [0n, 0];
  const v = BigInt(`${i || '0'}${f}`);
  return [neg ? -v : v, f.length];
}

function formatDec(v: bigint, scale: number): string {
  const neg = v < 0n;
  const digits = (neg ? -v : v).toString().padStart(scale + 1, '0');
  const int = digits.slice(0, digits.length - scale);
  const frac = scale ? digits.slice(digits.length - scale).replace(/0+$/, '') : '';
  const out = frac ? `${int}.${frac}` : int;
  return neg && out !== '0' ? `-${out}` : out;
}

/** "1.5" + "2.25" = "3.75", exactly. */
export function addDec(a: string, b: string): string {
  const [x, sx] = parseDec(a);
  const [y, sy] = parseDec(b);
  const s = Math.max(sx, sy);
  return formatDec(x * 10n ** BigInt(s - sx) + y * 10n ** BigInt(s - sy), s);
}

export const negDec = (a: string): string => (a.trim().startsWith('-') ? a.trim().slice(1) : a === '0' ? a : `-${a.trim()}`);
export const isPositiveDec = (a: string): boolean => parseDec(a)[0] > 0n;

/* ── days ─────────────────────────────────────────────────────────────── */

/** Calendar day number (Israel time) — differences between two of them are whole days. */
export const dayNumber = (d: string | Date | number): number => {
  const [y, m, day] = dayKey(new Date(d)).split('-').map(Number);
  return Math.round(Date.UTC(y!, m! - 1, day!) / DAY);
};

/** Whole calendar days from `iso` to `now` (0 = today). */
export const daysSince = (iso: string, now: Date | number = Date.now()): number => dayNumber(now) - dayNumber(iso);

/** "יום" / "יומיים" / "5 ימים". */
export function daysText(n: number): string {
  const a = Math.abs(n);
  return a === 1 ? 'יום' : a === 2 ? 'יומיים' : `${a} ימים`;
}

/** "היום", "אתמול", "לפני 3 ימים", "לפני שבועיים", "לפני 4 חודשים", "לפני שנה". */
export function fmtAgo(iso: string, now: Date | number = Date.now()): string {
  const n = daysSince(iso, now);
  if (n <= 0) return 'היום';
  if (n === 1) return 'אתמול';
  if (n === 2) return 'לפני יומיים';
  if (n < 14) return `לפני ${n} ימים`;
  if (n < 60) {
    const w = Math.round(n / 7);
    return w === 2 ? 'לפני שבועיים' : `לפני ${w} שבועות`;
  }
  if (n < 365) {
    const m = Math.round(n / 30);
    return m === 2 ? 'לפני חודשיים' : `לפני ${m} חודשים`;
  }
  const y = Math.round(n / 365);
  return y === 1 ? 'לפני שנה' : y === 2 ? 'לפני שנתיים' : `לפני ${y} שנים`;
}

/* ── reversals ────────────────────────────────────────────────────────── */

/**
 * Documents that do not count as real deliveries: reversal documents and the documents they
 * reversed. Read off the moves (`reverses_move_id`), so it covers the moves' window only.
 */
export function cancelledDocs(moves: readonly Move[]): Set<string> {
  const docOfMove = new Map(moves.map((m) => [m.id, m.document_id] as const));
  const out = new Set<string>();
  for (const m of moves) {
    if (!m.reverses_move_id) continue;
    out.add(m.document_id);
    const orig = docOfMove.get(m.reverses_move_id);
    if (orig) out.add(orig);
  }
  return out;
}

/* ── activity per partner (lists) ─────────────────────────────────────── */

export type Activity = {
  /** Newest real delivery. */
  lastAt: string | null;
  /** Real deliveries in the window. */
  recent: number;
};

/**
 * Last delivery and the count in the last `windowDays`, per partner, from posted documents of one
 * kind. `skip` holds document ids that do not count (see `cancelledDocs`).
 */
export function activityByPartner(
  docs: readonly DocSummary[],
  skip: ReadonlySet<string>,
  windowDays: number,
  now: Date | number = Date.now(),
): Map<string, Activity> {
  const m = new Map<string, Activity>();
  for (const d of docs) {
    if (!d.partner_id || d.status !== 'posted' || skip.has(d.id)) continue;
    const cur = m.get(d.partner_id) ?? { lastAt: null, recent: 0 };
    if (!cur.lastAt || d.occurred_at > cur.lastAt) cur.lastAt = d.occurred_at;
    if (daysSince(d.occurred_at, now) < windowDays) cur.recent += 1;
    m.set(d.partner_id, cur);
  }
  return m;
}

/** A customer who has ordered before but not in the last `days` days (PRT-6). */
export const isDormant = (a: Activity | undefined, days = 60, now: Date | number = Date.now()): boolean =>
  Boolean(a?.lastAt) && daysSince(a!.lastAt!, now) >= days;

/* ── order rhythm (customer page) ─────────────────────────────────────── */

export type Cadence = {
  /** Average days between orders (one decimal). */
  everyDays: number;
  /** Days until the next order is due at that pace; negative = overdue. */
  nextInDays: number;
  /** Distinct order days the average is based on. */
  basis: number;
};

/** Average interval between order days and when the next one is due. Null with fewer than two days. */
export function cadence(dates: readonly string[], now: Date | number = Date.now()): Cadence | null {
  const days = [...new Set(dates.map(dayNumber))].sort((a, b) => a - b);
  if (days.length < 2) return null;
  const first = days[0]!;
  const last = days[days.length - 1]!;
  const every = (last - first) / (days.length - 1);
  return {
    everyDays: Math.round(every * 10) / 10,
    nextInDays: Math.round(last + every - dayNumber(now)),
    basis: days.length,
  };
}

/**
 * Real delivery dates per partner, newest first (the rhythm strip and the due lane). Same rules
 * as `activityByPartner`: posted only, `skip` (reversals and what they reversed) left out.
 */
export function deliveryDatesByPartner(docs: readonly DocSummary[], skip: ReadonlySet<string>): Map<string, string[]> {
  const m = new Map<string, string[]>();
  for (const d of docs) {
    if (!d.partner_id || d.status !== 'posted' || skip.has(d.id)) continue;
    m.set(d.partner_id, [...(m.get(d.partner_id) ?? []), d.occurred_at]);
  }
  for (const v of m.values()) v.sort((a, b) => b.localeCompare(a));
  return m;
}

/**
 * Where a customer stands against their own rhythm:
 *   'soon'   — the next order is due within `soonDays` (today included);
 *   'late'   — past the expected day;
 *   'lapsed' — late by more than twice the usual gap, so "late by 58 days" would mean nothing.
 */
export type Due = 'soon' | 'late' | 'lapsed';

export function dueOf(c: Cadence | null, soonDays = 7): Due | null {
  if (!c) return null;
  if (c.nextInDays < 0) return -c.nextInDays > 2 * c.everyDays ? 'lapsed' : 'late';
  return c.nextInDays <= soonDays ? 'soon' : null;
}

/** "באיחור של 5 ימים" / "צפוי בעוד 3 ימים" / "לא הזמינו 71 ימים" (lapsed counts from the last order). */
export function dueText(c: Cadence, lastAt: string, now: Date | number = Date.now()): string {
  const n = c.nextInDays;
  if (dueOf(c) === 'lapsed') return `לא הזמינו ${daysText(daysSince(lastAt, now))}`;
  if (n < 0) return `באיחור של ${daysText(n)}`;
  if (n === 0) return 'צפוי להזמין היום';
  if (n === 1) return 'צפוי להזמין מחר';
  return `צפוי בעוד ${daysText(n)}`;
}

/** Most urgent first: late (most overdue first), then due soon (soonest first), then lapsed. */
export function dueRank(c: Cadence): number {
  const d = dueOf(c);
  return d === 'late' ? c.nextInDays - 10_000 : d === 'soon' ? c.nextInDays : 10_000 - c.nextInDays;
}

/* ── the rhythm strip's geometry ──────────────────────────────────────── */

export type StripMarks = {
  /** Shipment days, as fractions of the width from the left edge (one per calendar day). */
  dots: { x: number; today: boolean }[];
  today: number;
  /** The expected next order, clamped inside the strip; null without a rhythm. */
  next: number | null;
  /** ±20% of the usual gap around the expected day (at least 2 days each side). */
  band: [number, number] | null;
};

/**
 * Positions on a strip that reads right to left like the page: `back` days ago at the right edge,
 * today, then `ahead` days of future at the left.
 */
export function stripMarks(
  dates: readonly string[],
  c: Cadence | null,
  now: Date | number = Date.now(),
  back = 90,
  ahead = 21,
): StripMarks {
  const span = back + ahead;
  const x = (daysAgo: number) => Math.min(1, Math.max(0, (daysAgo + ahead) / span));
  const days = [...new Set(dates.map((d) => daysSince(d, now)))].filter((n) => n >= 0 && n <= back);
  const out: StripMarks = { dots: days.map((n) => ({ x: x(n), today: n === 0 })), today: x(0), next: null, band: null };
  if (c) {
    const n = Math.max(-back, Math.min(c.nextInDays, ahead - 1));
    out.next = x(-n);
    const w = Math.max(2, Math.round(c.everyDays * 0.2));
    out.band = [x(-(n + w)), x(-(n - w))];
  }
  return out;
}

/** "בעוד ~5 ימים" / "מחר" / "היום" / "באיחור של ~3 ימים". */
export function nextOrderText(c: Cadence): string {
  const n = c.nextInDays;
  if (n === 0) return 'היום';
  if (n === 1) return 'מחר';
  return n > 0 ? `בעוד ~${daysText(n)}` : `באיחור של ~${daysText(n)}`;
}

/* ── quantities per item and per unit ─────────────────────────────────── */

export type ItemFlow = {
  item_id: string;
  /** Net base quantity (reversals subtract). */
  qtyBase: string;
  /** Net quantity per unit as entered on the lines. */
  byUnit: Map<string, string>;
  /** Documents the item appeared on. */
  docs: number;
  lastAt: string;
};

/**
 * What went to a customer (`direction: 'out'`) or came from a supplier (`'in'`), per item, from
 * the moves of that partner's documents. A move against the direction (a reversal) subtracts.
 */
export function flowByItem(
  moves: readonly Move[],
  docIds: ReadonlySet<string>,
  internal: ReadonlySet<string>,
  direction: 'in' | 'out',
): ItemFlow[] {
  const out = new Map<string, ItemFlow & { docSet: Set<string> }>();
  for (const m of moves) {
    if (!docIds.has(m.document_id)) continue;
    const into = internal.has(m.location_to_id);
    const outOf = internal.has(m.location_from_id);
    if (into === outOf) continue;
    const forward = direction === 'in' ? into : outOf;
    const cur = out.get(m.item_id) ?? { item_id: m.item_id, qtyBase: '0', byUnit: new Map(), docs: 0, lastAt: m.occurred_at, docSet: new Set() };
    cur.qtyBase = addDec(cur.qtyBase, forward ? m.qty_base : negDec(m.qty_base));
    cur.byUnit.set(m.uom_code, addDec(cur.byUnit.get(m.uom_code) ?? '0', forward ? m.qty_display : negDec(m.qty_display)));
    if (forward) cur.docSet.add(m.document_id);
    if (m.occurred_at > cur.lastAt) cur.lastAt = m.occurred_at;
    out.set(m.item_id, cur);
  }
  return [...out.values()]
    .map(({ docSet, ...f }) => ({ ...f, docs: docSet.size, byUnit: new Map([...f.byUnit].filter(([, q]) => isPositiveDec(q))) }))
    .filter((f) => isPositiveDec(f.qtyBase))
    .sort((a, b) => b.docs - a.docs || b.lastAt.localeCompare(a.lastAt));
}

/**
 * `flowByItem` for every partner at once (the lists' "main product" and "to reorder" columns):
 * each partner's posted documents of `docs`, against one shared list of moves.
 */
export function flowsByPartner(
  docs: readonly DocSummary[],
  moves: readonly Move[],
  internal: ReadonlySet<string>,
  direction: 'in' | 'out',
): Map<string, ItemFlow[]> {
  const partnerOf = new Map<string, string>();
  const docsOf = new Map<string, Set<string>>();
  for (const d of docs) {
    if (!d.partner_id || d.status !== 'posted') continue;
    partnerOf.set(d.id, d.partner_id);
    docsOf.set(d.partner_id, (docsOf.get(d.partner_id) ?? new Set()).add(d.id));
  }
  const movesOf = new Map<string, Move[]>();
  for (const m of moves) {
    const p = partnerOf.get(m.document_id);
    if (p) movesOf.set(p, [...(movesOf.get(p) ?? []), m]);
  }
  const out = new Map<string, ItemFlow[]>();
  for (const [p, ms] of movesOf) {
    const f = flowByItem(ms, docsOf.get(p)!, internal, direction);
    if (f.length) out.set(p, f);
  }
  return out;
}

/** Totals per unit over all items: [["carton", "6"], ["roll", "25"]], biggest count of lines first. */
export function totalsByUnit(flows: readonly ItemFlow[]): [string, string][] {
  const t = new Map<string, { qty: string; n: number }>();
  for (const f of flows)
    for (const [u, q] of f.byUnit) {
      const cur = t.get(u) ?? { qty: '0', n: 0 };
      t.set(u, { qty: addDec(cur.qty, q), n: cur.n + 1 });
    }
  return [...t].sort((a, b) => b[1].n - a[1].n).map(([u, v]) => [u, v.qty]);
}

/* ── contact links (PRT-4) ────────────────────────────────────────────── */

/** Digits for wa.me: Israeli numbers become 972…; "+44 20…" / "0044 20…" keep their country code. */
export function waNumber(phone: string): string | null {
  const t = phone.trim();
  let d = t.replace(/\D/g, '');
  if (!d) return null;
  if (t.startsWith('+')) {
    /* already international */
  } else if (d.startsWith('00')) d = d.slice(2);
  else if (d.startsWith('972')) {
    /* already international */
  } else if (d.startsWith('0')) d = `972${d.slice(1)}`;
  else if (d.length === 9 && d.startsWith('5')) d = `972${d}`;
  else return null;
  if (d.startsWith('9720')) d = `972${d.slice(4)}`;
  return d.length >= 10 && d.length <= 15 ? d : null;
}

/** WhatsApp only makes sense for a mobile number: Israeli 05x, or any foreign number. */
export function whatsappHref(phone: string): string | null {
  const d = waNumber(phone);
  if (!d) return null;
  if (d.startsWith('972') && !d.startsWith('9725')) return null;
  return `https://wa.me/${d}`;
}

export const telHref = (phone: string) => `tel:${phone.replace(/[^\d+\-]/g, '')}`;

/* ── validation (partner form, blur) ──────────────────────────────────── */

/** Israeli company / ID number: 9 digits with a check digit. */
export function validTaxId(v: string): boolean {
  if (!/^\d{9}$/.test(v)) return false;
  const sum = [...v].reduce((s, ch, i) => {
    const d = Number(ch) * ((i % 2) + 1);
    return s + (d > 9 ? d - 9 : d);
  }, 0);
  return sum % 10 === 0;
}

export const validPhone = (v: string) => /^\+?[0-9\- ]{7,20}$/.test(v);
export const validEmail = (v: string) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v);
