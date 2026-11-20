import { expect, test } from '@playwright/test';
import { slotsOfItem, type Item, type Layout, type Rack } from '@/features/warehouse/model';
import {
  SITE_GAP,
  addSite,
  combine,
  combineStock,
  parseSites,
  placedElsewhere,
  removeSite,
  renameSite,
  sitesWithItem,
  splitRackId,
  stockAcross,
  type Sites,
} from '@/features/warehouse/sites';

const rack = (id: string, x: number): Rack => ({ id, code: id.toUpperCase(), zoneId: 'a', kind: 'rack', x, z: 2, rot: 0, bays: 2, levels: 1 });

const layout = (racks: Rack[], assign: Record<string, string>, cap = 10, width = 10): Layout => ({
  width,
  depth: 6,
  slotCapacity: cap,
  zones: [{ id: 'a', name: 'A', color: '#000000', x: 0, z: 0, w: width, d: 6 }],
  racks,
  docks: [{ id: 'd1', label: 'רמפה 1', x: 3 }],
  assign,
});

const item = (id: string, onHand: number): Item => ({ id, sku: id, name: id, unit: 'carton', onHand, low: false });

const two = (): Sites => ({
  active: 's1',
  sites: [
    { id: 's1', name: 'צפון', layout: layout([rack('a', 3)], { 'a/1/1': 'p', 'a/1/2': 'q' }, 10, 10) },
    { id: 's2', name: 'דרום', layout: layout([rack('a', 3)], { 'a/1/1': 'p' }, 25, 12) },
  ],
});

test.describe('sites store', () => {
  test('parseSites keeps valid sites, fixes the active id and capacity, and rejects junk', () => {
    expect(parseSites(null)).toBeNull();
    expect(parseSites('nope')).toBeNull();
    expect(parseSites(JSON.stringify({ sites: [{ id: 'x' }] }))).toBeNull();
    const s = two();
    s.sites[1]!.layout.slotCapacity = -1;
    const p = parseSites(JSON.stringify({ ...s, active: 'gone' }))!;
    expect(p.active).toBe('s1');
    expect(p.sites[1]!.layout.slotCapacity).toBe(40);
  });

  test('add (template / empty / copy without products), rename, remove', () => {
    const s = two();
    const t = addSite(s, 'template');
    expect(t.active).toBe('s3');
    expect(t.sites[2]).toMatchObject({ name: 'מחסן 3' });
    expect(t.sites[2]!.layout.racks.length).toBeGreaterThan(5);
    expect(addSite(s, 'empty').sites[2]!.layout.racks).toEqual([]);
    const c = addSite(s, 'copy', s.sites[0]!.layout, 'עותק');
    expect(c.sites[2]).toMatchObject({ name: 'עותק' });
    expect(c.sites[2]!.layout.racks).toHaveLength(1);
    expect(c.sites[2]!.layout.assign).toEqual({});
    expect(s.sites[0]!.layout.assign).toEqual({ 'a/1/1': 'p', 'a/1/2': 'q' }); // source untouched

    const r = renameSite(s, 's2', ' מרכז ');
    expect(r.ok && r.sites.sites[1]!.name).toBe('מרכז');
    expect(renameSite(s, 's2', 'צפון').ok).toBe(false);
    expect(renameSite(s, 's2', ' ').ok).toBe(false);

    const gone = removeSite(s, 's1');
    expect(gone.ok && gone.sites).toMatchObject({ active: 's2' });
    expect(removeSite({ active: 's1', sites: [s.sites[0]!] }, 's1').ok).toBe(false);
  });
});

test.describe('stock across warehouses', () => {
  test('pours an item over its slots in warehouse order, each with its own capacity', () => {
    const s = two().sites;
    const st = stockAcross(s, [item('p', 30), item('q', 4), item('z', 9)]);
    expect(st.get('s1')).toEqual({
      'a/1/1': { itemId: 'p', qty: 10, capacity: 10 },
      'a/1/2': { itemId: 'q', qty: 4, capacity: 10 },
    });
    // The last slot takes the rest, even beyond its capacity: totals always match the ledger.
    expect(st.get('s2')).toEqual({ 'a/1/1': { itemId: 'p', qty: 20, capacity: 25 } });
    expect(placedElsewhere(s, 's2')).toEqual(new Set(['p', 'q']));
    expect(sitesWithItem(s, 'q').map((x) => x.id)).toEqual(['s1']);
  });
});

test.describe('combined view', () => {
  test('lays warehouses side by side with prefixed ids and names, and keeps the plan', () => {
    const s = two().sites;
    const c = combine(s);
    expect(c.width).toBe(10 + SITE_GAP + 12);
    expect(c.depth).toBe(6);
    expect(c.sites).toEqual([
      { id: 's1', name: 'צפון', x: 0, w: 10, d: 6 },
      { id: 's2', name: 'דרום', x: 10 + SITE_GAP, w: 12, d: 6 },
    ]);
    expect(c.racks.map((r) => [r.id, r.x, r.zoneId])).toEqual([
      ['s1~a', 3, 's1~a'],
      ['s2~a', 3 + 10 + SITE_GAP, 's2~a'],
    ]);
    expect(c.zones[1]!.name).toBe('דרום · A');
    expect(c.docks[1]!.x).toBe(3 + 10 + SITE_GAP);
    expect(slotsOfItem(c, 'p').map((r) => r.rackId)).toEqual(['s1~a', 's2~a']);
    expect(splitRackId('s2~a-01')).toEqual({ siteId: 's2', rackId: 'a-01' });
    expect(splitRackId('a-01')).toBeNull();
    const cs = combineStock(stockAcross(s, [item('p', 30)]));
    expect(Object.keys(cs)).toEqual(['s1~a/1/1', 's2~a/1/1']);
  });
});
