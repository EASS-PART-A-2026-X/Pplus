/*
 * The items list's icon filters (ITM-8): what each product *is* for every facet, the facets in the
 * URL, and live counts. Pure and unit-tested (e2e/unit/item-facets.spec.ts).
 *
 * The server filters, counts and sorts (backlog IF1–IF5): `facetQuery` turns the URL's facets
 * into `GET /items` params, and `optionCount` reads an option's count off `GET /items/facets`
 * (faceted counts: all the *other* facets applied, not its own). `factsOf` is the definition the
 * server's SQL follows; the fakes use it to answer the same way.
 *
 * URL: `category=<id>` (single, as before), `size=75×90,50×60`, `mic=thin,mid`, `color=שחור`,
 * `stock=out,low`, `web=1`. The older `filter=low` / `filter=published` links (saved views, the
 * "today" page) still work: they read as `stock=out,low` / `web=1`.
 */
import type { ItemFacets } from '@/api/client';
import { dimsFor, iconFor, isHex, swatchFor, type IconKind } from './product-look';
import type { StockState } from './stock';

export type Band = 'thin' | 'mid' | 'thick';
export const BANDS: readonly { key: Band; label: string; range: string }[] = [
  { key: 'thin', label: 'דק', range: 'עד 25' },
  { key: 'mid', label: 'בינוני', range: '26–50' },
  { key: 'thick', label: 'עבה', range: '51+' },
];
export const STOCKS: readonly { key: StockState; label: string }[] = [
  { key: 'out', label: 'אזל' },
  { key: 'low', label: 'נמוך' },
  { key: 'ok', label: 'תקין' },
];

/** Micron → thickness band. 25 and under is thin, 26–50 medium, above 50 thick. */
export function bandOf(micron: unknown): Band | null {
  const n = typeof micron === 'string' || typeof micron === 'number' ? Number(micron) : NaN;
  if (!Number.isFinite(n) || n <= 0) return null;
  return n <= 25 ? 'thin' : n <= 50 ? 'mid' : 'thick';
}

/** What one product is, per facet. */
export type Facts = {
  category: string;
  kind: IconKind;
  /** "75×90", "50" (stretch film) or null. */
  size: string | null;
  /** Size area for ordering the size shelf (w×h, or w² for one dimension). */
  area: number;
  band: Band | null;
  /** A swatch name ("שחור", "שקוף"), or null when the product names no colour. */
  color: string | null;
  stock: StockState;
  web: boolean;
};

type Spec = Partial<Record<string, unknown>>;

export function factsOf(
  it: { category_id: string; name_he: string; spec: Spec; is_published: boolean },
  stock: StockState,
  categorySlug?: string | null,
): Facts {
  const kind = iconFor(it.spec, categorySlug, it.name_he);
  const dims = dimsFor(it.spec, kind);
  const named = (typeof it.spec.color === 'string' && it.spec.color.trim() !== '') || isHex(it.spec.color_hex);
  const w = Number(it.spec.size_w_cm) || 0;
  const h = Number(it.spec.size_h_cm) || w;
  return {
    category: it.category_id,
    kind,
    size: dims.label,
    area: w * h,
    band: bandOf(it.spec.micron),
    color: named ? swatchFor(it.spec) : null,
    stock,
    web: it.is_published,
  };
}

export type Facets = {
  category: string | null;
  size: ReadonlySet<string>;
  band: ReadonlySet<Band>;
  color: ReadonlySet<string>;
  stock: ReadonlySet<StockState>;
  web: boolean;
};
export type FacetKey = keyof Facets;

/** URL params the facets own (for `useTableState`, saved views and "נקה הכול"). */
export const FACET_PARAMS = ['filter', 'category', 'size', 'mic', 'color', 'stock', 'web'] as const;

const list = (v: string | null | undefined) => (v ? v.split(',').map((s) => s.trim()).filter(Boolean) : []);
const isBand = (v: string): v is Band => v === 'thin' || v === 'mid' || v === 'thick';
const isStock = (v: string): v is StockState => v === 'out' || v === 'low' || v === 'ok';

export function parseFacets(get: (key: string) => string | null | undefined): Facets {
  const legacy = get('filter');
  const stock = new Set(list(get('stock')).filter(isStock));
  if (legacy === 'low') {
    stock.add('out');
    stock.add('low');
  }
  return {
    category: get('category') || null,
    size: new Set(list(get('size'))),
    band: new Set(list(get('mic')).filter(isBand)),
    color: new Set(list(get('color'))),
    stock,
    web: get('web') === '1' || legacy === 'published',
  };
}

