import { describe, expect, it } from 'vitest';
import type { Layout, Rack, Zone } from '../model';
import {
  addZoneRect,
  APRON_D,
  dockAt,
  DOCK_W,
  draftZone,
  fmtM,
  handleCursor,
  handlePoint,
  HANDLES,
  hitTarget,
  insideRect,
  measure,
  metres,
  moveRect,
  nextZoneColor,
  nextZoneId,
  obstacles,
  rectBox,
  rectFrom,
  resizeRect,
  sameRect,
  sizeText,
  wallCursor,
  wallPoints,
  wallResize,
  ZONE_COLORS,
  ZONE_MIN,
} from './blueprint-geo';

const layout = (over: Partial<Layout> = {}): Layout => ({
  width: 20,
  depth: 10,
  slotCapacity: 10,
  assign: {},
  zones: [{ id: 'a', name: 'א', color: '#0F6E56', x: 0, z: 0, w: 20, d: 10 }],
  racks: [],
  docks: [{ id: 'd1', label: 'רמפה', x: 5 }],
  ...over,
});
const rack = (over: Partial<Rack> = {}): Rack => ({ id: 'r1', code: 'A-01', zoneId: 'a', kind: 'rack', x: 10, z: 5, rot: 0, bays: 2, levels: 1, ...over });

describe('rectangles from two points', () => {
  it('spans the snapped corners, in either drag direction', () => {
    expect(rectFrom({ x: 4.2, z: 1.1 }, { x: 1.4, z: 6.3 })).toEqual({ x: 1.5, z: 1, w: 2.5, d: 5.5 });
    expect(rectFrom({ x: 1.4, z: 6.3 }, { x: 4.2, z: 1.1 })).toEqual({ x: 1.5, z: 1, w: 2.5, d: 5.5 });
  });

  it('clamps to the floor when bounds are given', () => {
    const r = rectFrom({ x: -3, z: -2 }, { x: 30, z: 4 }, { width: 20, depth: 10 });
    expect(r.x).toBe(0);
    expect(r.z).toBe(0);
    expect(r.w).toBe(20);
  });

  it('handles sit on the corners, edges and centre of the rectangle, and have cursors', () => {
    const r = { x: 0, z: 0, w: 4, d: 2 };
    expect(handlePoint(r, 'nw')).toEqual({ x: 0, z: 0 });
    expect(handlePoint(r, 'se')).toEqual({ x: 4, z: 2 });
    expect(handlePoint(r, 'n')).toEqual({ x: 2, z: 0 });
    expect(handlePoint(r, 'w')).toEqual({ x: 0, z: 1 });
    expect(HANDLES).toHaveLength(8);
    expect(handleCursor('n')).toBe('ns-resize');
    expect(handleCursor('e')).toBe('ew-resize');
    expect(handleCursor('ne')).toBe('nesw-resize');
    expect(handleCursor('nw')).toBe('nwse-resize');
  });
});

describe('resize and move', () => {
  it('dragging an edge moves only that edge, snapped', () => {
    const r = resizeRect({ x: 0, z: 0, w: 4, d: 2 }, 'e', 1.2, 0);
    expect(r).toEqual({ x: 0, z: 0, w: 5, d: 2 });
  });

  it('an edge never crosses the opposite edge: it stops at the minimum size', () => {
    // Pulling the west edge 10 m east stops it ZONE_MIN short of the east edge (x = 4).
    const r = resizeRect({ x: 0, z: 0, w: 4, d: 2 }, 'w', 10, 0);
    expect(r).toEqual({ x: 3, z: 0, w: 1, d: 2 });
    expect(r.w).toBe(ZONE_MIN);
  });

  it('a corner handle moves two edges at once', () => {
    const r = resizeRect({ x: 0, z: 0, w: 4, d: 2 }, 'se', 2, 1);
    expect(r).toEqual({ x: 0, z: 0, w: 6, d: 3 });
  });

  it('moving a rectangle snaps it and stops it at the walls when bounds are given', () => {
    expect(moveRect({ x: 1, z: 1, w: 2, d: 2 }, 1.2, 0.2)).toEqual({ x: 2, z: 1, w: 2, d: 2 });
    const stuck = moveRect({ x: 1, z: 1, w: 2, d: 2 }, 50, 50, { width: 10, depth: 10 });
    expect(stuck.x).toBe(8);
    expect(stuck.z).toBe(8);
  });

  it('rectangles compare by value and detect containment', () => {
    expect(sameRect({ x: 1, z: 1, w: 1, d: 1 }, { x: 1, z: 1, w: 1, d: 1 })).toBe(true);
    expect(insideRect({ x: 0, z: 0, w: 2, d: 2 }, { x: 2.1, z: 1 })).toBe(false);
    expect(insideRect({ x: 0, z: 0, w: 2, d: 2 }, { x: 2.1, z: 1 }, 0.2)).toBe(true);
    expect(rectBox({ x: 1, z: 2, w: 3, d: 4 })).toEqual({ minX: 1, maxX: 4, minZ: 2, maxZ: 6 });
  });
});

