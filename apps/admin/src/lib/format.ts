/** Formatting per 00-design-system §8: Intl he-IL, comma thousands, d.M.yyyy, Asia/Jerusalem. */

const TZ = 'Asia/Jerusalem';
const nf = new Intl.NumberFormat('he-IL', { maximumFractionDigits: 3 });
const nf1 = new Intl.NumberFormat('he-IL', { maximumFractionDigits: 1 });
const money = new Intl.NumberFormat('he-IL', { style: 'currency', currency: 'ILS', maximumFractionDigits: 2 });
const rtf = new Intl.RelativeTimeFormat('he', { numeric: 'auto' });

export const num = (v: string | number | null | undefined): number => {
  if (v === null || v === undefined || v === '') return 0;
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? n : 0;
};

export const fmtNum = (v: string | number | null | undefined) => nf.format(num(v));
export const fmtNum1 = (v: number) => nf1.format(v);
export const fmtMoney = (v: string | number) => money.format(num(v));
export const fmtSigned = (v: number) => (v > 0 ? `+${nf.format(v)}` : v < 0 ? `−${nf.format(-v)}` : '0');

/** Unit names. The backend stores one name per unit; Hebrew needs singular, plural and a table short form. */
const UNIT_FORMS: Record<string, { one: string; many: string; short: string }> = {
  unit: { one: 'יחידה', many: 'יח׳', short: 'יח׳' },
  roll: { one: 'גליל', many: 'גלילים', short: 'גל׳' },
  carton: { one: 'קרטון', many: 'קרטונים', short: 'קר׳' },
  pallet: { one: 'משטח', many: 'משטחים', short: 'מש׳' },
  kg: { one: 'ק״ג', many: 'ק״ג', short: 'ק״ג' },
};
let customNames: Record<string, string> = {};
export const registerUomNames = (names: Record<string, string>) => {
  customNames = names;
};
export function unitName(code: string, qty = 2, short = false): string {
  const f = UNIT_FORMS[code];
  if (!f) return customNames[code] ?? code;
  if (short) return f.short;
  return Math.abs(qty) === 1 ? f.one : f.many;
}

/** Warehouse cells: "תא אחד", "3 תאים" (Hebrew uses no numeral for one). */
export const fmtCells = (n: number) => (n === 1 ? 'תא אחד' : `${fmtNum(n)} תאים`);

/** "1,240 קרטונים" — quantities are always shown with their unit (00 §8). */
export const fmtQty = (v: string | number, code: string, short = false) =>
  `${fmtNum(v)} ${unitName(code, num(v), short)}`;

/** Breaks a base quantity into the item's units, largest first: 604 rolls → "1 משטח, 12 קרטונים, 4 גלילים". */
export function breakdown(
  qtyBase: number,
  units: { uom_code: string; factor_to_base: string }[],
): { code: string; qty: number }[] {
  const sorted = [...units].sort((a, b) => num(b.factor_to_base) - num(a.factor_to_base));
  let rest = Math.abs(qtyBase);
  const out: { code: string; qty: number }[] = [];
  for (const u of sorted) {
    const f = num(u.factor_to_base);
    if (f <= 0) continue;
    const q = Math.floor(rest / f + 1e-9);
    if (q > 0) {
      out.push({ code: u.uom_code, qty: q });
      rest -= q * f;
    }
  }
  return out;
}

const dShort = new Intl.DateTimeFormat('he-IL', { timeZone: TZ, day: 'numeric', month: 'numeric' });
const dLong = new Intl.DateTimeFormat('he-IL', { timeZone: TZ, day: 'numeric', month: 'numeric', year: 'numeric' });
const tShort = new Intl.DateTimeFormat('he-IL', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hour12: false });
const wday = new Intl.DateTimeFormat('he-IL', { timeZone: TZ, weekday: 'long' });

