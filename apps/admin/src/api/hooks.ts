import { keepPreviousData, useInfiniteQuery, useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { factorFromStat } from '@/lib/stock';
import type { paths } from './schema';
import { useMemo } from 'react';
import {
  api,
  unwrap,
  unwrapWithTotal,
  type Audit,
  type BalanceCheck,
  type Category,
  type Customer,
  type Doc,
  type DocKind,
  type DocStatus,
  type DocSummary,
  type Explain,
  type Item,
  type ItemFacets,
  type ItemFull,
  type Location,
  type Move,
  type Reason,
  type Shape,
  type Supplier,
  type Uom,
  type Vehicle,
} from './client';

type Page<T> = { items: T[]; next_cursor?: string | null };

/** Follows cursors until the list is complete (bounded): for small reference lists. */
async function all<T>(fetchPage: (cursor?: string) => Promise<Page<T>>, maxPages = 25): Promise<T[]> {
  const out: T[] = [];
  let cursor: string | undefined;
  for (let i = 0; i < maxPages; i++) {
    const page = await fetchPage(cursor);
    out.push(...page.items);
    if (!page.next_cursor) break;
    cursor = page.next_cursor;
  }
  return out;
}

const STATIC = { staleTime: 5 * 60_000 };

export const qk = {
  shape: ['tenant', 'shape'] as const,
  items: ['items'] as const,
  item: (id: string) => ['items', id] as const,
  explain: (id: string) => ['items', id, 'explain'] as const,
  docs: ['documents'] as const,
  doc: (id: string) => ['documents', id] as const,
  moves: ['moves'] as const,
  customers: ['customers'] as const,
  suppliers: ['suppliers'] as const,
  vehicles: ['vehicles'] as const,
  docks: (locationId: string) => ['docks', locationId] as const,
};

/* ── tenant & reference data ─────────────────────────────────────────── */

export const useShape = () =>
  useQuery({ queryKey: qk.shape, queryFn: () => unwrap(api.GET('/api/v1/tenant/shape')) as Promise<Shape>, ...STATIC });

/** The calling user and their business (`GET /me`, phase B1). */
export const useMe = () =>
  useQuery({ queryKey: ['me'], queryFn: () => unwrap(api.GET('/api/v1/me')), ...STATIC });

export const useCapabilities = () =>
  useQuery({ queryKey: ['tenant', 'capabilities'], queryFn: () => unwrap(api.GET('/api/v1/tenant/capabilities')) });

export const useUoms = () =>
  useQuery({
    queryKey: ['uoms'],
    queryFn: async () => (await unwrap(api.GET('/api/v1/uoms'))).items as Uom[],
    ...STATIC,
  });

export const useCategories = () =>
  useQuery({
    queryKey: ['categories'],
    queryFn: async () => (await unwrap(api.GET('/api/v1/categories'))).items as Category[],
    ...STATIC,
  });

export const useLocations = () =>
  useQuery({
    queryKey: ['locations'],
    queryFn: async () => (await unwrap(api.GET('/api/v1/locations'))).items as Location[],
    ...STATIC,
  });

export const useReasons = () =>
  useQuery({
    queryKey: ['adjustment-reasons'],
    queryFn: async () => (await unwrap(api.GET('/api/v1/adjustment-reasons'))).items as Reason[],
    ...STATIC,
  });

export const useCustomers = () =>
  useQuery({
    queryKey: qk.customers,
    queryFn: () =>
      all<Customer>((cursor) => unwrap(api.GET('/api/v1/customers', { params: { query: { cursor, limit: 200 } } }))),
  });

export const useSuppliers = () =>
  useQuery({
    queryKey: qk.suppliers,
    queryFn: () =>
      all<Supplier>((cursor) => unwrap(api.GET('/api/v1/suppliers', { params: { query: { cursor, limit: 200 } } }))),
  });

/** The fleet (backlog F1): every vehicle, active first, then in the order they were added. */
export const useVehicles = () =>
  useQuery({
    queryKey: qk.vehicles,
    queryFn: async () => {
      const list = await all<Vehicle>((cursor) => unwrap(api.GET('/api/v1/vehicles', { params: { query: { cursor, limit: 200 } } })));
      return list.sort((a, b) => Number(b.is_active) - Number(a.is_active) || a.created_at.localeCompare(b.created_at));
    },
  });

/** Lookup maps for rendering ids as names. */
export function useLookups() {
  const customers = useCustomers().data;
  const suppliers = useSuppliers().data;
  const locations = useLocations().data;
  const categories = useCategories().data;
  const reasons = useReasons().data;
  return useMemo(() => {
    const partner = new Map<string, string>();
    customers?.forEach((c) => partner.set(c.id, c.name));
    suppliers?.forEach((s) => partner.set(s.id, s.name));
    const internal = new Set(locations?.filter((l) => l.kind === 'internal').map((l) => l.id));
    return {
      partner,
      location: new Map(locations?.map((l) => [l.id, l] as const)),
      internal,
      category: new Map(categories?.map((c) => [c.id, c] as const)),
      reason: new Map(reasons?.map((r) => [r.code, r] as const)),
      ready: Boolean(locations),
    };
  }, [customers, suppliers, locations, categories, reasons]);
}

/* ── items ───────────────────────────────────────────────────────────── */

export type ItemFilters = {
  q?: string;
  category_id?: string;
  below_reorder_point?: boolean;
  is_published?: boolean;
};

export const useItems = (filters: ItemFilters) =>
  useQuery({
    queryKey: [...qk.items, 'list', filters],
    // Follows the cursor (bounded, like `all`): a catalog over one page of 200 is still listed whole.
    queryFn: async () => {
      const first = await unwrapWithTotal(api.GET('/api/v1/items', { params: { query: { ...filters, limit: 200 } } }));
      const items = [...(first.data.items as Item[])];
      let cursor = (first.data as Page<Item>).next_cursor ?? undefined;
      for (let i = 1; cursor && i < 25; i++) {
        const page = (await unwrap(
          api.GET('/api/v1/items', { params: { query: { ...filters, cursor, limit: 200 } } }),
        )) as Page<Item>;
        items.push(...page.items);
        cursor = page.next_cursor ?? undefined;
      }
      return { items, total: first.total ?? items.length };
    },
    placeholderData: keepPreviousData,
  });

/** `GET /items` with the list's facets (backlog IF1) as the API takes them. */
export type ItemQuery = ItemFilters & {
  is_active?: boolean;
  size?: string[];
  thickness?: ('thin' | 'mid' | 'thick')[];
  color?: string[];
  stock_state?: ('out' | 'low' | 'ok')[];
};
/** `GET /items?sort=`: a list column, `-` first for descending (IF5). */
export type ItemSort = NonNullable<NonNullable<paths['/api/v1/items']['get']['parameters']['query']>['sort']>;

/**
 * The items list, a server page at a time (IF1, IF5): filtered, faceted and sorted by the API,
 * `limit` rows per page; `fetchNextPage` adds the next one. `total` counts every matching row.
 */
export const useItemPages = (query: ItemQuery, sort: ItemSort | null, limit = 50) => {
  const q = useInfiniteQuery({
    queryKey: [...qk.items, 'pages', query, sort, limit],
    initialPageParam: 1,
    queryFn: async ({ pageParam }) => {
      const r = await unwrapWithTotal(api.GET('/api/v1/items', { params: { query: { ...query, sort: sort ?? undefined, page: pageParam, limit } } }));
      return { items: (r.data as Page<Item>).items, more: Boolean((r.data as Page<Item>).next_cursor), total: r.total ?? 0 };
    },
    getNextPageParam: (last, pages) => (last.more ? pages.length + 1 : undefined),
    placeholderData: keepPreviousData,
  });
  const items = useMemo(() => q.data?.pages.flatMap((p) => p.items), [q.data]);
  return { ...q, items, total: q.data?.pages[0]?.total };
};

/** Every row of an items query, in `sort` order (bounded, like `useItems`): exports, "select all of…". */
export async function fetchItems(query: ItemQuery, sort: ItemSort | null = null): Promise<Item[]> {
  const out: Item[] = [];
  for (let page = 1; page <= 25; page++) {
    const r = (await unwrap(api.GET('/api/v1/items', { params: { query: { ...query, sort: sort ?? undefined, page, limit: 200 } } }))) as Page<Item>;
    out.push(...r.items);
    if (!r.next_cursor) break;
  }
  return out;
}

/** One page of an items query, sorted (the list's "runs out soon" strip reads the first rows by days). */
export const useItemsTop = (query: ItemQuery, sort: ItemSort, limit: number, enabled = true) =>
  useQuery({
    queryKey: [...qk.items, 'top', query, sort, limit],
    enabled,
    queryFn: async () =>
      ((await unwrap(api.GET('/api/v1/items', { params: { query: { ...query, sort, page: 1, limit } } }))) as Page<Item>).items,
    placeholderData: keepPreviousData,
  });

/** Each facet option with the products it would leave, given the other facets (IF1). */
export const useItemFacets = (query: ItemQuery) =>
  useQuery({
    queryKey: [...qk.items, 'facets', query],
    queryFn: async () => (await unwrap(api.GET('/api/v1/items/facets', { params: { query } }))) as ItemFacets,
    placeholderData: keepPreviousData,
  });

/** Every active item (the catalog is tens to hundreds of rows). */
export const useAllItems = () =>
  useQuery({
    queryKey: [...qk.items, 'all'],
    // Walks every page of the catalog; mutations invalidate it, so a window focus need not refetch it.
    staleTime: 60_000,
    refetchOnWindowFocus: false,
    queryFn: () =>
      all<Item>((cursor) => unwrap(api.GET('/api/v1/items', { params: { query: { cursor, limit: 200 } } }))),
  });

export const useItem = (id: string | undefined) =>
  useQuery({
    queryKey: qk.item(id ?? ''),
    enabled: Boolean(id),
    queryFn: () => unwrap(api.GET('/api/v1/items/{item_id}', { params: { path: { item_id: id! } } })) as Promise<ItemFull>,
  });

export const useExplain = (id: string | undefined) =>
  useQuery({
    queryKey: qk.explain(id ?? ''),
    enabled: Boolean(id),
    queryFn: () =>
      unwrap(api.GET('/api/v1/items/{item_id}/explain', { params: { path: { item_id: id! } } })) as Promise<Explain>,
  });

/* ── moves ───────────────────────────────────────────────────────────── */

export type MoveFilters = {
  item_id?: string;
  document_kind?: DocKind;
  occurred_from?: string;
  occurred_to?: string;
};

export const useMoves = (filters: MoveFilters) =>
  useInfiniteQuery({
    queryKey: [...qk.moves, 'list', filters],
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam }) =>
      (await unwrap(
        api.GET('/api/v1/moves', { params: { query: { ...filters, cursor: pageParam, limit: 100 } } }),
      )) as Page<Move>,
    getNextPageParam: (last) => last.next_cursor ?? undefined,
  });

