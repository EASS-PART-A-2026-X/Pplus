import { expect, test } from '@playwright/test';
import { BAY_W, RACK_D, footprint, type EditResult, type Layout, type Rack } from '@/features/warehouse/model';
import {
  AISLE_MIN,
  accessPoint,
  aisleGaps,
  aisleWarning,
  alignRacks,
  arrayRack,
  copyRacks,
  distributeRacks,
  dockPoint,
  dragRacks,
  magnet,
  moveRacks,
  pickHeat,
  pickRoute,
  planDiff,
  removeRacks,
  reserveSlots,
  rotateRacks,
} from '@/features/warehouse/tools';
import { defaultLayout } from '@/features/warehouse/template';

const rack = (p: Partial<Rack> & Pick<Rack, 'id' | 'x' | 'z'>): Rack => ({
  code: p.id.toUpperCase(),
  zoneId: 'a',
  kind: 'rack',
  rot: 0,
  bays: 2,
  levels: 2,
  ...p,
});

const layout = (racks: Rack[], assign: Record<string, string> = {}): Layout => ({
  width: 20,
  depth: 10,
  slotCapacity: 40,
  zones: [
    { id: 'a', name: 'A', color: '#000', x: 0, z: 0, w: 10, d: 10 },
    { id: 'b', name: 'B', color: '#111', x: 10, z: 0, w: 10, d: 10 },
  ],
  racks,
  docks: [{ id: 'd1', label: 'D1', x: 2 }],
  assign,
});

const ok = (r: EditResult) => {
  if (!r.ok) throw new Error(r.reason);
  return r.layout;
};
let seq = 0;
const newId = () => `n${++seq}`;

test.describe('group edits', () => {
  test('moveRacks moves every selected rack by one snapped offset and is refused as a whole', () => {
    const l = layout([rack({ id: 'a', x: 2, z: 2 }), rack({ id: 'b', x: 6, z: 2 }), rack({ id: 'c', x: 2, z: 6 })]);
    const moved = ok(moveRacks(l, ['a', 'b'], 0.4, 1.1));
    expect(moved.racks.find((r) => r.id === 'a')).toMatchObject({ x: 2.5, z: 3 });
    expect(moved.racks.find((r) => r.id === 'b')).toMatchObject({ x: 6.5, z: 3 });
    expect(moved.racks.find((r) => r.id === 'c')).toMatchObject({ x: 2, z: 6 });
    // b would cross into zone B: allowed, and its zone follows.
    expect(ok(moveRacks(l, ['b'], 6, 0)).racks.find((r) => r.id === 'b')!.zoneId).toBe('b');
    // a onto c: the whole move is refused and names the rack.
    const bad = moveRacks(l, ['a', 'b'], 0, 4);
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.reason).toMatch(/^A: /);
  });

  test('dragRacks keeps the group offsets around the lead rack', () => {
    const l = layout([rack({ id: 'a', x: 2, z: 2 }), rack({ id: 'b', x: 6, z: 2 })]);
    const out = ok(dragRacks(l, ['a', 'b'], 'a', 3, 4));
    expect(out.racks.map((r) => [r.x, r.z])).toEqual([
      [3, 4],
      [7, 4],
    ]);
  });

  test('rotateRacks and removeRacks act on all or none', () => {
    const l = layout([rack({ id: 'a', x: 2, z: 2 }), rack({ id: 'b', x: 6, z: 2 })], { 'b/1/1': 'x' });
    expect(ok(rotateRacks(l, ['a', 'b'])).racks.every((r) => r.rot === 90)).toBe(true);
    const r = removeRacks(l, ['a', 'b']);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toContain('B');
    expect(ok(removeRacks(l, ['a'])).racks.map((x) => x.id)).toEqual(['b']);
  });

  test('alignRacks lines up edges exactly, even off the grid', () => {
    const l = layout([rack({ id: 'a', x: 2, z: 2, bays: 2 }), rack({ id: 'b', x: 3, z: 6, bays: 3 })]);
    const out = ok(alignRacks(l, ['a', 'b'], 'minX'));
    const [fa, fb] = out.racks.map(footprint);
    expect(fa!.minX).toBeCloseTo(fb!.minX, 6);
    expect(fa!.minX).toBeCloseTo(2 - BAY_W, 6);
    expect(alignRacks(l, ['a'], 'minX').ok).toBe(false);
  });

  test('distributeRacks makes the gaps equal and keeps the outer racks', () => {
    const l = layout([rack({ id: 'a', x: 2, z: 1 }), rack({ id: 'b', x: 2, z: 3 }), rack({ id: 'c', x: 2, z: 9 })]);
    const out = ok(distributeRacks(l, ['a', 'b', 'c'], 'z'));
    const z = out.racks.map((r) => r.z);
    expect(z[0]).toBe(1);
    expect(z[2]).toBe(9);
    expect(z[1]).toBeCloseTo(5, 6);
    expect(distributeRacks(l, ['a', 'b'], 'z').ok).toBe(false);
  });

  test('copyRacks drops empty copies into the nearest free spot with fresh codes', () => {
    const l = layout([rack({ id: 'a', x: 2, z: 2, code: 'A-01' })], { 'a/1/1': 'x' });
    const r = copyRacks(l, ['a'], newId);
    const out = ok(r);
    expect(r.ids).toHaveLength(1);
    const copy = out.racks.find((k) => k.id === r.ids![0])!;
    expect(copy.code).toBe('A-02');
    expect(copy.z).toBeGreaterThan(2 + RACK_D);
    expect(Object.keys(out.assign)).toEqual(['a/1/1']); // assignments are not copied
  });

  test('arrayRack repeats a rack along an axis, or refuses the whole row', () => {
    const l = layout([rack({ id: 'a', x: 2, z: 1.5, code: 'A-01' })]);
    const r = arrayRack(l, 'a', 3, 2.5, 'z', newId);
    expect(ok(r).racks.map((k) => k.z)).toEqual([1.5, 4, 6.5, 9]);
    expect(ok(r).racks.map((k) => k.code)).toEqual(['A-01', 'A-02', 'A-03', 'A-04']);
    expect(arrayRack(l, 'a', 5, 2.5, 'z', newId).ok).toBe(false); // runs off the floor
    expect(arrayRack(l, 'a', 0, 2.5, 'z', newId).ok).toBe(false);
  });
});