/** The URL changes for a set of facets. Always drops the legacy `filter` param. */
export function facetParams(f: Facets): Record<string, string | null> {
  const join = (s: ReadonlySet<string>) => (s.size ? [...s].join(',') : null);
  return {
    filter: null,
    category: f.category,
    size: join(f.size),
    mic: join(f.band),
    color: join(f.color),
    stock: join(f.stock),
    web: f.web ? '1' : null,
  };
}

/** Flip one option. Category is single-choice (tapping the chosen one clears it); the rest add up. */
export function toggleFacet(f: Facets, key: FacetKey, value: string): Facets {
  if (key === 'web') return { ...f, web: !f.web };
  if (key === 'category') return { ...f, category: f.category === value ? null : value };
  const next = new Set<string>(f[key] as ReadonlySet<string>);
  if (next.has(value)) next.delete(value);
  else next.add(value);
  return { ...f, [key]: next } as Facets;
}

export function facetCount(f: Facets): number {
  return (f.category ? 1 : 0) + f.size.size + f.band.size + f.color.size + f.stock.size + (f.web ? 1 : 0);
}

/** Does a product pass every facet, except `skip` (for that facet's own counts)? */
export function matches(x: Facts, f: Facets, skip?: FacetKey): boolean {
  if (skip !== 'category' && f.category && x.category !== f.category) return false;
  if (skip !== 'size' && f.size.size && !(x.size && f.size.has(x.size))) return false;
  if (skip !== 'band' && f.band.size && !(x.band && f.band.has(x.band))) return false;
  if (skip !== 'color' && f.color.size && !(x.color && f.color.has(x.color))) return false;
  if (skip !== 'stock' && f.stock.size && !f.stock.has(x.stock)) return false;
  if (skip !== 'web' && f.web && !x.web) return false;
  return true;
}

/** Does a product have this option of a facet? */
export function hasOption(x: Facts, key: FacetKey, value: string): boolean {
  switch (key) {
    case 'category':
      return x.category === value;
    case 'size':
      return x.size === value;
    case 'band':
      return x.band === value;
    case 'color':
      return x.color === value;
    case 'stock':
      return x.stock === value;
    case 'web':
      return x.web;
  }
}

/**
 * The rows an option would leave: those passing every other facet that have the option. Its
 * length is the option's count, and "בחר את כולם" selects exactly these.
 */
export function optionRows<T>(rows: readonly { row: T; facts: Facts }[], f: Facets, key: FacetKey, value: string): T[] {
  return rows.filter((r) => matches(r.facts, f, key) && hasOption(r.facts, key, value)).map((r) => r.row);
}

/** The sizes on the shelf, smallest first, each with a product to draw it by. */
export function sizesOf<T>(rows: readonly { row: T; facts: Facts }[]): { size: string; row: T; area: number }[] {
  const out = new Map<string, { size: string; row: T; area: number }>();
  for (const r of rows) {
    const s = r.facts.size;
    if (s && !out.has(s)) out.set(s, { size: s, row: r.row, area: r.facts.area });
  }
  return [...out.values()].sort((a, b) => a.area - b.area || a.size.localeCompare(b.size));
}

/** Colours that occur, in the swatch order of the look picker. */
export function colorsOf(rows: readonly { facts: Facts }[], order: readonly string[]): string[] {
  const seen = new Set(rows.map((r) => r.facts.color).filter((c): c is string => Boolean(c)));
  return order.filter((c) => seen.has(c));
}

/** Each facet's field in `GET /items/facets`. */
export const FACET_FIELD = {
  category: 'category',
  size: 'size',
  band: 'thickness',
  color: 'color',
  stock: 'stock_state',
  web: 'is_published',
} as const satisfies Record<FacetKey, Exclude<keyof ItemFacets, 'total'>>;

/** The facets as `GET /items` / `GET /items/facets` query params. */
export function facetQuery(f: Facets) {
  return {
    category_id: f.category ?? undefined,
    is_published: f.web ? true : undefined,
    size: f.size.size ? [...f.size] : undefined,
    thickness: f.band.size ? [...f.band] : undefined,
    color: f.color.size ? [...f.color] : undefined,
    stock_state: f.stock.size ? [...f.stock] : undefined,
  };
}

/** The query for the rows one option leaves: every other facet, and this option alone for its own. */
export function optionQuery(f: Facets, key: FacetKey, value: string) {
  const one = new Set([value]);
  const only: Facets =
    key === 'web' ? { ...f, web: true } : key === 'category' ? { ...f, category: value } : ({ ...f, [key]: one } as Facets);
  return facetQuery(only);
}

/** How many products an option leaves (0 when the server lists no such option). */
export function optionCount(data: ItemFacets, key: FacetKey, value: string): number {
  const wanted = key === 'web' ? 'true' : value;
  return data[FACET_FIELD[key]].find((o) => o.value === wanted)?.count ?? 0;
}