/** Every move since `days` ago — the input for coverage, flow and stock-over-time views. */
export const useRecentMoves = (days: number, itemId?: string, enabled = true) =>
  useQuery({
    queryKey: [...qk.moves, 'recent', days, itemId ?? 'all'],
    enabled,
    queryFn: () => {
      const from = new Date(Date.now() - days * 86_400_000).toISOString();
      return all<Move>(
        (cursor) =>
          unwrap(
            api.GET('/api/v1/moves', {
              params: { query: { occurred_from: from, item_id: itemId, cursor, limit: 200 } },
            }),
          ),
        40,
      );
    },
    staleTime: 60_000,
  });

/* ── documents ───────────────────────────────────────────────────────── */

export type DocFilters = { kind?: DocKind; status?: DocStatus; partner_id?: string; item_id?: string };

export const useDocuments = (filters: DocFilters, enabled = true) =>
  useInfiniteQuery({
    queryKey: [...qk.docs, 'list', filters],
    enabled,
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam }) =>
      (await unwrap(
        api.GET('/api/v1/documents', { params: { query: { ...filters, cursor: pageParam, limit: 100 } } }),
      )) as Page<DocSummary>,
    getNextPageParam: (last) => last.next_cursor ?? undefined,
  });

export const useDocument = (id: string | undefined) =>
  useQuery({
    queryKey: qk.doc(id ?? ''),
    enabled: Boolean(id),
    queryFn: () =>
      unwrap(api.GET('/api/v1/documents/{document_id}', { params: { path: { document_id: id! } } })) as Promise<Doc>,
  });

