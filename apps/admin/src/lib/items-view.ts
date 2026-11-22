/*
 * Per-device preferences of the items list: saved views (ITM-6), visible columns (ITM-2) and the
 * preview pane (ITM-1). Stored in localStorage now, on the server later (docs/specs/backlog.md).
 * The pure parts are unit-tested in e2e/unit/items-view.spec.ts.
 */

/** URL params a saved view restores. Anything else (`sel`) is left alone. */
export const VIEW_PARAMS = ['q', 'filter', 'category', 'size', 'mic', 'color', 'stock', 'web', 'sort'] as const;

export type SavedView = { id: string; name: string; params: Record<string, string> };

export const VIEWS_KEY = 'pplus.items.views.v1';
export const COLUMNS_KEY = 'pplus.items.columns.v1';
export const PREVIEW_KEY = 'pplus.items.preview.v2';

/** The view-relevant part of a URL: only set params, in a fixed order. */
export function viewParams(p: URLSearchParams): Record<string, string> {
  const out: Record<string, string> = {};
  for (const k of VIEW_PARAMS) {
    const v = p.get(k);
    if (v) out[k] = v;
  }
  return out;
}

export const sameView = (a: Record<string, string>, b: Record<string, string>) => {
  const ka = Object.keys(a);
  return ka.length === Object.keys(b).length && ka.every((k) => a[k] === b[k]);
};

/** The URL after applying a view: its params replace the view params, others stay. */
export function applyView(p: URLSearchParams, view: Record<string, string>): URLSearchParams {
  const next = new URLSearchParams(p);
  for (const k of VIEW_PARAMS) next.delete(k);
  for (const [k, v] of Object.entries(view)) next.set(k, v);
  return next;
}

function isView(v: unknown): v is SavedView {
  if (!v || typeof v !== 'object') return false;
  const o = v as Record<string, unknown>;
  return typeof o.id === 'string' && typeof o.name === 'string' && !!o.params && typeof o.params === 'object';
}

export function parseViews(raw: string | null): SavedView[] {
  try {
    const v: unknown = JSON.parse(raw ?? '[]');
    return Array.isArray(v) ? v.filter(isView) : [];
  } catch {
    return [];
  }
}

/** Adds a view, or renames/replaces one with the same params; names are trimmed and kept unique. */
export function addView(views: readonly SavedView[], name: string, params: Record<string, string>, id: string): SavedView[] {
  const n = name.trim();
  if (!n) return [...views];
  const rest = views.filter((v) => !sameView(v.params, params) && v.name !== n);
  return [...rest, { id, name: n, params: { ...params } }];
}

/* ── columns ──────────────────────────────────────────────────────────── */

/** Columns the picker can turn on or off; the name and "זמין" are always shown. */
export const OPTIONAL_COLUMNS = [
  { id: 'sku', label: 'מק״ט', on: true },
  { id: 'category', label: 'קטגוריה', on: true },
  { id: 'on_hand', label: 'במלאי', on: false },
  { id: 'reserved', label: 'משוריין', on: false },
  { id: 'state', label: 'מול נקודת הזמנה', on: true },
  { id: 'spark', label: 'גרף 30 יום', on: true },
  { id: 'days', label: 'מספיק ל־', on: true },
  { id: 'site', label: 'אתר', on: true },
  { id: 'status', label: 'מצב', on: true },
] as const;

export type OptionalColumn = (typeof OPTIONAL_COLUMNS)[number]['id'];

export function defaultColumns(): Record<OptionalColumn, boolean> {
  return Object.fromEntries(OPTIONAL_COLUMNS.map((c) => [c.id, c.on])) as Record<OptionalColumn, boolean>;
}

export function parseColumns(raw: string | null): Record<OptionalColumn, boolean> {
  const out = defaultColumns();
  try {
    const v: unknown = JSON.parse(raw ?? '{}');
    if (v && typeof v === 'object')
      for (const c of OPTIONAL_COLUMNS) {
        const x = (v as Record<string, unknown>)[c.id];
        if (typeof x === 'boolean') out[c.id] = x;
      }
  } catch {
    /* defaults */
  }
  return out;
}

/* ── preview pane ─────────────────────────────────────────────────────── */

export type PreviewPref = { open: boolean; id: string | null; width: number };
export const PREVIEW_MIN = 340;
export const PREVIEW_MAX = 640;
export const PREVIEW_DEFAULT = 400;

export const clampWidth = (w: number) => Math.round(Math.min(PREVIEW_MAX, Math.max(PREVIEW_MIN, Number.isFinite(w) ? w : PREVIEW_DEFAULT)));

/** Closed by default (ITM-1). */
export function parsePreview(raw: string | null): PreviewPref {
  try {
    const v = JSON.parse(raw ?? 'null') as Partial<PreviewPref> | null;
    if (v && typeof v === 'object')
      return {
        open: v.open === true,
        id: typeof v.id === 'string' ? v.id : null,
        width: clampWidth(typeof v.width === 'number' ? v.width : PREVIEW_DEFAULT),
      };
  } catch {
    /* defaults */
  }
  return { open: false, id: null, width: PREVIEW_DEFAULT };
}

/* ── storage ──────────────────────────────────────────────────────────── */

export function readStore(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

export function writeStore(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* per-device convenience only */
  }
}
