import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/api/client';
import type { Layout } from './model';

const m = vi.hoisted(() => ({
  shape: { data: undefined as undefined | { capabilities: string[] }, isPending: false },
  get: vi.fn(),
  put: vi.fn(),
  post: vi.fn(),
  patch: vi.fn(),
}));
vi.mock('@/api/hooks', () => ({ useShape: () => m.shape }));
vi.mock('@/api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/client')>();
  return { ...actual, api: { GET: m.get, PUT: m.put, POST: m.post, PATCH: m.patch } };
});

import {
  conflictOf,
  createWarehouse,
  errorText,
  fetchServerSites,
  fromPlan,
  loadActive,
  patchWarehouse,
  putLayout,
  saveActive,
  toPlan,
  useStorageMode,
} from './server';

const layout: Layout = {
  width: 48,
  depth: 30,
  slotCapacity: 40,
  assign: { 'r1/1/1': 'item-1' },
  zones: [{ id: 'a', name: 'שקיות', color: '#0F6E56', x: 1.5, z: 1.5, w: 23, d: 16 }],
  racks: [{ id: 'r1', code: 'A-01', zoneId: 'a', kind: 'rack', x: 7, z: 4, rot: 90, bays: 6, levels: 4 }],
  docks: [{ id: 'd1', label: 'רמפה 1', x: 5 }],
  fixtures: [{ id: 'f1', kind: 'office', x: 12.3333333, z: 4, rot: 0, label: 'משרד' }],
};

beforeEach(() => {
  localStorage.clear();
  m.get.mockReset();
  m.put.mockReset();
  m.post.mockReset();
  m.patch.mockReset();
  m.shape = { data: undefined, isPending: false };
});

describe('plan conversion (UI metres ↔ API decimal strings)', () => {
  it('sends metres as decimal strings rounded to three places, and snake-cases the fields', () => {
    const p = toPlan(layout) as Required<ReturnType<typeof toPlan>>;
    expect(p.width).toBe('48');
    expect(p.fixtures[0]!.x).toBe('12.333');
    expect(p.racks[0]).toMatchObject({ zone_id: 'a', rot: 90, bays: 6, levels: 4 });
    expect(p.docks[0]).toEqual({ id: 'd1', label: 'רמפה 1', x: '5' });
    expect(p.assign).toEqual({ 'r1/1/1': 'item-1' });
    expect(p.slot_capacity).toBe('40');
  });

  it('a locked fixture keeps its flag through the conversion', () => {
    const l = { ...layout, fixtures: [{ id: 'f', kind: 'pillar' as const, x: 1, z: 1, rot: 0 as const, locked: true }] };
    expect(toPlan(l).fixtures?.[0]?.locked).toBe(true);
  });

  it('reads a plan back, turning the API strings into numbers and half turns into square ones', () => {
    const back = fromPlan({
      width: '48',
      depth: '30',
      slot_capacity: '40',
      zones: [{ id: 'a', name: 'x', color: '#000000', x: '1.5', z: '1.5', w: '2', d: '3' }],
      racks: [{ id: 'r', code: 'A', zone_id: null, kind: 'rack', x: '7', z: '4', rot: 270, bays: 2, levels: 1 }],
      docks: [{ id: 'd', label: 'l', x: '5' }],
      fixtures: [{ id: 'f', kind: 'office', x: '1', z: '2', rot: 90, label: 'משרד', locked: true }],
      assign: { k: 'v' },
    } as never);
    expect(back.width).toBe(48);
    expect(back.racks[0]).toMatchObject({ zoneId: '', rot: 90, x: 7 });
    expect(back.fixtures![0]).toMatchObject({ rot: 90, label: 'משרד', locked: true });
    expect(back.slotCapacity).toBe(40);
  });

  it('a missing or non-positive capacity falls back to the default', () => {
    expect(fromPlan({ width: '1', depth: '1', slot_capacity: '0' } as never).slotCapacity).toBe(40);
  });

  it('a rotation that is neither a quarter nor a half turn is square', () => {
    const back = fromPlan({ width: '1', depth: '1', slot_capacity: '1', racks: [{ id: 'r', code: 'c', zone_id: 'a', kind: 'rack', x: '1', z: '1', rot: 45, bays: 1, levels: 1 }] } as never);
    expect(back.racks[0]!.rot).toBe(0);
  });
});