/* ── audit & admin ───────────────────────────────────────────────────── */

export const useAudit = (entity: Audit['entity'], id: string | undefined) =>
  useQuery({
    queryKey: ['audit', entity, id],
    enabled: Boolean(id),
    queryFn: async () =>
      (await unwrap(api.GET('/api/v1/audit', { params: { query: { entity, entity_id: id!, limit: 100 } } })))
        .items as Audit[],
  });

export const useBalanceChecks = () =>
  useQuery({
    queryKey: ['ledger-checks'],
    queryFn: async () => (await unwrap(api.GET('/api/v1/admin/ledger/checks'))).items as BalanceCheck[],
  });

/** After any posting, everything that shows stock is stale. */
export function useInvalidateStock() {
  const qc = useQueryClient();
  return () =>
    Promise.all([
      qc.invalidateQueries({ queryKey: qk.items }),
      qc.invalidateQueries({ queryKey: qk.moves }),
      qc.invalidateQueries({ queryKey: qk.docs }),
    ]);
}

/**
 * Base → display-unit factor per item. Read off the item's stat when it holds stock; otherwise
 * from its unit tree (fetched only for those items, cached). Needed to show reorder points,
 * which the API keeps in base units, in the unit the owners count in.
 */
export function useDisplayFactors(items: Item[] | undefined) {
  const missing = useMemo(
    () => (items ?? []).filter((it) => factorFromStat(it) === null).map((it) => it.id),
    [items],
  );
  const units = useQueries({
    queries: missing.map((id) => ({
      queryKey: ['items', id, 'units'],
      queryFn: () => unwrap(api.GET('/api/v1/items/{item_id}/units', { params: { path: { item_id: id } } })),
      staleTime: 5 * 60_000,
    })),
  });
  const unitsKey = units.map((u) => u.dataUpdatedAt).join(',');
  return useMemo(() => {
    const out = new Map<string, number>();
    (items ?? []).forEach((it) => {
      const f = factorFromStat(it);
      if (f !== null) out.set(it.id, f);
    });
    missing.forEach((id, i) => {
      const it = items!.find((x) => x.id === id)!;
      const tree = (units[i]?.data ?? []) as { uom_code: string; factor_to_base: string }[];
      const node = tree.find((u) => u.uom_code === it.display_uom_code);
      out.set(id, node ? Number(node.factor_to_base) : 1);
    });
    return out;
    // `units` is a new array every render; `unitsKey` (the queries' dataUpdatedAt stamps) is its
    // stable stand-in, so listing `units` would only defeat the memo.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [items, missing, unitsKey]);
}

/** Document summaries by id (newest ~2,000), to name the partner behind a move. */
export function useDocIndex() {
  const q = useQuery({
    queryKey: [...qk.docs, 'index'],
    queryFn: () =>
      all<DocSummary>((cursor) => unwrap(api.GET('/api/v1/documents', { params: { query: { cursor, limit: 200 } } })), 10),
    staleTime: 60_000,
  });
  return useMemo(() => new Map((q.data ?? []).map((d) => [d.id, d] as const)), [q.data]);
}
