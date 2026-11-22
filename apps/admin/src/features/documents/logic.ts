/**
 * Pure helpers of the document screens: decimal-string quantities (no float maths), Israel-day
 * date ranges for the list filters, and the barcode-scanner detector of the editor (EDT-1).
 * Unit-tested in e2e/unit/documents-logic.spec.ts.
 */
import { dayKey } from '@/lib/format';

/* ── decimal strings ──────────────────────────────────────────────────── */

const DEC = /^\d*(\.\d*)?$/;

function toScaled(v: string, scale: number): bigint {
  const [i = '0', f = ''] = v.split('.');
  return BigInt((i || '0') + f.padEnd(scale, '0').slice(0, scale));
}

function fromScaled(n: bigint, scale: number): string {
  const neg = n < 0n;
  const s = (neg ? -n : n).toString().padStart(scale + 1, '0');
  const int = s.slice(0, s.length - scale);
  const frac = scale ? s.slice(s.length - scale).replace(/0+$/, '') : '';
  return `${neg ? '-' : ''}${int}${frac ? `.${frac}` : ''}`;
}

/** "50" + 1 → "51", "2.5" + 1 → "3.5", "" + 1 → "1". Exact. */
export function incQty(qty: string, by = '1'): string {
  const a = DEC.test(qty) && qty !== '' && qty !== '.' ? qty : '0';
  const scale = Math.max(a.split('.')[1]?.length ?? 0, by.split('.')[1]?.length ?? 0);
  return fromScaled(toScaled(a, scale) + toScaled(by, scale), scale);
}

/** base ÷ factor as a decimal string, rounded to 4 places ("1500" ÷ "30" → "50"). Exact for the digits kept. */
export function divQty(base: string, factor: string, places = 4): string {
  const clean = (v: string) => v.replace(/^-/, '');
  if (!DEC.test(clean(base)) || !DEC.test(clean(factor))) return '';
  const fs = clean(factor).split('.')[1]?.length ?? 0;
  const bs = clean(base).split('.')[1]?.length ?? 0;
  const s = Math.max(fs, bs);
  const b = toScaled(clean(base), s);
  const f = toScaled(clean(factor), s);
  if (f === 0n) return '';
  const scaled = (b * 10n ** BigInt(places + 1)) / f; // one guard digit
  const rounded = (scaled + 5n) / 10n;
  const neg = base.startsWith('-') !== factor.startsWith('-') && rounded !== 0n;
  return fromScaled(neg ? -rounded : rounded, places);
}

/** Positive decimal string ("0" and "" are not). */
export const isPositiveQty = (v: string) => DEC.test(v) && /[1-9]/.test(v);

/* ── dates (Israel days) ─────────────────────────────────────────────── */

/** Start of a yyyy-mm-dd day in Asia/Jerusalem, as an ISO instant. */
export function israelDayStart(ymd: string): string {
  for (const off of ['+03:00', '+02:00']) {
    const d = new Date(`${ymd}T00:00:00${off}`);
    if (dayKey(d) === ymd) return d.toISOString();
  }
  return new Date(`${ymd}T00:00:00+02:00`).toISOString();
}

/** Last millisecond of a yyyy-mm-dd day in Asia/Jerusalem. */
export function israelDayEnd(ymd: string): string {
  const [y, m, d] = ymd.split('-').map(Number) as [number, number, number];
  const next = new Date(Date.UTC(y, m - 1, d + 1, 12)).toISOString().slice(0, 10);
  return new Date(new Date(israelDayStart(next)).getTime() - 1).toISOString();
}

export type RangePreset = 'today' | '7d' | 'month' | 'prev-month';
export const RANGE_LABEL: Record<RangePreset, string> = {
  today: 'היום',
  '7d': '7 ימים',
  month: 'החודש',
  'prev-month': 'החודש הקודם',
};

/** [from, to] yyyy-mm-dd (inclusive) for a preset, in Israel days. */
export function presetRange(p: RangePreset, now: Date = new Date()): [string, string] {
  const today = dayKey(now);
  const [y, m] = today.split('-').map(Number) as [number, number];
  const ymd = (yy: number, mm: number, dd: number) => new Date(Date.UTC(yy, mm - 1, dd, 12)).toISOString().slice(0, 10);
  if (p === 'today') return [today, today];
  if (p === '7d') {
    const [yy, mm, dd] = today.split('-').map(Number) as [number, number, number];
    return [ymd(yy, mm, dd - 6), today];
  }
  if (p === 'month') return [ymd(y, m, 1), today];
  return [ymd(y, m - 1, 1), ymd(y, m, 0)];
}

/** Which preset (if any) a from/to pair is. */
export function matchPreset(from: string | undefined, to: string | undefined, now: Date = new Date()): RangePreset | null {
  if (!from && !to) return null;
  for (const p of Object.keys(RANGE_LABEL) as RangePreset[]) {
    const [f, t] = presetRange(p, now);
    if (f === from && t === to) return p;
  }
  return null;
}

/** "1.11–21.11.2026" for the active-filter chip. */
export function rangeText(from?: string, to?: string): string {
  const d = (v: string) => {
    const [y, m, dd] = v.split('-');
    return `${Number(dd)}.${Number(m)}.${y}`;
  };
  if (from && to) return from === to ? d(from) : `${d(from)}–${d(to)}`;
  if (from) return `מ-${d(from)}`;
  if (to) return `עד ${d(to)}`;
  return '';
}

/* ── barcode scanner (EDT-1) ─────────────────────────────────────────── */

/**
 * A hardware scanner "types" the code within a few ms per key and ends with Enter; people type
 * slower. Feed every keydown; `key` returns a barcode when an Enter closes a fast burst.
 */
export class ScanDetector {
  private buf = '';
  private start = 0;
  private last = 0;
  constructor(
    private readonly opts: { minLength?: number; maxAvgGapMs?: number; maxEnterGapMs?: number } = {},
  ) {}

  /** True when this key starts a new burst (the caller snapshots the focused field then). */
  isBurstStart(now: number): boolean {
    return !this.buf || now - this.last > (this.opts.maxEnterGapMs ?? 150);
  }

  key(k: string, now: number): string | null {
    const minLength = this.opts.minLength ?? 6;
    const maxAvg = this.opts.maxAvgGapMs ?? 50;
    const maxEnter = this.opts.maxEnterGapMs ?? 150;
    if (k === 'Enter') {
      const code = this.buf;
      const fast =
        code.length >= minLength &&
        now - this.last <= maxEnter &&
        (code.length < 2 || (this.last - this.start) / (code.length - 1) <= maxAvg);
      this.reset();
      return fast && /^[\w-]+$/.test(code) ? code : null;
    }
    if (k.length !== 1) {
      this.reset();
      return null;
    }
    if (this.isBurstStart(now)) {
      this.buf = '';
      this.start = now;
    }
    this.buf += k;
    this.last = now;
    return null;
  }

  /** Length of the current burst (to know whether it is still "fast"). */
  get pending(): number {
    return this.buf.length;
  }

  reset() {
    this.buf = '';
    this.start = 0;
    this.last = 0;
  }
}
