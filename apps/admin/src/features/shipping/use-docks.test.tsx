import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Dock } from '@/features/warehouse/model';
import { dockOccupancy, type DockRow } from './use-docks';

const row = (over: Partial<DockRow>): DockRow => ({
  document_id: 'd1',
  document_number: null,
  partner_name: null,
  document_date: '2026-11-24',
  vehicle_id: 'v1',
  location_id: 'loc',
  dock_id: null,
  ...over,
});
const docks: Dock[] = [
  { id: 'a', label: 'A', x: 0 },
  { id: 'b', label: 'B', x: 4 },
];

describe('dockOccupancy', () => {
  it('maps rows to the docks they hold', () => {
    const r = row({ dock_id: 'a' });
    const { byDock, staging } = dockOccupancy([r], docks);
    expect(byDock.get('a')).toBe(r);
    expect(staging).toEqual([]);
  });

  it('puts null and unknown dock ids in staging', () => {
    const nul = row({ vehicle_id: 'v2' });
    const gone = row({ vehicle_id: 'v3', dock_id: 'removed-dock' });
    const { byDock, staging } = dockOccupancy([nul, gone], docks);
    expect(byDock.size).toBe(0);
    expect(staging).toEqual([nul, gone]);
  });
});

const wrapper = ({ children }: { children: ReactNode }) => (
  <QueryClientProvider client={new QueryClient({ defaultOptions: { mutations: { retry: false } } })}>{children}</QueryClientProvider>
);

describe('useAssignDock', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  async function load(respond: (req: Request) => Response) {
    vi.stubEnv('VITE_API_ORIGIN', 'http://api.test');
    const calls: Request[] = [];
    vi.stubGlobal('fetch', vi.fn(async (req: Request) => (calls.push(req), respond(req))));
    vi.resetModules();
    return { ...(await import('./use-docks')), calls };
  }
  const args = { documentId: 'doc', vehicleId: 'veh', locationId: 'loc', dockId: 'a', candidates: [] };

  it('rejects with the problem code on 409 dock.taken', async () => {
    const { useAssignDock } = await load(
      () => new Response(JSON.stringify({ code: 'dock.taken', message_he: 'תפוס' }), { status: 409, headers: { 'Content-Type': 'application/json' } }),
    );
    const { result } = renderHook(() => useAssignDock(), { wrapper });
    await act(async () => {
      await result.current.mutateAsync(args).catch(() => undefined);
    });
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect((result.current.error as { code: string }).code).toBe('dock.taken');
  });

  it('PUTs the body with an Idempotency-Key', async () => {
    const out = { document_id: 'doc', vehicle_id: 'veh', location_id: 'loc', dock_id: 'a' };
    const { useAssignDock, calls } = await load(() => new Response(JSON.stringify(out), { status: 200, headers: { 'Content-Type': 'application/json' } }));
    const { result } = renderHook(() => useAssignDock(), { wrapper });
    await act(async () => {
      await result.current.mutateAsync({ ...args, candidates: ['a', 'b'] });
    });
    expect(calls[0]!.method).toBe('PUT');
    expect(new URL(calls[0]!.url).pathname).toBe('/api/v1/documents/doc/trucks/veh/dock');
    expect(calls[0]!.headers.get('Idempotency-Key')).toBeTruthy();
    expect(await calls[0]!.json()).toEqual({ location_id: 'loc', dock_id: 'a', candidates: ['a', 'b'] });
  });
});

describe('useUnassignDock', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it('DELETEs with an Idempotency-Key', async () => {
    vi.stubEnv('VITE_API_ORIGIN', 'http://api.test');
    const calls: Request[] = [];
    vi.stubGlobal('fetch', vi.fn(async (req: Request) => (calls.push(req), new Response(null, { status: 204 }))));
    vi.resetModules();
    const { useUnassignDock } = await import('./use-docks');
    const { result } = renderHook(() => useUnassignDock(), { wrapper });
    await act(async () => {
      await result.current.mutateAsync({ documentId: 'doc', vehicleId: 'veh' });
    });
    expect(calls[0]!.method).toBe('DELETE');
    expect(calls[0]!.headers.get('Idempotency-Key')).toBeTruthy();
  });
});