/** d.M.yyyy with dots, as Israeli forms write it. */
export const fmtDate = (iso: string | Date) => dLong.format(new Date(iso)).replace(/\//g, '.');
export const fmtDay = (iso: string | Date) => dShort.format(new Date(iso)).replace(/\//g, '.');
export const fmtTime = (iso: string | Date) => tShort.format(new Date(iso));
export const fmtDateTime = (iso: string | Date) => `${fmtDate(iso)} ${fmtTime(iso)}`;
export const fmtWeekday = (d: Date) => wday.format(d);

/** Relative only within the last 24 h; the absolute date otherwise (00 §8). */
export function fmtWhen(iso: string): string {
  const diff = (new Date(iso).getTime() - Date.now()) / 1000;
  if (Math.abs(diff) < 60) return 'עכשיו';
  // ICU's Hebrew adds the count in brackets to dual/singular forms ("לפני שעתיים (2)"); drop it.
  const clean = (s: string) => s.replace(/\s*\(\d+\)$/, '');
  if (Math.abs(diff) < 3600) return clean(rtf.format(Math.round(diff / 60), 'minute'));
  if (Math.abs(diff) < 86400) return clean(rtf.format(Math.round(diff / 3600), 'hour'));
  return fmtDate(iso);
}

/** Calendar-day key in Israel time, for bucketing moves by day. */
const dayKeyFmt = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' });
export const dayKey = (d: string | Date) => dayKeyFmt.format(new Date(d));

/** Value for <input type="date"> in Israel time. */
export const toDateInput = (iso: string | Date) => dayKey(iso);

/** "שורה אחת" / "3 שורות". */
export const linesText = (n: number) => (n === 1 ? 'שורה אחת' : `${n} שורות`);
export const movesText = (n: number) => (n === 1 ? 'תנועה אחת' : `${n} תנועות`);

/* ── Numbers with context (G-7) ───────────────────────────────────────── */

const pctFmt = new Intl.NumberFormat('he-IL', { maximumFractionDigits: 0 });
const pctFmt1 = new Intl.NumberFormat('he-IL', { maximumFractionDigits: 1 });

/** Percent change from `previous` to `current`; null when there is no base to compare with (0). */
export function pctChange(current: number, previous: number): number | null {
  if (!Number.isFinite(current) || !Number.isFinite(previous) || previous === 0) return null;
  return ((current - previous) / Math.abs(previous)) * 100;
}

export type DeltaInfo = { dir: 'up' | 'down' | 'flat'; pct: number | null; text: string };

/**
 * "▲12%" / "▼8%" / "ללא שינוי" / "חדש" (nothing in the previous period). Under 10% keeps one
 * decimal ("▲2.5%"); a change that rounds to 0 is flat.
 */
export function fmtDelta(current: number, previous: number): DeltaInfo {
  const pct = pctChange(current, previous);
  if (pct === null) {
    if (current === previous) return { dir: 'flat', pct: null, text: 'ללא שינוי' };
    return current > 0 ? { dir: 'up', pct: null, text: 'חדש' } : { dir: 'down', pct: null, text: `▼${fmtNum(Math.abs(current))}` };
  }
  const abs = Math.abs(pct);
  const shown = abs < 10 ? pctFmt1.format(abs) : pctFmt.format(abs);
  if (Number(shown.replace(/[^\d.]/g, '')) === 0) return { dir: 'flat', pct, text: 'ללא שינוי' };
  return pct > 0 ? { dir: 'up', pct, text: `▲${shown}%` } : { dir: 'down', pct, text: `▼${shown}%` };
}

/** A unit of an item with its factor to the base unit (`ItemOut.units`). */
export type UnitFactor = { uom_code: string; factor_to_base: string | number };

/** Base quantity in another unit: 250 יח׳ with a 25-per-roll factor → 10 rolls. */
export function convertQty(qtyBase: number, factorToBase: string | number): number {
  const f = num(factorToBase);
  return f > 0 ? qtyBase / f : qtyBase;
}

/** The item's units smallest first, without duplicates or broken factors. */
export function unitLadder(units: readonly UnitFactor[]): UnitFactor[] {
  const seen = new Set<string>();
  return [...units]
    .filter((u) => num(u.factor_to_base) > 0 && !seen.has(u.uom_code) && seen.add(u.uom_code))
    .sort((a, b) => num(a.factor_to_base) - num(b.factor_to_base));
}

/** The unit after `current` in the ladder (wrapping): יח׳ → גליל → קרטון → יח׳. */
export function nextUnit(units: readonly UnitFactor[], current: string): string {
  const ladder = unitLadder(units);
  if (!ladder.length) return current;
  const i = ladder.findIndex((u) => u.uom_code === current);
  return ladder[(i + 1) % ladder.length]!.uom_code;
}

/** "10 גלילים" for a base quantity shown in `code` (falls back to the base figure for an unknown unit). */
export function fmtQtyIn(qtyBase: number, units: readonly UnitFactor[], code: string, short = false): string {
  const u = units.find((x) => x.uom_code === code);
  const v = u ? convertQty(qtyBase, u.factor_to_base) : qtyBase;
  return fmtQty(Math.round(v * 1000) / 1000, code, short);
}
