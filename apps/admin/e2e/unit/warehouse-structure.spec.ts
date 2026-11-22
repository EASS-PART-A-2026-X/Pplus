import { expect, test } from '@playwright/test';
import type { EditResult, Layout, Rack } from '@/features/warehouse/model';
import { addDock, addZone, removeDock, removeZone, resizeFloor, updateDock, updateZone } from '@/features/warehouse/structure';

const rack = (p: Partial<Rack> & Pick<Rack, 'id' | 'x' | 'z'>): Rack => ({
  code: p.id.toUpperCase(),
  zoneId: 'a',
  kind: 'rack',
  rot: 0,
  bays: 2,
  levels: 2,
  ...p,
});

const layout = (racks: Rack[] = []): Layout => ({
  width: 20,
  depth: 10,
  slotCapacity: 40,
  zones: [
    { id: 'a', name: 'A', color: '#000000', x: 0, z: 0, w: 10, d: 10 },
    { id: 'b', name: 'B', color: '#111111', x: 10, z: 0, w: 10, d: 10 },
  ],
  racks,
  docks: [{ id: 'd1', label: 'רמפה 1', x: 4 }],
  assign: {},
});

const ok = (r: EditResult) => {
  if (!r.ok) throw new Error(r.reason);
  return r.layout;
};
const reason = (r: EditResult) => (r.ok ? '' : r.reason);

test.describe('floor', () => {
  test('grows freely and shrinks only while racks still fit; zones and docks are pulled in', () => {
    const l = layout([rack({ id: 'a', x: 2, z: 2 })]);
    expect(ok(resizeFloor(l, 30, 12))).toMatchObject({ width: 30, depth: 12 });
    const small = ok(resizeFloor(l, 14, 10));
    expect(small.zones.find((z) => z.id === 'b')!.w).toBe(4);
    expect(reason(resizeFloor(l, 10.2, 10))).toContain('ייעלם');
    expect(reason(resizeFloor(layout([rack({ id: 'a', x: 18, z: 2 })]), 15, 10))).toContain('A');
    expect(reason(resizeFloor(l, 5, 10))).toContain('בין');
    expect(ok(resizeFloor({ ...l, docks: [{ id: 'd1', label: 'x', x: 19 }] }, 14, 10)).docks[0]!.x).toBe(12.5);
  });
});

test.describe('zones', () => {
  test('update validates name, colour, bounds and overlap, and racks follow the zone under them', () => {
    const l = layout([rack({ id: 'r', x: 9, z: 2, zoneId: 'a' })]);
    expect(reason(updateZone(l, 'a', { name: '  ' }))).toContain('שם');
    expect(reason(updateZone(l, 'a', { color: 'red' }))).toContain('צבע');
    expect(reason(updateZone(l, 'a', { w: 11 }))).toContain('חופף');
    expect(reason(updateZone(l, 'b', { x: 15 }))).toContain('קירות');
    const moved = ok(updateZone(ok(updateZone(l, 'a', { w: 8 })), 'b', { x: 8, w: 12 }));
    expect(moved.racks[0]!.zoneId).toBe('b');
    expect(ok(updateZone(l, 'a', { name: ' מדפים ' })).zones[0]!.name).toBe('מדפים');
  });

  test('add finds a free spot with the next letter; remove is refused while racks stand in it', () => {
    const l = { ...layout(), zones: [{ id: 'a', name: 'A', color: '#000000', x: 0, z: 0, w: 10, d: 10 }] };
    const r = addZone(l);
    const out = ok(r);
    expect(r.id).toBe('b');
    expect(out.zones[1]).toMatchObject({ x: 10, z: 0.5, w: 6, d: 4 });
    expect(reason(addZone(layout()))).toContain('אין מקום');
    expect(reason(removeZone(layout([rack({ id: 'r', x: 2, z: 2 })]), 'a'))).toContain('מדף');
    expect(ok(removeZone(layout(), 'b')).zones.map((z) => z.id)).toEqual(['a']);
  });
});

test.describe('docks', () => {
  test('add, rename, move and remove — never closer than a door width, never the last one', () => {
    const l = layout();
    const two = ok(addDock(l));
    expect(two.docks[1]).toMatchObject({ id: 'd2', label: 'רמפה 2' });
    expect(Math.abs(two.docks[1]!.x - 4)).toBeGreaterThanOrEqual(3.5);
    expect(reason(updateDock(two, 'd2', { x: 5 }))).toContain('צמוד');
    expect(reason(updateDock(two, 'd2', { x: 19.9 }))).toContain('קיר');
    expect(ok(updateDock(two, 'd1', { label: 'שער צפון' })).docks[0]!.label).toBe('שער צפון');
    expect(reason(removeDock(l, 'd1'))).toContain('לפחות');
    expect(ok(removeDock(two, 'd1')).docks.map((d) => d.id)).toEqual(['d2']);
  });
});
