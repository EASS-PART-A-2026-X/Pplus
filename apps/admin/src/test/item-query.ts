/*
 * The backend's `GET /items` facets, `GET /items/facets` and `sort` (backlog IF1–IF5) for the
 * fakes: the vitest fake API and the e2e mock server both answer through these, so each mirrors
 * the server the same way. Each item's facts come from the admin's own `factsOf`, which the
 * backend's SQL follows (backend/app/modules/catalog/facets.py).
 *
 * Callers apply their own base filters (q, barcode, active…) first; this adds the facets, the
 * order and the page.
 */
import type { Item, ItemFacets } from '@/api/client';
import { num } from '@/lib/format';
import { factsOf, type Facts } from '@/lib/item-facets';
import { SWATCHES } from '@/lib/product-look';
import { stockState } from '@/lib/stock';
import { compareValues, type SortValue } from '@/lib/table';

export const FACETS = ['category', 'is_published', 'size', 'thickness', 'color', 'stock_state'] as const;
type FacetName = (typeof FACETS)[number];
const BAND_ORDER = ['thin', 'mid', 'thick'];
const STOCK_ORDER = ['out', 'low', 'ok'];
const SWATCH_ORDER = SWATCHES.map((s) => s.name);

export type ItemCtx = {
  slugOf: (categoryId: string) => string | undefined;
  categoryName?: (categoryId: string) => string | undefined;
  /** Days the available stock lasts at the last 30 days' shipments (null: nothing shipped). */
  daysLeft?: (itemId: string) => number | null;
};
type Row<T> = { row: T; facts: Facts };

function factsFor<T extends Item>(list: readonly T[], ctx: ItemCtx): Row<T>[] {
  return list.map((row) => ({ row, facts: factsOf(row, stockState(row), ctx.slugOf(row.category_id)) }));
}

function factValue(r: Row<Item>, key: FacetName): string | null {
  switch (key) {
    case 'category':
      return r.facts.category;
    case 'is_published':
      return String(r.facts.web);
    case 'size':
      return r.facts.size;
    case 'thickness':
      return r.facts.band;
    case 'color':
      return r.facts.color;
    case 'stock_state':
      return r.facts.stock;
  }
}

function facetOk(r: Row<Item>, key: FacetName, q: URLSearchParams): boolean {
  const wanted = key === 'category' ? q.getAll('category_id') : q.getAll(key);
  if (!wanted.length) return true;
  const v = factValue(r, key);
  return v !== null && wanted.includes(v);
}

/** openapi-fetch's query object as the URL it sends (arrays as repeated keys). */
export function toSearchParams(query: Record<string, unknown> | undefined): URLSearchParams {
  const out = new URLSearchParams();
  for (const [k, v] of Object.entries(query ?? {})) {
    if (v === undefined || v === null) continue;
    for (const one of Array.isArray(v) ? v : [v]) out.append(k, String(one));
  }
  return out;
}

const ratio = (it: Item) => {
  const rp = num(it.reorder_point);
  return rp > 0 ? Math.min(num(it.stat.available) / rp, 1e5) : 99;
};
const RANK = { out: 0, low: 1, ok: 2 } as const;

function sortValue(it: Item, key: string, ctx: ItemCtx): SortValue {
  switch (key) {
    case 'name':
      return it.name_he;
    case 'sku':
      return it.sku;
    case 'category':
      return ctx.categoryName?.(it.category_id) ?? '';
    case 'on_hand':
      return num(it.stat.on_hand_display);
    case 'reserved':
      return num(it.stat.reserved_display);
    case 'available':
      return num(it.stat.available_display);
    case 'state':
      return RANK[stockState(it)] * 1e6 + ratio(it);
    case 'days':
      return ctx.daysLeft?.(it.id) ?? null;
    default:
      return null;
  }
}

/** The facets of `q` applied to `list`, ordered by `q`'s `sort` (or kept in id order). */
export function filterAndSort<T extends Item>(list: readonly T[], q: URLSearchParams, ctx: ItemCtx): T[] {
  const faceted = FACETS.some((k) => q.has(k === 'category' ? 'category_id' : k));
  const rows = faceted
    ? factsFor(list, ctx)
        .filter((r) => FACETS.every((k) => facetOk(r, k, q)))
        .map((r) => r.row)
    : [...list];
  const raw = q.get('sort');
  if (!raw) return rows;
  const desc = raw.startsWith('-');
  const key = desc ? raw.slice(1) : raw;
  // Stable: ties keep id order, as the server breaks them by id.
  return rows
    .map((row, i) => ({ row, i, v: sortValue(row, key, ctx) }))
    .sort((a, b) => compareValues(a.v, b.v, desc ? 'desc' : 'asc') || a.i - b.i)
    .map((x) => x.row);
}

/** One `page` (1-based) or offset `cursor` of `limit`, with the server's `next_cursor`. */
export function pageOf<T>(list: readonly T[], q: URLSearchParams): { items: T[]; next_cursor: string | null } {
  const limit = Number(q.get('limit') ?? 50);
  const pageNo = Number(q.get('page') ?? 0);
  const offset = pageNo ? (pageNo - 1) * limit : Number(q.get('cursor') ?? 0);
  const items = list.slice(offset, offset + limit);
  return { items, next_cursor: offset + limit < list.length ? String(offset + limit) : null };
}

/** `GET /items/facets` over `list` (already narrowed by the base filters). */
export function facetsOf(list: readonly Item[], q: URLSearchParams, ctx: ItemCtx): ItemFacets {
  const rows = factsFor(list, ctx);
  const facet = (key: FacetName) => {
    const out = new Map<string, ItemFacets['size'][number]>();
    for (const r of rows) {
      const value = factValue(r, key);
      if (value === null) continue;
      let o = out.get(value);
      if (!o) {
        const sampled = key === 'category' || key === 'size';
        o = {
          value,
          count: 0,
          area: key === 'size' ? String(r.facts.area) : null,
          sample: sampled ? { item_id: r.row.id, name_he: r.row.name_he, spec: r.row.spec } : null,
        };
        out.set(value, o);
      }
      if (FACETS.every((k) => k === key || facetOk(r, k, q))) o.count += 1;
    }
    return [...out.values()];
  };
  const at = (order: string[]) => (a: { value: string }, b: { value: string }) => order.indexOf(a.value) - order.indexOf(b.value);
  return {
    total: rows.filter((r) => FACETS.every((k) => facetOk(r, k, q))).length,
    category: facet('category'),
    size: facet('size').sort((a, b) => Number(a.area) - Number(b.area) || a.value.localeCompare(b.value)),
    thickness: facet('thickness').sort(at(BAND_ORDER)),
    color: facet('color').sort(at(SWATCH_ORDER)),
    stock_state: facet('stock_state').sort(at(STOCK_ORDER)),
    is_published: facet('is_published'),
  };
}
