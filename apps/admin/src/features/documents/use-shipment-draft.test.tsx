import { act, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fake, fakeApiClient, setFixtures } from '@/test/fakeApi';
import { qk } from '@/api/hooks';
import { makeClient, Providers } from '@/test/render';
import { useShipmentDraft } from './use-shipment-draft';

vi.mock('@/api/client', async (orig) => ({ ...(await orig<typeof import('@/api/client')>()), api: fakeApiClient }));

const unit = { uom_code: 'unit', factor_to_base: '1' };
const pallet = { uom_code: 'pallet', factor_to_base: '100' };
const mkItem = (id: string, units: object[], display = 'unit') => ({ id, name_he: id, sku: id, is_active: true, display_uom_code: display, base_uom_code: 'unit', units });
const items = [mkItem('i1', [unit, pallet]), mkItem('i2', [unit, pallet]), mkItem('i3', [unit], 'box')];

type SLine = { id: string; item_id: string; qty: string; uom_code: string; vehicle_id: string | null; note: string | null };
const dline = (item_id: string, qty: string, vehicle_id = 'v1'): SLine => ({ id: `l-${item_id}`, item_id, qty, uom_code: 'pallet', vehicle_id, note: null });
const draft = (version: number, lines: SLine[]) => ({ id: 'd1', kind: 'shipment', status: 'draft', version, customer_id: 'c1', lines });

/** The "server": one stored draft; PATCH applies the sent lines when the version matches, else 409. */
function serve(initial: ReturnType<typeof draft>, opts: { alwaysConflict?: boolean } = {}) {
  const store = { doc: initial, patches: [] as { version: number; lines: { item_id: string; qty: string; vehicle_id?: string }[] }[] };
  setFixtures({ items, documents: [{ id: 'd1' }], documentDetails: {} });
  Object.defineProperty(fake.fixtures, 'documentDetails', { get: () => ({ d1: store.doc }), configurable: true });
  fakeApiClient.PATCH.mockImplementation(((path: string, o: { body: { version: number; lines: { item_id: string; qty: string; uom_code: string; vehicle_id?: string }[] } }) => {
    fake.calls.push({ method: 'PATCH', path, body: o.body });
    store.patches.push(o.body);
    if (opts.alwaysConflict || o.body.version !== store.doc.version)
      return Promise.resolve({ data: undefined, error: { code: 'version.conflict', message_he: 'התנגשות' }, response: new Response(null, { status: 409 }) });
    store.doc = draft(store.doc.version + 1, o.body.lines.map((l, i) => ({ id: `n${i}`, note: null, vehicle_id: null, ...l })));
    return Promise.resolve({ data: store.doc, error: undefined, response: new Response(null, { status: 200 }) });
  }) as never);
  return store;
}

let client = makeClient();
const wrapper = ({ children }: { children: ReactNode }) => <Providers client={client}>{children}</Providers>;
const patches = () => fake.calls.filter((c) => c.method === 'PATCH');
const sleep = (ms: number) => act(() => new Promise<void>((r) => setTimeout(r, ms)));

async function mount() {
  const hook = renderHook(() => useShipmentDraft('d1'), { wrapper });
  await waitFor(() => expect(hook.result.current.lines.length).toBeGreaterThan(0));
  return hook;
}

beforeEach(() => {
  fakeApiClient.PATCH.mockReset();
  client = makeClient();
});

