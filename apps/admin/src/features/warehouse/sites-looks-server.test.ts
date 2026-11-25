import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Item, Layout, Rack } from './model';
import { slotKey, DEFAULT_CAPACITY } from './model';
import {
  activeSite,
  addSite,
  combine,
  combineStock,
  emptyLayout,
  loadSites,
  parseSites,
  placedElsewhere,
  removeSite,
  renameSite,
  saveSites,
  SEP,
  SITE_GAP,
  sitesWithItem,
  splitRackId,
  stockAcross,
  withLayout,
  type Sites,
} from './sites';
import { defaultLayout } from './template';
import { defaultPack, isHex, isPack, KRAFT, parseLooks, patchLooks, PALETTE, LOOKS_KEY, useLooks } from './looks';

beforeEach(() => {
  localStorage.clear();
});

const small = (over: Partial<Layout> = {}): Layout => ({
  width: 10,
  depth: 8,
  slotCapacity: 10,
  assign: {},
  zones: [{ id: 'a', name: 'א', color: '#0F6E56', x: 0, z: 0, w: 10, d: 8 }],
  racks: [{ id: 'r1', code: 'A-01', zoneId: 'a', kind: 'rack', x: 4, z: 3, rot: 0, bays: 2, levels: 1 } as Rack],
  docks: [{ id: 'd1', label: 'רמפה', x: 2 }],
  ...over,
});

const sitesOf = (...ls: Layout[]): Sites => ({
  active: 's1',
  sites: ls.map((l, i) => ({ id: `s${i + 1}`, name: `מחסן ${i + 1}`, layout: l })),
});

describe('parsing and storing sites', () => {
  it('returns null for nothing, garbage or a list with no usable warehouse', () => {
    expect(parseSites(null)).toBeNull();
    expect(parseSites('{nope')).toBeNull();
    expect(parseSites(JSON.stringify({ sites: 'x' }))).toBeNull();
    expect(parseSites(JSON.stringify({ sites: [{ id: 1 }] }))).toBeNull();
  });

  it('keeps valid warehouses, repairs a bad capacity, and falls back to the first site when the active one is gone', () => {
    const raw = JSON.stringify({
      active: 'gone',
      sites: [
        { id: 'x', name: 'א', layout: { ...small(), slotCapacity: -1 } },
        { id: 'bad', name: 'ב', layout: { width: 'no' } },
      ],
    });
    const parsed = parseSites(raw)!;
    expect(parsed.sites.map((s) => s.id)).toEqual(['x']);
    expect(parsed.sites[0]!.layout.slotCapacity).toBe(DEFAULT_CAPACITY);
    expect(parsed.active).toBe('x');
  });

  it('saves and loads, and reads the single plan kept before warehouses existed', () => {
    const s = sitesOf(small());
    expect(saveSites(s)).toBe(true);
    expect(loadSites()!.sites).toHaveLength(1);
    localStorage.clear();
    localStorage.setItem('pplus.warehouse.layout.v2', JSON.stringify(small()));
    const legacy = loadSites('ראשי')!;
    expect(legacy.sites[0]!.name).toBe('ראשי');
    expect(legacy.active).toBe('s1');
  });

  it('loadSites returns null when nothing is stored, and survives a blocked store', () => {
    expect(loadSites()).toBeNull();
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    expect(loadSites()).toBeNull();
    vi.restoreAllMocks();
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('quota');
    });
    expect(saveSites(sitesOf(small()))).toBe(false);
    vi.restoreAllMocks();
  });
});

