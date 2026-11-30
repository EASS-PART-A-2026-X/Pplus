/**
 * Pure helpers behind `DataTable` / `useTableState` (G-1): the URL shape of a list's search, sort
 * and filters, and the client-side search and sort. No React here, so they are unit-tested.
 *
 * URL shape: `?q=<text>&sort=<key>|-<key>&<filter>=<value>…`. Defaults are never written, so a
 * clean list has a clean URL and a shared link carries only what was chosen.
 */

export type SortDir = 'asc' | 'desc';
export type Sort = { key: string; dir: SortDir };

/** `"name"` → asc, `"-name"` → desc; empty or missing → the fallback. */
export function parseSort(raw: string | null | undefined, fallback: Sort | null = null): Sort | null {
  if (!raw) return fallback;
  const desc = raw.startsWith('-');
  const key = desc ? raw.slice(1) : raw;
  return key ? { key, dir: desc ? 'desc' : 'asc' } : fallback;
}

export function serializeSort(sort: Sort | null): string | null {
  if (!sort) return null;
  return sort.dir === 'desc' ? `-${sort.key}` : sort.key;
}

/** Clicking a header: a new column starts with its first direction; the same column flips. */
export function nextSort(current: Sort | null, key: string, firstDir: SortDir = 'asc'): Sort {
  if (current?.key === key) return { key, dir: current.dir === 'asc' ? 'desc' : 'asc' };
  return { key, dir: firstDir };
}

export const sameSort = (a: Sort | null, b: Sort | null) => (a?.key ?? null) === (b?.key ?? null) && (a?.dir ?? null) === (b?.dir ?? null);

/**
 * A copy of `params` with `changes` applied: `null`, `undefined` or `''` removes the key. Keys not
 * named are kept (a list's `sel`, a page's tab), so the table never clobbers its neighbours.
 */
export function withParams(params: URLSearchParams, changes: Record<string, string | null | undefined>): URLSearchParams {
  const next = new URLSearchParams(params);
  for (const [k, v] of Object.entries(changes)) {
    if (v === null || v === undefined || v === '') next.delete(k);
    else next.set(k, v);
  }
  return next;
}

/**
 * Text for search: lower case, Hebrew points dropped, every dimension sign (x, X, *, ×) made one,
 * whitespace collapsed. "75X90" finds "75×90", and "שקית" finds "שַׂקִּית".
 */
export function normalizeSearch(s: string): string {
  return s
    .normalize('NFKD')
    .replace(/[֑-ׇ]/g, '')
    .toLowerCase()
    .replace(/(\d)\s*[x*×]\s*(\d)/g, '$1×$2')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Every word of the query must appear somewhere in the row's text (any order). */
export function matchesSearch(haystack: string, query: string): boolean {
  const q = normalizeSearch(query);
  if (!q) return true;
  const h = normalizeSearch(haystack);
  return q.split(' ').every((w) => h.includes(w));
}

export function searchRows<T>(rows: readonly T[], query: string, text: (row: T) => string): T[] {
  if (!normalizeSearch(query)) return [...rows];
  return rows.filter((r) => matchesSearch(text(r), query));
}

export type SortValue = string | number | Date | boolean | null | undefined;

const collator = new Intl.Collator('he', { numeric: true, sensitivity: 'base' });

/** Compares two sort values. Empty values (null, undefined, '', NaN) always go last, in both directions. */
export function compareValues(a: SortValue, b: SortValue, dir: SortDir = 'asc'): number {
  const empty = (v: SortValue) => v === null || v === undefined || v === '' || (typeof v === 'number' && Number.isNaN(v));
  if (empty(a) || empty(b)) return empty(a) === empty(b) ? 0 : empty(a) ? 1 : -1;
  const s = dir === 'asc' ? 1 : -1;
  const n = (v: SortValue) => (v instanceof Date ? v.getTime() : typeof v === 'boolean' ? Number(v) : v);
  const x = n(a);
  const y = n(b);
  if (typeof x === 'number' && typeof y === 'number') return (x - y) * s;
  return collator.compare(String(x), String(y)) * s;
}

/** Stable sort by one column's value; with no sort (or no getter for its key) the order is kept. */
export function sortRows<T>(
  rows: readonly T[],
  sort: Sort | null,
  value: (row: T, key: string) => SortValue | undefined,
): T[] {
  if (!sort) return [...rows];
  return rows
    .map((row, i) => ({ row, i, v: value(row, sort.key) }))
    .sort((a, b) => compareValues(a.v ?? null, b.v ?? null, sort.dir) || a.i - b.i)
    .map((x) => x.row);
}

/** `aria-sort` for a header. */
export function ariaSort(sort: Sort | null, key: string): 'ascending' | 'descending' | 'none' {
  if (sort?.key !== key) return 'none';
  return sort.dir === 'asc' ? 'ascending' : 'descending';
}

/** "מוצגות 50 מתוך 230" — the footer of a long list. */
export function shownText(shown: number, total: number): string {
  const f = new Intl.NumberFormat('he-IL');
  return shown >= total ? (total === 1 ? 'שורה אחת' : `${f.format(total)} שורות`) : `מוצגות ${f.format(shown)} מתוך ${f.format(total)}`;
}

/** "נבחרה אחת" / "3 נבחרו". */
export const selectedText = (n: number) => (n === 1 ? 'שורה אחת נבחרה' : `${new Intl.NumberFormat('he-IL').format(n)} נבחרו`);

/** Next row index for J/K and the arrows; stays inside the list. -1 (nothing focused) enters at the edge. */
export function stepIndex(current: number, count: number, step: 1 | -1): number {
  if (count <= 0) return -1;
  if (current < 0) return step === 1 ? 0 : count - 1;
  return Math.min(count - 1, Math.max(0, current + step));
}
