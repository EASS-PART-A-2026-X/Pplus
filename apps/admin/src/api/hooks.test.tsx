import { act, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/*
 * The hooks call `api.GET` (openapi-fetch). The mock answers by path, so each hook's real query
 * function runs end to end against the shape the API documents. `unwrap` helpers stay real.
 */
const get = vi.hoisted(() => vi.fn());
vi.mock('./client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./client')>();
  return { ...actual, api: { GET: get, POST: vi.fn(), PATCH: vi.fn(), PUT: vi.fn(), DELETE: vi.fn(), use: vi.fn() } };
});

import {
  qk,
  useAllItems,
  useAudit,
  useBalanceChecks,
  useCapabilities,
  useCategories,
  useCustomers,
  useDisplayFactors,
  useDocIndex,
  useDocument,
  useDocuments,
  useExplain,
  useInvalidateStock,
  useItem,
  useItems,
  useLocations,
  useLookups,
  useMoves,
  useReasons,
  useRecentMoves,
  useShape,
  useSuppliers,
  useUoms,
} from './hooks';
import type { Item } from './client';

const ok = (data: unknown, headers: Record<string, string> = {}) => ({
  data,
  error: undefined,
  response: new Response(null, { status: 200, headers }),
});
const fail = (status: number, body: unknown = {}) => ({
  data: undefined,
  error: body,
  response: new Response(null, { status }),
});

function wrapper(client: QueryClient) {
  return ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

function setup() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  return client;
}

beforeEach(() => {
  get.mockReset();
});

describe('query keys', () => {
  it('keeps item and document keys nested under their list keys (for invalidation)', () => {
    expect(qk.item('x')).toEqual(['items', 'x']);
    expect(qk.explain('x')).toEqual(['items', 'x', 'explain']);
    expect(qk.doc('d')).toEqual(['documents', 'd']);
  });
});

describe('reference data', () => {
  it('useShape returns the tenant shape', async () => {
    get.mockResolvedValue(ok({ terminology: {} }));
    const client = setup();
    const { result } = renderHook(() => useShape(), { wrapper: wrapper(client) });
    await waitFor(() => expect(result.current.data).toEqual({ terminology: {} }));
    expect(get).toHaveBeenCalledWith('/api/v1/tenant/shape');
  });

  it('useCapabilities returns the capability map', async () => {
    get.mockResolvedValue(ok({ barcode: true }));
    const { result } = renderHook(() => useCapabilities(), { wrapper: wrapper(setup()) });
    await waitFor(() => expect(result.current.data).toEqual({ barcode: true }));
  });

  it.each([
    ['useUoms', useUoms, '/api/v1/uoms'],
    ['useCategories', useCategories, '/api/v1/categories'],
    ['useLocations', useLocations, '/api/v1/locations'],
    ['useReasons', useReasons, '/api/v1/adjustment-reasons'],
  ])('%s unwraps the items list', async (_name, hook, path) => {
    get.mockResolvedValue(ok({ items: [{ id: '1' }] }));
    const { result } = renderHook(() => hook(), { wrapper: wrapper(setup()) });
    await waitFor(() => expect(result.current.data).toEqual([{ id: '1' }]));
    expect(get).toHaveBeenCalledWith(path);
  });

  it('a failed reference load surfaces as a query error', async () => {
    get.mockResolvedValue(fail(500, { title: 'Down' }));
    const { result } = renderHook(() => useUoms(), { wrapper: wrapper(setup()) });
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.error).toMatchObject({ status: 500 });
  });

  it('useCustomers and useSuppliers follow every cursor page', async () => {
    get
      .mockResolvedValueOnce(ok({ items: [{ id: 'c1', name: 'A' }], next_cursor: 'p2' }))
      .mockResolvedValueOnce(ok({ items: [{ id: 'c2', name: 'B' }], next_cursor: null }));
    const { result } = renderHook(() => useCustomers(), { wrapper: wrapper(setup()) });
    await waitFor(() => expect(result.current.data).toHaveLength(2));
    expect(get.mock.calls[1]![1].params.query.cursor).toBe('p2');

    get.mockResolvedValueOnce(ok({ items: [{ id: 's1' }], next_cursor: null }));
    const sup = renderHook(() => useSuppliers(), { wrapper: wrapper(setup()) });
    await waitFor(() => expect(sup.result.current.data).toEqual([{ id: 's1' }]));
  });

  it('useCustomers stops after 25 pages even if the cursor never ends', async () => {
    get.mockResolvedValue(ok({ items: [{ id: 'x' }], next_cursor: 'again' }));
    const { result } = renderHook(() => useCustomers(), { wrapper: wrapper(setup()) });
    await waitFor(() => expect(result.current.data).toHaveLength(25), { timeout: 5000 });
    expect(get).toHaveBeenCalledTimes(25);
  });
});