describe('useShipmentDraft', () => {
  it('needsApproval follows the tenant rule, and approve saves then approves', async () => {
    serve(draft(1, [dline('i1', '1')]));
    Object.defineProperty(fake.fixtures, 'shape', { value: { profile: 'basic', capabilities: [], terminology: {}, rules: { require_approval_before_post: true } }, configurable: true });
    const { result } = await mount();
    await waitFor(() => expect(result.current.needsApproval).toBe(true));
    await act(() => result.current.approve());
    expect(fake.calls.some((c) => c.method === 'POST' && c.path === '/api/v1/documents/{document_id}/approve')).toBe(true);
    expect(fake.calls.some((c) => c.path === '/api/v1/documents/{document_id}/post')).toBe(false);
  });

  it('ten quick adds produce one PATCH per in-flight window with increasing versions', async () => {
    const store = serve(draft(1, [dline('i1', '1')]));
    const { result } = await mount();
    act(() => {
      for (let i = 0; i < 10; i++) result.current.add('i2', 'v1');
    });
    expect(result.current.lines.find((l) => l.item_id === 'i2')?.qty).toBe('10');
    await waitFor(() => expect(patches()).toHaveLength(1), { timeout: 2000 });
    // Adds made while that save is in flight go out together in the next one.
    act(() => {
      result.current.add('i1', 'v1');
      result.current.add('i1', 'v1');
    });
    await waitFor(() => expect(result.current.status).toBe('saved'));
    await sleep(500);
    const sent = (fake.calls.filter((c) => c.method === 'PATCH') as { body: { version: number } }[]).map((c) => c.body.version);
    expect(sent).toEqual([1, 2]);
    expect(store.doc.lines.find((l) => l.item_id === 'i1')?.qty).toBe('3');
    expect(store.doc.lines.find((l) => l.item_id === 'i2')?.qty).toBe('10');
  });

  it('saves a change that is still waiting when the screen is left', async () => {
    const store = serve(draft(1, [dline('i1', '1')]));
    const { result, unmount } = await mount();
    act(() => void result.current.add('i2', 'v1'));
    unmount();
    await waitFor(() => expect(patches()).toHaveLength(1));
    await waitFor(() => expect(store.doc.lines.some((l) => l.item_id === 'i2')).toBe(true));
  });

  it('adds one pallet, or one display unit when the item has no pallet unit', async () => {
    serve(draft(1, [dline('i1', '1')]));
    client.setQueryData(qk.item('i3'), items[2]);
    client.setQueryData(qk.item('i2'), items[1]);
    const { result } = await mount();
    act(() => {
      result.current.add('i2', 'v1');
      result.current.add('i3', 'v1');
    });
    const by = (id: string) => result.current.lines.find((l) => l.item_id === id);
    expect([by('i2')?.uom_code, by('i2')?.qty]).toEqual(['pallet', '1']);
    expect([by('i3')?.uom_code, by('i3')?.qty]).toEqual(['box', '1']);
  });

  it('409 from another writer re-applies pending adds once', async () => {
    const store = serve(draft(1, [dline('i1', '1')]));
    const { result } = await mount();
    // Another writer saved first: a line we have not seen, and a newer version.
    store.doc = draft(5, [dline('i1', '1'), dline('i2', '2', 'v2')]);
    act(() => void result.current.add('i1', 'v1'));
    await waitFor(() => expect(result.current.status).toBe('saved'), { timeout: 3000 });
    await sleep(500);
    expect(patches()).toHaveLength(2);
    expect(store.patches.map((p) => p.version)).toEqual([1, 5]);
    expect(store.doc.lines.map((l) => [l.item_id, l.qty, l.vehicle_id])).toEqual([
      ['i1', '2', 'v1'],
      ['i2', '2', 'v2'],
    ]);
    expect(result.current.conflict).toBe(false);
    expect(result.current.lines.map((l) => [l.item_id, l.qty])).toEqual([
      ['i1', '2'],
      ['i2', '2'],
    ]);
  });

  it('409 re-applies a pending move and a pending remove', async () => {
    const store = serve(draft(1, [dline('i1', '1'), dline('i2', '2')]));
    const { result } = await mount();
    await waitFor(() => expect(result.current.lines).toHaveLength(2));
    const [k1, k2] = result.current.lines.map((l) => l.key) as [string, string];
    // Another writer saved first (same lines, newer version).
    store.doc = draft(5, [dline('i1', '1'), dline('i2', '2')]);
    act(() => {
      result.current.move(k1, 'v2');
      result.current.remove(k2);
    });
    await waitFor(() => expect(result.current.status).toBe('saved'), { timeout: 3000 });
    await sleep(500);
    expect(store.patches.map((p) => p.version)).toEqual([1, 5]);
    expect(store.doc.lines.map((l) => [l.item_id, l.vehicle_id])).toEqual([['i1', 'v2']]);
    expect(result.current.lines.map((l) => [l.item_id, l.vehicle_id])).toEqual([['i1', 'v2']]);
  });

  it('second 409 sets conflict and adopts server lines', async () => {
    const store = serve(draft(1, [dline('i1', '1')]), { alwaysConflict: true });
    const { result } = await mount();
    store.doc = draft(5, [dline('i2', '7', 'v2')]);
    act(() => void result.current.add('i1', 'v1'));
    await waitFor(() => expect(result.current.conflict).toBe(true), { timeout: 3000 });
    expect(result.current.lines.map((l) => [l.item_id, l.qty])).toEqual([['i2', '7']]);
    await sleep(500);
    expect(patches()).toHaveLength(2);
  });

  it('keeps the quantity typed on a line and moves a line to another truck', async () => {
    const store = serve(draft(1, [dline('i1', '1')]));
    const { result } = await mount();
    const key = result.current.lines[0]!.key;
    act(() => {
      result.current.setQty(key, '4');
      result.current.move(key, 'v2');
    });
    await waitFor(() => expect(store.doc.lines[0]).toMatchObject({ qty: '4', vehicle_id: 'v2' }), { timeout: 2000 });
    act(() => result.current.remove(key));
    await waitFor(() => expect(store.doc.lines).toHaveLength(0), { timeout: 2000 });
  });
});
