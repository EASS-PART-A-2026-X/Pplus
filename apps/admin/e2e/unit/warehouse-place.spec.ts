import { expect, test } from '@playwright/test';
import {
  dockGhost,
  fixtureGhost,
  nextDock,
  placeDockAt,
  placeFixtureAt,
  placeRackAt,
  rackGhost,
  zoneFor,
} from '@/features/warehouse/build/place';
import { RACK_PRESETS, type RackPreset } from '@/features/warehouse/build/tool';
import type { EditResult, Layout, Rack } from '@/features/warehouse/model';

const preset = (id: string): RackPreset => RACK_PRESETS.find((p) => p.id === id)!;

const rack = (p: Partial<Rack> & Pick<Rack, 'id' | 'x' | 'z'>): Rack => ({
  code: p.id.toUpperCase(),
  zoneId: 'a',
  kind: 'rack',
  rot: 0,
  bays: 4,
  levels: 3,
  ...p,
});

const layout = (racks: Rack[] = [], extra: Partial<Layout> = {}): Layout => ({
  width: 30,
  depth: 20,
  slotCapacity: 40,
  zones: [
    { id: 'a', name: 'A', color: '#000000', x: 1, z: 1, w: 13, d: 18 },
    { id: 'b', name: 'B', color: '#111111', x: 16, z: 1, w: 13, d: 18 },
  ],
  racks,
  docks: [{ id: 'd1', label: 'רמפה 1', x: 4 }],
  assign: {},
  ...extra,
});

const ok = (r: EditResult) => {
  if (!r.ok) throw new Error(r.reason);
  return r.layout;
};
const reason = (r: EditResult) => (r.ok ? '' : r.reason);

test.describe('zoneFor', () => {
  test('the zone under the point, else the nearest one, else none', () => {
    const l = layout();
    expect(zoneFor(l, 5, 5)?.id).toBe('a');
    expect(zoneFor(l, 20, 5)?.id).toBe('b');
    expect(zoneFor(l, 14.6, 5)?.id).toBe('a'); // in the gap, nearer to A's edge (14) than B's (16)
    expect(zoneFor(l, 15.6, 5)?.id).toBe('b');
    expect(zoneFor({ zones: [] }, 1, 1)).toBeUndefined();
  });
});

test.describe('placeRackAt', () => {
  test('snaps to the grid, takes the zone under its centre and that zone’s next free code', () => {
    const l = layout([rack({ id: 'a-01', code: 'A-01', x: 5, z: 3 })]);
    const next = ok(placeRackAt(l, preset('r6x4'), 7.2, 10.1, 0, 'new'));
    const r = next.racks.find((k) => k.id === 'new')!;
    expect(r).toMatchObject({ x: 7, z: 10, rot: 0, zoneId: 'a', code: 'A-02', kind: 'rack', bays: 6, levels: 4 });
    expect(next.racks).toHaveLength(2);
    expect(l.racks).toHaveLength(1); // the input is not mutated
  });

  test('an empty zone gets codes from its id; floor presets keep their kind', () => {
    const r = ok(placeRackAt(layout(), preset('f3x1'), 22, 10, 90, 'n')).racks[0]!;
    expect(r).toMatchObject({ code: 'B-01', zoneId: 'b', kind: 'floor', rot: 90, bays: 3, levels: 1 });
  });

  test('outside a zone the nearest zone is used', () => {
    const r = ok(placeRackAt(layout(), preset('r4x3'), 15.5, 10, 90, 'n')).racks[0]!;
    expect(r).toMatchObject({ zoneId: 'b', code: 'B-01' });
  });

  test('refuses what placementProblem refuses', () => {
    const l = layout([rack({ id: 'a-01', code: 'A-01', x: 5, z: 3 })]);
    expect(reason(placeRackAt(l, preset('r6x4'), 5, 3.5, 0, 'n'))).toContain('A-01');
    expect(reason(placeRackAt(l, preset('r10x5'), 2, 10, 0, 'n'))).toContain('מחוץ');
    const withTable = layout([], { fixtures: [{ id: 'f', kind: 'packing', x: 7, z: 10, rot: 0 }] });
    expect(reason(placeRackAt(withTable, preset('r4x3'), 7, 10, 0, 'n'))).toContain('ריהוט');
    expect(reason(placeRackAt(layout([], { zones: [] }), preset('r4x3'), 7, 10, 0, 'n'))).toContain('אזור');
  });

  test('exact keeps a magnet-aligned centre off the grid', () => {
    const r = ok(placeRackAt(layout(), preset('r6x4'), 7.05, 10, 0, 'n', true)).racks[0]!;
    expect(r.x).toBe(7.05);
  });
});