describe('managing the list of warehouses', () => {
  it('adds a sample, an empty or a copied warehouse, and makes it active', () => {
    const base = sitesOf(small());
    const t = addSite(base, 'template');
    expect(t.active).toBe('s2');
    expect(t.sites[1]!.layout.racks.length).toBe(defaultLayout().racks.length);
    const e = addSite(base, 'empty', undefined, '  חדש  ');
    expect(e.sites[1]).toMatchObject({ name: 'חדש' });
    expect(e.sites[1]!.layout.racks).toEqual([]);
    const c = addSite(base, 'copy', base.sites[0]!.layout);
    expect(c.sites[1]!.layout.racks).toEqual(base.sites[0]!.layout.racks);
    expect(c.sites[1]!.layout.racks).not.toBe(base.sites[0]!.layout.racks);
  });

  it('copying without a source falls back to an empty floor, and names skip taken names', () => {
    const base = sitesOf(small());
    const r = addSite(base, 'copy');
    expect(r.sites[1]!.layout.racks).toEqual([]);
    expect(r.sites[1]!.name).toBe('מחסן 2');
  });

  it('renames with validation: blank, too long, or a name already in use', () => {
    const s = sitesOf(small(), small());
    expect(renameSite(s, 's1', '  ')).toEqual({ ok: false, reason: 'למחסן צריך שם' });
    expect(renameSite(s, 's1', 'x'.repeat(41))).toMatchObject({ ok: false });
    expect(renameSite(s, 's1', 'מחסן 2')).toEqual({ ok: false, reason: 'כבר יש מחסן בשם הזה' });
    const ok = renameSite(s, 's1', ' צפון ');
    expect(ok.ok && ok.sites.sites[0]!.name).toBe('צפון');
  });

  it('removes a warehouse but keeps at least one, moving the active choice if needed', () => {
    const s = sitesOf(small(), small());
    expect(removeSite(sitesOf(small()), 's1')).toEqual({ ok: false, reason: 'צריך לפחות מחסן אחד' });
    expect(removeSite(s, 'nope')).toEqual({ ok: false, reason: 'המחסן לא נמצא' });
    const r = removeSite({ ...s, active: 's2' }, 's2');
    expect(r.ok && r.sites.active).toBe('s1');
    const keepActive = removeSite({ ...s, active: 's2' }, 's1');
    expect(keepActive.ok && keepActive.sites.active).toBe('s2');
  });

  it('activeSite returns the chosen one, or the first if the choice is unknown', () => {
    const s = sitesOf(small(), small());
    expect(activeSite({ ...s, active: 's2' }).id).toBe('s2');
    expect(activeSite({ ...s, active: 'zz' }).id).toBe('s1');
  });

  it('withLayout replaces one warehouse plan and leaves the others', () => {
    const s = sitesOf(small(), small());
    const next = withLayout(s, 's2', small({ width: 99 }));
    expect(next.sites[1]!.layout.width).toBe(99);
    expect(next.sites[0]!.layout.width).toBe(10);
  });

  it('the empty floor has one zone and one dock', () => {
    const e = emptyLayout();
    expect(e.zones).toHaveLength(1);
    expect(e.docks).toHaveLength(1);
  });
});

describe('stock across warehouses', () => {
  const item = (over: Partial<Item> & { id: string }): Item => ({ sku: 'S', name: 'מוצר', unit: 'carton', onHand: 0, low: false, ...over });

  it('pours an item over its slots in all warehouses, in warehouse order', () => {
    const a = small({ assign: { [slotKey({ rackId: 'r1', level: 1, bay: 1 })]: 'it' }, slotCapacity: 10 });
    const b = small({ racks: [{ ...small().racks[0]!, id: 'r9' }], assign: { [slotKey({ rackId: 'r9', level: 1, bay: 2 })]: 'it' }, slotCapacity: 10 });
    const sites = sitesOf(a, b).sites;
    const out = stockAcross(sites, [item({ id: 'it', onHand: 15 })]);
    expect(out.get('s1')![slotKey({ rackId: 'r1', level: 1, bay: 1 })]!.qty).toBe(10);
    expect(out.get('s2')![slotKey({ rackId: 'r9', level: 1, bay: 2 })]!.qty).toBe(5);
  });

  it('an item with no stock or no slot contributes nothing', () => {
    const a = small({ assign: { [slotKey({ rackId: 'r1', level: 1, bay: 1 })]: 'it' } });
    const out = stockAcross(sitesOf(a).sites, [item({ id: 'it', onHand: 0 }), item({ id: 'lost', onHand: 4 })]);
    expect(out.get('s1')).toEqual({});
  });

  it('placedElsewhere lists items placed in other warehouses only', () => {
    const a = small({ assign: { x: 'in-a' } });
    const b = small({ assign: { y: 'in-b' } });
    const sites = sitesOf(a, b).sites;
    expect([...placedElsewhere(sites, 's1')]).toEqual(['in-b']);
    expect(sitesWithItem(sites, 'in-b').map((s) => s.id)).toEqual(['s2']);
  });
});