describe('hit testing', () => {
  it('the nearest target within tolerance wins, else nothing', () => {
    const targets = [
      { id: 'a', x: 0, y: 0 },
      { id: 'b', x: 10, y: 0 },
    ];
    expect(hitTarget(targets, 1, 1, 5)).toBe('a');
    expect(hitTarget(targets, 8, 0, 5)).toBe('b');
    expect(hitTarget(targets, 50, 50, 5)).toBeNull();
  });
});

describe('walls and docks', () => {
  it('the three grab points are the east wall, the front wall and their corner', () => {
    const pts = wallPoints(20, 10);
    expect(pts.map((p) => p.id)).toEqual(['e', 's', 'se']);
    expect(pts[2]).toMatchObject({ x: 20, z: 10 });
  });

  it('dragging the east wall changes only the width; the front wall only the depth', () => {
    expect(wallResize('e', 20, 10, 3, 9)).toEqual({ w: 23, d: 10 });
    expect(wallResize('s', 20, 10, 9, 3)).toEqual({ w: 20, d: 13 });
    expect(wallResize('se', 20, 10, 3, 3)).toEqual({ w: 23, d: 13 });
  });

  it('a wall never goes below the minimum floor or above the maximum', () => {
    expect(wallResize('e', 20, 10, -100, 0).w).toBe(8);
    expect(wallResize('e', 20, 10, 9999, 0).w).toBe(200);
  });

  it('wall cursors follow the wall', () => {
    expect(wallCursor('e')).toBe('ew-resize');
    expect(wallCursor('s')).toBe('ns-resize');
    expect(wallCursor('se')).toBe('nwse-resize');
  });

  it('a dock is found on its apron in front of the wall, else nothing', () => {
    const l = layout();
    expect(dockAt(l, { x: 5 + DOCK_W / 2 - 0.1, z: 10.5 })?.id).toBe('d1');
    expect(dockAt(l, { x: 5, z: 10 + APRON_D + 1 })).toBeUndefined();
    expect(dockAt(l, { x: 15, z: 10.5 })).toBeUndefined();
  });
});

describe('measurements (the red lines)', () => {
  it('measures the gap to the nearest neighbour on each side', () => {
    const box = { minX: 5, maxX: 8, minZ: 4, maxZ: 6 };
    const left = { minX: 0, maxX: 2, minZ: 3, maxZ: 7 };
    const right = { minX: 11, maxX: 13, minZ: 4, maxZ: 6 };
    const lines = measure(box, [left, right], ['w', 'e']);
    expect(lines.find((l) => l.dir === 'w')!.dist).toBe(3);
    expect(lines.find((l) => l.dir === 'e')!.dist).toBe(3);
  });

  it('an obstacle that does not overlap across the edge is not a neighbour', () => {
    const box = { minX: 5, maxX: 8, minZ: 4, maxZ: 6 };
    const far = { minX: 11, maxX: 13, minZ: 20, maxZ: 22 };
    expect(measure(box, [far], ['e'])).toEqual([]);
  });

  it('a touching neighbour gives no line', () => {
    const box = { minX: 5, maxX: 8, minZ: 4, maxZ: 6 };
    const touching = { minX: 8, maxX: 9, minZ: 4, maxZ: 6 };
    expect(measure(box, [touching], ['e'])).toEqual([]);
  });

  it('the obstacles include racks, furniture and the four walls, and can skip some', () => {
    const l = layout({ racks: [rack()] });
    const all = obstacles(l);
    expect(all.length).toBe(1 + 4);
    expect(obstacles(l, { skipRacks: new Set(['r1']) }).length).toBe(4);
    expect(obstacles(l, { walls: false })).toHaveLength(1);
    expect(obstacles(l, { zones: true, skipZone: 'a' }).length).toBe(1 + 4);
  });

  it('formats metres with at most one decimal', () => {
    expect(fmtM(2.94)).toBe('2.9');
    expect(fmtM(6)).toBe('6');
    expect(metres(0.5)).toBe('0.5 מ׳');
    expect(sizeText(2.9, 6)).toBe('2.9 × 6 מ׳');
  });
});

describe('zones drawn on the map', () => {
  it('a drawn zone gets the next letter, a free colour and snapped geometry', () => {
    const d = draftZone(layout(), { x: 1.2, z: 1.1, w: 3, d: 2 });
    expect(d).toMatchObject({ id: 'b', name: 'אזור B', x: 1, z: 1, w: 3, d: 2 });
    expect(ZONE_COLORS).toContain(d.color);
  });

  it('next zone id and colour skip what is in use', () => {
    const l = layout({ zones: [{ id: 'a', name: 'x', color: ZONE_COLORS[0]!, x: 0, z: 0, w: 1, d: 1 } as Zone] });
    expect(nextZoneId(l)).toBe('b');
    expect(nextZoneColor(l)).toBe(ZONE_COLORS[1]);
  });

  it('adds a drawn zone when it is valid and refuses an overlap with its reason', () => {
    const ok = addZoneRect(layout({ zones: [] }), { x: 1, z: 1, w: 4, d: 3 });
    expect(ok.ok).toBe(true);
    expect(ok.ok && ok.id).toBe('a');
    const clash = addZoneRect(layout(), { x: 1, z: 1, w: 4, d: 3 });
    expect(clash.ok).toBe(false);
    if (!clash.ok) expect(clash.reason).toMatch(/חופף/);
  });
});