test.describe('placement aids', () => {
  test('aisleGaps measures to the next rack or wall; the warning needs both faces tight', () => {
    const l = layout([rack({ id: 'a', x: 2, z: 2 }), rack({ id: 'b', x: 2, z: 4 })]);
    const a = l.racks[0]!;
    const g = aisleGaps(l, a);
    expect(g.front).toBeCloseTo(2 - RACK_D, 6);
    expect(g.back).toBeCloseTo(2 - RACK_D / 2, 6);
    expect(aisleWarning(l, a)).toContain('צר למלגזה');
    // The template keeps a 2.9 m aisle: no warnings anywhere.
    const t = defaultLayout();
    expect(t.racks.map((r) => aisleWarning(t, r)).filter(Boolean)).toEqual([]);
    expect(AISLE_MIN).toBeLessThan(2.9);
  });

  test('magnet pulls a near edge onto a neighbour and returns a guide', () => {
    const l = layout([rack({ id: 'a', x: 2, z: 2 }), rack({ id: 'b', x: 8, z: 6, bays: 3 })]);
    const b = l.racks[1]!;
    const fa = footprint(l.racks[0]!);
    const m = magnet(l, b, fa.minX + (3 * BAY_W) / 2 + 0.2, 6);
    expect(footprint({ ...b, x: m.x, z: m.z }).minX).toBeCloseTo(fa.minX, 6);
    expect(m.guides).toHaveLength(1);
    expect(m.guides[0]).toMatchObject({ axis: 'x' });
    expect(magnet(l, b, 15, 6).guides).toEqual([]);
  });
});

test.describe('plan diff', () => {
  test('lists added, removed, moved, resized and reassigned, and the stocked slots they touch', () => {
    const before = layout([rack({ id: 'a', x: 2, z: 2 }), rack({ id: 'b', x: 6, z: 2 }), rack({ id: 'c', x: 2, z: 6 })], {
      'a/1/1': 'i1',
      'c/2/2': 'i2',
    });
    const after: Layout = {
      ...before,
      racks: [{ ...before.racks[0]!, x: 2.5 }, { ...before.racks[2]!, bays: 1 }, rack({ id: 'd', x: 14, z: 2 })],
      assign: { 'a/1/1': 'i3', 'c/2/2': 'i2' },
    };
    const stock = { 'a/1/1': { itemId: 'i1', qty: 5, capacity: 40 }, 'c/2/2': { itemId: 'i2', qty: 5, capacity: 40 } };
    const d = planDiff(before, after, stock);
    expect(d.added.map((r) => r.id)).toEqual(['d']);
    expect(d.removed.map((r) => r.id)).toEqual(['b']);
    expect(d.moved.map((m) => m.to.id)).toEqual(['a']);
    expect(d.resized.map((m) => m.to.id)).toEqual(['c']);
    expect(d.reassigned).toEqual(['a/1/1']);
    expect(d.stockSlots.sort()).toEqual(['a/1/1', 'c/2/2']);
    expect(d.count).toBe(5);
    expect(planDiff(before, before, stock).count).toBe(0);
  });
});