describe('the combined view', () => {
  it('lays warehouses side by side with a gap, prefixing every id and zone name', () => {
    const a = small({ assign: { [slotKey({ rackId: 'r1', level: 1, bay: 1 })]: 'it' } });
    const b = small({ width: 6 });
    const c = combine(sitesOf(a, b).sites);
    expect(c.width).toBe(10 + SITE_GAP + 6);
    expect(c.depth).toBe(8);
    expect(c.sites).toEqual([
      { id: 's1', name: 'מחסן 1', x: 0, w: 10, d: 8 },
      { id: 's2', name: 'מחסן 2', x: 10 + SITE_GAP, w: 6, d: 8 },
    ]);
    expect(c.racks[0]!.id).toBe(`s1${SEP}r1`);
    expect(c.racks[0]!.x).toBe(4);
    expect(c.zones[1]!.name).toBe('מחסן 2 · א');
    expect(c.zones[1]!.x).toBe(10 + SITE_GAP);
    expect(c.assign[`s1${SEP}${slotKey({ rackId: 'r1', level: 1, bay: 1 })}`]).toBe('it');
  });

  it('an empty list of warehouses combines to nothing', () => {
    const c = combine([]);
    expect([c.width, c.depth, c.racks.length]).toEqual([0, 0, 0]);
    expect(c.slotCapacity).toBe(DEFAULT_CAPACITY);
  });

  it('splits a combined rack id back into its warehouse and rack', () => {
    expect(splitRackId(`s2${SEP}a-01`)).toEqual({ siteId: 's2', rackId: 'a-01' });
    expect(splitRackId('a-01')).toBeNull();
  });

  it('combines stock with the warehouse prefix on every key', () => {
    const out = combineStock(new Map([['s1', { k: { itemId: 'i', qty: 1, capacity: 10 } }]]));
    expect(Object.keys(out)).toEqual([`s1${SEP}k`]);
  });
});

describe('looks (colour and pallet packing per device)', () => {
  it('recognises hex colours and packs', () => {
    expect(isHex('#AABBCC')).toBe(true);
    expect(isHex('#abc')).toBe(false);
    expect(isPack('bag')).toBe(true);
    expect(isPack('box')).toBe(false);
  });

  it('defaults the pack from the display unit', () => {
    expect(defaultPack('carton')).toBe('carton');
    expect(defaultPack('Sack')).toBe('bag');
    expect(defaultPack('roll')).toBe('wrapped');
    expect(defaultPack('גליל')).toBe('wrapped');
    expect(defaultPack('pallet')).toBe('carton');
  });

  it('parses only well-formed entries, upper-cases colours, and never throws', () => {
    const raw = JSON.stringify({
      a: { color: '#aabbcc', pack: 'bag' },
      b: { color: 'red' },
      c: { pack: 'nope' },
      d: null,
      '': { pack: 'carton' },
    });
    expect(parseLooks(raw)).toEqual({ a: { color: '#AABBCC', pack: 'bag' } });
    expect(parseLooks(null)).toEqual({});
    expect(parseLooks('{broken')).toEqual({});
    expect(parseLooks('[1,2]')).toEqual({});
  });

  it('patches one item; a null or empty patch resets it to the defaults', () => {
    const base = { a: { color: '#111111' } };
    expect(patchLooks(base, 'a', { pack: 'wrapped' })).toEqual({ a: { color: '#111111', pack: 'wrapped' } });
    expect(patchLooks(base, 'a', null)).toEqual({});
    expect(patchLooks(base, 'a', { color: 'bad' as never })).toEqual({});
    expect(base).toEqual({ a: { color: '#111111' } });
  });

  it('the palette avoids amber (reserved for low stock) and starts with the kraft shade', () => {
    expect(PALETTE[0]!.hex).toBe(KRAFT);
    expect(PALETTE.some((p) => p.hex.toLowerCase().startsWith('#f'))).toBe(false);
  });

  it('the hook stores a change and every subscriber sees it', () => {
    const one = renderHook(() => useLooks());
    const two = renderHook(() => useLooks());
    act(() => one.result.current.setLook('x', { color: '#123456' }));
    expect(two.result.current.looks).toEqual({ x: { color: '#123456' } });
    expect(JSON.parse(localStorage.getItem(LOOKS_KEY)!)).toEqual({ x: { color: '#123456' } });
    act(() => one.result.current.setLook('x', null));
    expect(localStorage.getItem(LOOKS_KEY)).toBeNull();
  });
});