test.describe('rackGhost', () => {
  test('snaps, aligns onto a neighbour’s edge and reports a tight aisle', () => {
    // Two 4-bay racks at z = 3 and z = 10; a ghost between them leaves 2.4 m on each side.
    const l = layout([rack({ id: 'a-01', code: 'A-01', x: 5, z: 3 }), rack({ id: 'a-02', code: 'A-02', x: 5, z: 10 })]);
    const g = rackGhost(l, preset('r4x3'), 5.2, 6.4, 0);
    expect(g.problem).toBeNull();
    expect(g.rack).toMatchObject({ x: 5, z: 6.5, code: 'A-03', zoneId: 'a' });
    expect(g.guides.some((k) => k.axis === 'x')).toBe(true);
    expect(g.note).toContain('צר למלגזה');
  });

  test('the magnet pulls an off-grid edge onto the neighbour’s edge', () => {
    // A 6-bay ghost (8.1 m) next to a 4-bay rack: snapped centre 5.5 puts its edge at 1.45, the
    // neighbour's edge is at 2.3 — too far; at x = 6.5 the ghost edge is 2.45, pulled to 2.3.
    const l = layout([rack({ id: 'a-01', code: 'A-01', x: 5, z: 3 })]);
    const g = rackGhost(l, preset('r6x4'), 6.4, 8, 0);
    expect(g.rack!.x).toBeCloseTo(6.35, 5);
  });

  test('a free spot far from others fits with no warning; overlapping is refused with the reason', () => {
    const l = layout([rack({ id: 'a-01', code: 'A-01', x: 5, z: 3 })]);
    const free = rackGhost(l, preset('r4x3'), 22, 10, 0);
    expect(free.problem).toBeNull();
    expect(free.note).toBeNull();
    const bad = rackGhost(l, preset('r4x3'), 5, 3, 0);
    expect(bad.problem).toContain('A-01');
    expect(bad.guides).toEqual([]);
  });
});

test.describe('fixtures', () => {
  test('ghost snaps (small kinds to 0.25 m) and reports problems; placing adds the fixture', () => {
    const l = layout([rack({ id: 'a-01', code: 'A-01', x: 5, z: 3 })]);
    expect(fixtureGhost(l, 'pillar', 10.13, 10.4, 0).fixture).toMatchObject({ x: 10.25, z: 10.5 });
    expect(fixtureGhost(l, 'packing', 10.2, 10.4, 0)).toMatchObject({ fixture: { x: 10, z: 10.5 }, problem: null });
    expect(fixtureGhost(l, 'packing', 5, 3, 0).problem).toContain('A-01');
    expect(fixtureGhost(l, 'office', 1, 10, 0).problem).toContain('מחוץ');
    const next = ok(placeFixtureAt(l, 'packing', 10.2, 10.4, 90, 'f1'));
    expect(next.fixtures).toEqual([{ id: 'f1', kind: 'packing', x: 10, z: 10.5, rot: 90 }]);
  });
});

test.describe('docks', () => {
  test('next id and label skip used ones', () => {
    expect(nextDock(layout())).toEqual({ id: 'd2', label: 'רמפה 2' });
    expect(nextDock({ docks: [{ id: 'd2', label: 'x', x: 1 }] })).toEqual({ id: 'd3', label: 'רמפה 3' });
  });

  test('ghost slides along the front wall, kept inside it; too close to another dock is refused', () => {
    const l = layout();
    expect(dockGhost(l, -5).dock.x).toBe(1.5);
    expect(dockGhost(l, 99).dock.x).toBe(28.5);
    expect(dockGhost(l, 12.2)).toMatchObject({ dock: { x: 12, label: 'רמפה 2' }, problem: null });
    expect(dockGhost(l, 5).problem).toContain('רמפה 1');
  });

  test('placeDockAt snaps and adds; refuses next to another dock or off the wall', () => {
    const next = ok(placeDockAt(layout(), 12.2));
    expect(next.docks.at(-1)).toEqual({ id: 'd2', label: 'רמפה 2', x: 12 });
    expect(ok(placeDockAt(layout(), 20, 'gate')).docks.at(-1)!.id).toBe('gate');
    expect(reason(placeDockAt(layout(), 6))).toContain('צמוד');
    expect(reason(placeDockAt(layout(), 29.5))).toContain('קיר');
  });
});