describe('useLookups', () => {
  it('maps ids to names and knows which locations are internal', async () => {
    get.mockImplementation(async (path: string) => {
      switch (path) {
        case '/api/v1/customers':
          return ok({ items: [{ id: 'c1', name: 'לקוח' }] });
        case '/api/v1/suppliers':
          return ok({ items: [{ id: 's1', name: 'ספק' }] });
        case '/api/v1/locations':
          return ok({ items: [{ id: 'l1', kind: 'internal' }, { id: 'l2', kind: 'external' }] });
        case '/api/v1/categories':
          return ok({ items: [{ id: 'k1', name: 'שקיות' }] });
        case '/api/v1/adjustment-reasons':
          return ok({ items: [{ code: 'damage', name: 'פגם' }] });
        default:
          throw new Error(`unexpected ${path}`);
      }
    });
    const { result } = renderHook(() => useLookups(), { wrapper: wrapper(setup()) });
    await waitFor(() => expect(result.current.ready).toBe(true));
    expect(result.current.partner.get('c1')).toBe('לקוח');
    expect(result.current.partner.get('s1')).toBe('ספק');
    expect(result.current.internal.has('l1')).toBe(true);
    expect(result.current.internal.has('l2')).toBe(false);
    expect(result.current.category.get('k1')).toMatchObject({ name: 'שקיות' });
    expect(result.current.reason.get('damage')).toMatchObject({ name: 'פגם' });
  });

  it('is not ready until locations have loaded', () => {
    get.mockReturnValue(new Promise(() => {}));
    const { result } = renderHook(() => useLookups(), { wrapper: wrapper(setup()) });
    expect(result.current.ready).toBe(false);
    expect(result.current.internal.size).toBe(0);
  });
});

describe('items', () => {
  it('useItems passes filters with a page size and returns the total from the header', async () => {
    get.mockResolvedValue(ok({ items: [{ id: 'a' }] }, { 'X-Total-Count': '42' }));
    const { result } = renderHook(() => useItems({ q: 'cup', below_reorder_point: true }), { wrapper: wrapper(setup()) });
    await waitFor(() => expect(result.current.data).toEqual({ items: [{ id: 'a' }], total: 42 }));
    expect(get.mock.calls[0]![1].params.query).toMatchObject({ q: 'cup', below_reorder_point: true, limit: 200 });
  });

  it('useItems falls back to the page length when no total is sent', async () => {
    get.mockResolvedValue(ok({ items: [{ id: 'a' }, { id: 'b' }] }));
    const { result } = renderHook(() => useItems({}), { wrapper: wrapper(setup()) });
    await waitFor(() => expect(result.current.data?.total).toBe(2));
  });

  it('useAllItems reads every page of the catalog', async () => {
    get
      .mockResolvedValueOnce(ok({ items: [{ id: '1' }], next_cursor: 'n' }))
      .mockResolvedValueOnce(ok({ items: [{ id: '2' }], next_cursor: null }));
    const { result } = renderHook(() => useAllItems(), { wrapper: wrapper(setup()) });
    await waitFor(() => expect(result.current.data).toEqual([{ id: '1' }, { id: '2' }]));
  });

  it('useItem is disabled without an id, and loads one when given', async () => {
    const off = renderHook(() => useItem(undefined), { wrapper: wrapper(setup()) });
    expect(off.result.current.fetchStatus).toBe('idle');
    expect(get).not.toHaveBeenCalled();
    get.mockResolvedValue(ok({ id: 'x', name_he: 'כוס' }));
    const on = renderHook(() => useItem('x'), { wrapper: wrapper(setup()) });
    await waitFor(() => expect(on.result.current.data).toMatchObject({ id: 'x' }));
    expect(get).toHaveBeenCalledWith('/api/v1/items/{item_id}', { params: { path: { item_id: 'x' } } });
  });

  it('useExplain is disabled without an id and loads the explanation otherwise', async () => {
    const off = renderHook(() => useExplain(undefined), { wrapper: wrapper(setup()) });
    expect(off.result.current.fetchStatus).toBe('idle');
    get.mockResolvedValue(ok({ value: 5 }));
    const on = renderHook(() => useExplain('x'), { wrapper: wrapper(setup()) });
    await waitFor(() => expect(on.result.current.data).toEqual({ value: 5 }));
  });
});