test.describe('pick route', () => {
  test('access points stand in the aisle, on the side the picker comes from', () => {
    const r = rack({ id: 'a', x: 5, z: 5, bays: 2 });
    const p = accessPoint(r, 1, 0, 9);
    expect(p.x).toBeCloseTo(5 - BAY_W / 2, 6);
    expect(p.z).toBeCloseTo(5 + RACK_D / 2 + 0.6, 6);
    expect(accessPoint(r, 2, 0, 0).z).toBeLessThan(5);
    const rot = { ...r, rot: 90 as const };
    expect(accessPoint(rot, 1, 9, 0).x).toBeGreaterThan(5);
  });

  test('visits stops nearest-first, walks around racks and comes back', () => {
    const l = layout([rack({ id: 'a', x: 5, z: 5, bays: 4 }), rack({ id: 'b', x: 15, z: 5, bays: 4 })]);
    const start = dockPoint(l);
    expect(start).toEqual({ x: 2, z: 9.25 });
    const route = pickRoute(
      l,
      [
        { itemId: 'far', ref: { rackId: 'b', level: 1, bay: 4 } },
        { itemId: 'near', ref: { rackId: 'a', level: 1, bay: 1 } },
        { itemId: 'gone', ref: { rackId: 'zz', level: 1, bay: 1 } },
      ],
      start,
    );
    expect(route.stops.map((s) => s.itemId)).toEqual(['near', 'far']);
    expect(route.path[0]![0]).toBeCloseTo(2.25, 6);
    const last = route.path[route.path.length - 1]!;
    expect(Math.abs(last[0] - start.x) + Math.abs(last[1] - start.z)).toBeLessThan(1);
    expect(route.metres).toBeGreaterThan(20);
    // No corner of the walk is inside a rack.
    for (const [x, z] of route.path)
      for (const r of l.racks) {
        const f = footprint(r);
        expect(x > f.minX && x < f.maxX && z > f.minZ && z < f.maxZ).toBe(false);
      }
  });

  test('an empty pick list is an empty route', () => {
    const r = pickRoute(layout([]), [], { x: 1, z: 1 });
    expect(r).toMatchObject({ stops: [], path: [], metres: 0 });
  });
});

test.describe('reservations', () => {
  test('reserveSlots keeps a whole rack or one level for a product, free slots unless told to overwrite', () => {
    const l = layout([rack({ id: 'a', x: 2, z: 2, bays: 2, levels: 2 })], { 'a/1/1': 'other' });
    const r = reserveSlots(l, 'a', 'p', {});
    expect(r.changed).toBe(3);
    expect(ok(r).assign).toEqual({ 'a/1/1': 'other', 'a/1/2': 'p', 'a/2/1': 'p', 'a/2/2': 'p' });
    expect(ok(reserveSlots(l, 'a', 'p', { level: 1, overwrite: true })).assign).toEqual({ 'a/1/1': 'p', 'a/1/2': 'p' });
    expect(reserveSlots(l, 'a', 'p', { level: 3 }).ok).toBe(false);
    const full = ok(r);
    expect(reserveSlots(full, 'a', 'p', {}).ok).toBe(false); // nothing left to take
    expect(ok(reserveSlots(full, 'a', null, {}, 'p')).assign).toEqual({ 'a/1/1': 'other' });
    expect(ok(reserveSlots(full, 'a', null, { level: 1 })).assign).toEqual({ 'a/2/1': 'p', 'a/2/2': 'p' });
  });
});

test.describe('lenses', () => {
  test('pickHeat counts shipment lines per item against the busiest, and notes what moved', () => {
    const { heat, moved } = pickHeat([
      { item_id: 'a', line_id: 'l1', document_kind: 'shipment' },
      { item_id: 'a', line_id: 'l1', document_kind: 'shipment' }, // same line, two moves
      { item_id: 'a', line_id: 'l2', document_kind: 'shipment' },
      { item_id: 'b', line_id: 'l3', document_kind: 'shipment' },
      { item_id: 'c', line_id: 'l4', document_kind: 'receipt' },
    ]);
    expect(heat.get('a')).toBe(1);
    expect(heat.get('b')).toBe(0.5);
    expect(heat.has('c')).toBe(false);
    expect([...moved].sort()).toEqual(['a', 'b', 'c']);
  });
});
