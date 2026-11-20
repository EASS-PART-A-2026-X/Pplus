import { expect, test } from '@playwright/test';
import {
  addZoneRect,
  dockAt,
  draftZone,
  handlePoint,
  hitTarget,
  insideRect,
  measure,
  metres,
  moveRect,
  obstacles,
  rectFrom,
  resizeRect,
  sizeText,
  wallPoints,
  wallResize,
} from '@/features/warehouse/build/blueprint-geo';
import type { Layout, Rack } from '@/features/warehouse/model';
import { FLOOR_MAX, FLOOR_MIN } from '@/features/warehouse/structure';

const rack = (p: Partial<Rack> & Pick<Rack, 'id' | 'x' | 'z'>): Rack => ({
  code: p.id.toUpperCase(),
  zoneId: 'a',
  kind: 'rack',
  rot: 0,
  bays: 2, // 2.7 m along x, 1.1 m along z
  levels: 2,
  ...p,
});

const layout = (racks: Rack[] = []): Layout => ({
  width: 20,
  depth: 10,
  slotCapacity: 40,
  zones: [
    { id: 'a', name: 'A', color: '#0F6E56', x: 0, z: 0, w: 8, d: 10 },
    { id: 'b', name: 'B', color: '#3B6FB6', x: 12, z: 0, w: 8, d: 5 },
  ],
  racks,
  docks: [
    { id: 'd1', label: 'רמפה 1', x: 4 },
    { id: 'd2', label: 'רמפה 2', x: 10 },
  ],
  assign: {},
});