describe('fetching and saving warehouses', () => {
  it('fetches each warehouse; one with no plan yet is version 0 with no layout', async () => {
    m.get.mockImplementation(async (path: string) => {
      if (path === '/api/v1/warehouses') {
        return { data: { items: [{ location: { id: 'l1', name: 'צפון' }, layout_version: 3 }, { location: { id: 'l2', name: 'דרום' }, layout_version: null }] }, response: new Response() };
      }
      return { data: { version: 3, plan: { width: '10', depth: '10', slot_capacity: '5' } }, response: new Response() };
    });
    const sites = await fetchServerSites();
    expect(sites[0]).toMatchObject({ id: 'l1', name: 'צפון', version: 3 });
    expect(sites[0]!.layout!.width).toBe(10);
    expect(sites[1]).toEqual({ id: 'l2', name: 'דרום', version: 0, layout: null });
  });

  it('a plan removed or saved in between reads as "no plan yet"', async () => {
    m.get.mockImplementation(async (path: string) => {
      if (path === '/api/v1/warehouses') return { data: { items: [{ location: { id: 'l1', name: 'x' }, layout_version: 1 }] }, response: new Response() };
      throw new ApiError(404, null);
    });
    const [site] = await fetchServerSites();
    expect(site).toMatchObject({ version: 0, layout: null });
  });

  it('other failures are raised', async () => {
    m.get.mockImplementation(async (path: string) => {
      if (path === '/api/v1/warehouses') return { data: { items: [{ location: { id: 'l1', name: 'x' }, layout_version: 1 }] }, response: new Response() };
      throw new ApiError(500, null);
    });
    await expect(fetchServerSites()).rejects.toBeInstanceOf(ApiError);
  });

  it('saves a plan read at a version with an idempotency key and returns the new version', async () => {
    m.put.mockResolvedValue({ data: { version: 4 }, response: new Response() });
    const v = await putLayout('l1', 3, layout);
    expect(v).toBe(4);
    const [path, init] = m.put.mock.calls[0]!;
    expect(path).toBe('/api/v1/warehouses/{location_id}/layout');
    expect(init.params.path.location_id).toBe('l1');
    expect(init.params.header['Idempotency-Key']).toBeTruthy();
    expect(init.body.version).toBe(3);
  });

  it('creates and renames a warehouse through the locations API', async () => {
    m.post.mockResolvedValue({ data: { id: 'l9', name: 'חדש' }, response: new Response() });
    await expect(createWarehouse('חדש')).resolves.toEqual({ id: 'l9', name: 'חדש' });
    m.patch.mockResolvedValue({ data: {}, response: new Response() });
    await patchWarehouse('l9', { name: 'שונה', is_active: false });
    expect(m.patch.mock.calls[0]![1].body).toEqual({ name: 'שונה', is_active: false });
  });
});

describe('conflicts and messages', () => {
  it('a version conflict reports the current version', () => {
    const e = new ApiError(409, { code: 'version.conflict', current_version: 7 } as never);
    expect(conflictOf(e)).toEqual({ version: 7 });
    expect(conflictOf(new ApiError(409, { code: 'version.conflict' } as never))).toEqual({ version: 0 });
    expect(conflictOf(new ApiError(500, { code: 'other' } as never))).toBeNull();
    expect(conflictOf(new Error('x'))).toBeNull();
  });

  it('errors become a sentence the person can act on', () => {
    expect(errorText(new ApiError(400, { message_he: 'לא תקין' } as never))).toBe('לא תקין');
    expect(errorText(new TypeError('x'))).toBe('אין חיבור לשרת. נסו שוב בעוד רגע.');
  });
});

describe('storage mode', () => {
  it('pending until the shape is known, server when the locations capability is on, else this device', () => {
    m.shape = { data: undefined, isPending: true };
    expect(renderHook(() => useStorageMode()).result.current).toBe('pending');
    m.shape = { data: { capabilities: ['locations'] }, isPending: false };
    expect(renderHook(() => useStorageMode()).result.current).toBe('server');
    m.shape = { data: { capabilities: [] }, isPending: false };
    expect(renderHook(() => useStorageMode()).result.current).toBe('local');
  });
});

describe('the warehouse last looked at (per device)', () => {
  it('remembers the choice and reads it back', () => {
    expect(loadActive()).toBeNull();
    saveActive('l1');
    expect(loadActive()).toBe('l1');
  });

  it('a blocked store does not break the screen', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    expect(() => saveActive('x')).not.toThrow();
    expect(loadActive()).toBeNull();
    vi.restoreAllMocks();
  });
});