describe('moves', () => {
  it('useMoves pages with the cursor from the last page', async () => {
    get
      .mockResolvedValueOnce(ok({ items: [{ id: 'm1' }], next_cursor: 'c2' }))
      .mockResolvedValueOnce(ok({ items: [{ id: 'm2' }], next_cursor: null }));
    const { result } = renderHook(() => useMoves({ item_id: 'it' }), { wrapper: wrapper(setup()) });
    await waitFor(() => expect(result.current.data?.pages).toHaveLength(1));
    await act(async () => {
      await result.current.fetchNextPage();
    });
    await waitFor(() => expect(result.current.hasNextPage).toBe(false));
    expect(result.current.data?.pages.flatMap((p) => p.items.map((m) => m.id))).toEqual(['m1', 'm2']);
    expect(get.mock.calls[1]![1].params.query.cursor).toBe('c2');
  });

  it('useRecentMoves requests from the start of the window and follows cursors', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(new Date('2026-11-05T12:00:00Z'));
    get.mockResolvedValue(ok({ items: [{ id: 'r' }], next_cursor: null }));
    const { result } = renderHook(() => useRecentMoves(30, 'item-9'), { wrapper: wrapper(setup()) });
    await waitFor(() => expect(result.current.data).toEqual([{ id: 'r' }]));
    const q = get.mock.calls[0]![1].params.query;
    expect(q.item_id).toBe('item-9');
    expect(q.occurred_from).toBe(new Date(Date.parse('2026-11-05T12:00:00Z') - 30 * 86_400_000).toISOString());
    vi.useRealTimers();
  });

  it('useRecentMoves does nothing while disabled', () => {
    const { result } = renderHook(() => useRecentMoves(7, undefined, false), { wrapper: wrapper(setup()) });
    expect(result.current.fetchStatus).toBe('idle');
    expect(get).not.toHaveBeenCalled();
  });
});

describe('documents', () => {
  it('useDocuments pages through the list', async () => {
    get.mockResolvedValue(ok({ items: [{ id: 'd1' }], next_cursor: null }));
    const { result } = renderHook(() => useDocuments({ kind: 'receipt', status: 'draft' }), { wrapper: wrapper(setup()) });
    await waitFor(() => expect(result.current.data?.pages[0]?.items).toEqual([{ id: 'd1' }]));
    expect(get.mock.calls[0]![1].params.query).toMatchObject({ kind: 'receipt', status: 'draft', limit: 100 });
  });

  it('useDocuments stays idle when disabled', () => {
    renderHook(() => useDocuments({}, false), { wrapper: wrapper(setup()) });
    expect(get).not.toHaveBeenCalled();
  });

  it('useDocument loads one document by id, and is idle without one', async () => {
    const off = renderHook(() => useDocument(undefined), { wrapper: wrapper(setup()) });
    expect(off.result.current.fetchStatus).toBe('idle');
    get.mockResolvedValue(ok({ id: 'd', lines: [] }));
    const on = renderHook(() => useDocument('d'), { wrapper: wrapper(setup()) });
    await waitFor(() => expect(on.result.current.data).toEqual({ id: 'd', lines: [] }));
  });

  it('useDocIndex indexes up to ten pages of summaries by id', async () => {
    get.mockResolvedValue(ok({ items: [{ id: 'd1', kind: 'receipt' }], next_cursor: null }));
    const { result } = renderHook(() => useDocIndex(), { wrapper: wrapper(setup()) });
    await waitFor(() => expect(result.current.get('d1')).toMatchObject({ kind: 'receipt' }));
  });

  it('useDocIndex is empty before anything loads', () => {
    get.mockReturnValue(new Promise(() => {}));
    const { result } = renderHook(() => useDocIndex(), { wrapper: wrapper(setup()) });
    expect(result.current.size).toBe(0);
  });
});