test.describe('blueprint geometry', () => {
  test('rectFrom snaps both corners, orders them and stays on the floor', () => {
    expect(rectFrom({ x: 5.2, z: 7.9 }, { x: 1.1, z: 2.3 })).toEqual({ x: 1, z: 2.5, w: 4, d: 5.5 });
    expect(rectFrom({ x: -3, z: 2 }, { x: 25, z: 12 }, { width: 20, depth: 10 })).toEqual({ x: 0, z: 2, w: 20, d: 8 });
    expect(rectFrom({ x: 3, z: 3 }, { x: 3.1, z: 3.1 })).toEqual({ x: 3, z: 3, w: 0, d: 0 });
  });

  test('handles sit on corners and edge midpoints', () => {
    const r = { x: 2, z: 1, w: 6, d: 4 };
    expect(handlePoint(r, 'nw')).toEqual({ x: 2, z: 1 });
    expect(handlePoint(r, 'n')).toEqual({ x: 5, z: 1 });
    expect(handlePoint(r, 'e')).toEqual({ x: 8, z: 3 });
    expect(handlePoint(r, 'se')).toEqual({ x: 8, z: 5 });
    expect(handlePoint(r, 'sw')).toEqual({ x: 2, z: 5 });
  });

  test('resizeRect moves only the held edges, snapped, and never flips', () => {
    const r = { x: 2, z: 1, w: 6, d: 4 };
    expect(resizeRect(r, 'se', 1.2, -0.8)).toEqual({ x: 2, z: 1, w: 7, d: 3 });
    expect(resizeRect(r, 'w', -1.6, 3)).toEqual({ x: 0.5, z: 1, w: 7.5, d: 4 });
    expect(resizeRect(r, 'n', 0, 2)).toEqual({ x: 2, z: 3, w: 6, d: 2 });
    // Dragged past the opposite edge: stops one metre short.
    expect(resizeRect(r, 'e', -20, 0)).toEqual({ x: 2, z: 1, w: 1, d: 4 });
    expect(resizeRect(r, 'nw', 20, 20)).toEqual({ x: 7, z: 4, w: 1, d: 1 });
  });

  test('moveRect snaps and stops at the walls', () => {
    const r = { x: 2, z: 1, w: 6, d: 4 };
    expect(moveRect(r, 1.3, 0.2)).toEqual({ x: 3.5, z: 1, w: 6, d: 4 });
    expect(moveRect(r, 30, -5, { width: 20, depth: 10 })).toEqual({ x: 14, z: 0, w: 6, d: 4 });
  });

  test('insideRect and hitTarget', () => {
    const r = { x: 2, z: 1, w: 6, d: 4 };
    expect(insideRect(r, { x: 2, z: 5 })).toBe(true);
    expect(insideRect(r, { x: 1.9, z: 3 })).toBe(false);
    expect(insideRect(r, { x: 1.9, z: 3 }, 0.2)).toBe(true);
    const targets = [
      { id: 'a', x: 100, y: 100 },
      { id: 'b', x: 108, y: 100 },
    ];
    expect(hitTarget(targets, 105, 101, 10)).toBe('b');
    expect(hitTarget(targets, 99, 99, 10)).toBe('a');
    expect(hitTarget(targets, 150, 150, 10)).toBeNull();
  });

  test('walls: grab points, snapped resize within the floor limits', () => {
    expect(wallPoints(40, 24)).toEqual([
      { id: 'e', x: 40, z: 12 },
      { id: 's', x: 20, z: 24 },
      { id: 'se', x: 40, z: 24 },
    ]);
    expect(wallResize('e', 40, 24, 3.3, 9)).toEqual({ w: 43.5, d: 24 });
    expect(wallResize('s', 40, 24, 9, -2.2)).toEqual({ w: 40, d: 22 });
    expect(wallResize('se', 40, 24, 1, 1)).toEqual({ w: 41, d: 25 });
    expect(wallResize('se', 40, 24, -100, 500)).toEqual({ w: FLOOR_MIN, d: FLOOR_MAX });
  });

  test('dockAt finds the apron outside the front wall', () => {
    const l = layout();
    expect(dockAt(l, { x: 4.9, z: 11 })?.id).toBe('d1');
    expect(dockAt(l, { x: 10, z: 12.2 })?.id).toBe('d2');
    expect(dockAt(l, { x: 7, z: 11 })).toBeUndefined();
    expect(dockAt(l, { x: 4, z: 5 })).toBeUndefined();
  });

  test('measure: nearest neighbour on each side, through the middle of the overlap', () => {
    // A box 2..4 × 2..4 on a 20 × 10 floor; a rack (2.7 × 1.1) to the east, overlapping z 2.5..3.6.
    const l = layout([rack({ id: 'r1', x: 9.35, z: 3.05 })]);
    const box = { minX: 2, maxX: 4, minZ: 2, maxZ: 4 };
    const ms = measure(box, obstacles(l));
    const by = Object.fromEntries(ms.map((m) => [m.dir, m]));
    expect(by.w).toEqual({ dir: 'w', from: { x: 2, z: 3 }, to: { x: 0, z: 3 }, dist: 2 });
    expect(by.n!.dist).toBe(2);
    expect(by.s!.dist).toBe(6);
    expect(by.e!.dist).toBeCloseTo(4, 6);
    expect(by.e!.from.z).toBeCloseTo(3.05, 6);
    // Zones count only when asked for.
    const withZones = Object.fromEntries(measure({ minX: 9, maxX: 10, minZ: 6, maxZ: 7 }, obstacles(l, { zones: true })).map((m) => [m.dir, m.dist]));
    expect(withZones.w).toBe(1); // zone a ends at x = 8
    expect(withZones.e).toBe(10); // zone b (z 0..5) does not overlap z 6..7: the east wall
  });

  test('measure skips touching neighbours, moving racks and chosen directions', () => {
    const l = layout([rack({ id: 'r1', x: 5.35, z: 3 }), rack({ id: 'r2', x: 12, z: 3 })]);
    const box = { minX: 2, maxX: 4, minZ: 2, maxZ: 4 };
    // r1 starts exactly at x = 4: no gap, so no line.
    expect(measure(box, obstacles(l), ['e'])).toEqual([]);
    const skipping = measure(box, obstacles(l, { skipRacks: new Set(['r1']) }), ['e']);
    expect(skipping[0]!.dist).toBeCloseTo(12 - 1.35 - 4, 6);
    expect(measure(box, obstacles(l), ['n', 's']).map((m) => m.dir)).toEqual(['n', 's']);
  });

  test('labels: metres with one decimal at most', () => {
    expect(metres(2.94)).toBe('2.9 מ׳');
    expect(metres(6)).toBe('6 מ׳');
    expect(sizeText(6, 4.5)).toBe('6 × 4.5 מ׳');
  });

  test('addZoneRect adds the drawn rectangle with the next letter and colour', () => {
    const l = layout([rack({ id: 'r1', zoneId: 'a', x: 10, z: 8 })]);
    expect(draftZone(l, { x: 8.2, z: 6, w: 4, d: 4 })).toMatchObject({ id: 'c', name: 'אזור C', color: '#7A5BB5', x: 8, w: 4 });
    const r = addZoneRect(l, { x: 8, z: 6, w: 4, d: 4 });
    if (!r.ok) throw new Error(r.reason);
    expect(r.id).toBe('c');
    expect(r.layout.zones.at(-1)).toEqual({ id: 'c', name: 'אזור C', color: '#7A5BB5', x: 8, z: 6, w: 4, d: 4 });
    // A rack standing on the new zone joins it.
    expect(r.layout.racks[0]!.zoneId).toBe('c');
  });

  test('addZoneRect refuses overlaps, walls and slivers with the structure reason', () => {
    const l = layout();
    expect(addZoneRect(l, { x: 6, z: 6, w: 4, d: 2 })).toEqual({ ok: false, reason: 'האזור חופף ל"A"' });
    expect(addZoneRect(l, { x: 9, z: 8, w: 4, d: 4 })).toEqual({ ok: false, reason: 'האזור יוצא מקירות המחסן' });
    expect(addZoneRect(l, { x: 9, z: 6, w: 0.5, d: 3 })).toEqual({ ok: false, reason: 'אזור צריך להיות לפחות מטר על מטר' });
  });
});