describe('audit and ledger checks', () => {
  it('useAudit loads the log for an entity, idle without an id', async () => {
    const off = renderHook(() => useAudit('item', undefined), { wrapper: wrapper(setup()) });
    expect(off.result.current.fetchStatus).toBe('idle');
    get.mockResolvedValue(ok({ items: [{ id: 'a1' }] }));
    const on = renderHook(() => useAudit('item', 'i1'), { wrapper: wrapper(setup()) });
    await waitFor(() => expect(on.result.current.data).toEqual([{ id: 'a1' }]));
    expect(get.mock.calls[0]![1].params.query).toMatchObject({ entity: 'item', entity_id: 'i1', limit: 100 });
  });

  it('useBalanceChecks unwraps the check list', async () => {
    get.mockResolvedValue(ok({ items: [{ ok: true }] }));
    const { result } = renderHook(() => useBalanceChecks(), { wrapper: wrapper(setup()) });
    await waitFor(() => expect(result.current.data).toEqual([{ ok: true }]));
  });
});

describe('useInvalidateStock', () => {
  it('marks items, moves and documents as stale after a posting', async () => {
    const client = setup();
    const spy = vi.spyOn(client, 'invalidateQueries').mockResolvedValue(undefined);
    const { result } = renderHook(() => useInvalidateStock(), { wrapper: wrapper(client) });
    await act(async () => {
      await result.current();
    });
    expect(spy.mock.calls.map(([f]) => f?.queryKey)).toEqual([qk.items, qk.moves, qk.docs]);
  });
});

describe('useDisplayFactors', () => {
  const item = (over: Partial<Item>): Item =>
    ({
      id: 'i',
      base_uom_code: 'unit',
      display_uom_code: 'carton',
      stat: { on_hand: '0', on_hand_display: '0' },
      ...over,
    }) as unknown as Item;

  it('reads a factor from the stat when the item holds stock', () => {
    const items = [item({ id: 'a', stat: { on_hand: '500', on_hand_display: '2' } as Item['stat'] })];
    const { result } = renderHook(() => useDisplayFactors(items), { wrapper: wrapper(setup()) });
    expect(result.current.get('a')).toBe(250);
  });

  it('an item in the base unit has factor 1 with no request', () => {
    const items = [item({ id: 'b', base_uom_code: 'unit', display_uom_code: 'unit' })];
    const { result } = renderHook(() => useDisplayFactors(items), { wrapper: wrapper(setup()) });
    expect(result.current.get('b')).toBe(1);
    expect(get).not.toHaveBeenCalled();
  });

  it('otherwise fetches the unit tree and uses the factor of the display unit', async () => {
    get.mockResolvedValue(
      ok([
        { uom_code: 'unit', factor_to_base: '1' },
        { uom_code: 'carton', factor_to_base: '250' },
      ]),
    );
    const items = [item({ id: 'c' })];
    const { result } = renderHook(() => useDisplayFactors(items), { wrapper: wrapper(setup()) });
    await waitFor(() => expect(result.current.get('c')).toBe(250));
    expect(get).toHaveBeenCalledWith('/api/v1/items/{item_id}/units', { params: { path: { item_id: 'c' } } });
  });

  it('defaults to factor 1 when the tree has no display unit', async () => {
    get.mockResolvedValue(ok([{ uom_code: 'unit', factor_to_base: '1' }]));
    const items = [item({ id: 'd' })];
    const { result } = renderHook(() => useDisplayFactors(items), { wrapper: wrapper(setup()) });
    await waitFor(() => expect(get).toHaveBeenCalled());
    await waitFor(() => expect(result.current.get('d')).toBe(1));
  });

  it('is empty without items', () => {
    const { result } = renderHook(() => useDisplayFactors(undefined), { wrapper: wrapper(setup()) });
    expect(result.current.size).toBe(0);
  });
});

describe('useReasons and useSuppliers wiring', () => {
  it('useSuppliers is keyed under the suppliers list', () => {
    expect(qk.suppliers).toEqual(['suppliers']);
  });
});
