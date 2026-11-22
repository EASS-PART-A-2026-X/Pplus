/*
 * Blueprint geometry: the pure part of editing the building directly on the map (build/blueprint.tsx).
 * Rectangles from two floor points, the eight resize handles, wall and dock drags, and the
 * Figma-style "red line" distances to the nearest neighbour on each side. No three.js, no React;
 * unit-tested in e2e/unit/warehouse-blueprint.spec.ts.
 *
 * Directions follow the floor: x left → right (west → east), z from the back wall (north, z = 0)
 * to the front wall with the docks (south, z = depth). From above, north is the top of the screen.
 */
import { fixtureBox, footprint, snap, solidFixtures, SNAP, type Box, type Dock, type EditResult, type Layout, type Zone } from '../model';
import { FLOOR_MAX, FLOOR_MIN, updateZone, zoneProblem } from '../structure';

export interface Pt {
  x: number;
  z: number;
}

export interface Rect {
  x: number;
  z: number;
  w: number;
  d: number;
}

export type HandleId = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w';
export const HANDLES: readonly HandleId[] = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];

/** The smallest zone side (structure.zoneProblem refuses less). */
export const ZONE_MIN = 1;
/** Dock door width and apron depth, as drawn by the scene (outside the front wall). */
export const DOCK_W = 3;
export const APRON_D = 2.2;

export const rectBox = (r: Rect): Box => ({ minX: r.x, maxX: r.x + r.w, minZ: r.z, maxZ: r.z + r.d });
export const zoneRect = (z: Pick<Zone, 'x' | 'z' | 'w' | 'd'>): Rect => ({ x: z.x, z: z.z, w: z.w, d: z.d });
export const sameRect = (a: Rect, b: Rect) => a.x === b.x && a.z === b.z && a.w === b.w && a.d === b.d;

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** The snapped rectangle spanned by two floor points, kept inside the floor when bounds are given. */
export function rectFrom(a: Pt, b: Pt, bounds?: { width: number; depth: number }, step = SNAP): Rect {
  const cx = (v: number) => (bounds ? clamp(v, 0, bounds.width) : v);
  const cz = (v: number) => (bounds ? clamp(v, 0, bounds.depth) : v);
  const x0 = snap(cx(Math.min(a.x, b.x)), step);
  const x1 = snap(cx(Math.max(a.x, b.x)), step);
  const z0 = snap(cz(Math.min(a.z, b.z)), step);
  const z1 = snap(cz(Math.max(a.z, b.z)), step);
  return { x: x0, z: z0, w: x1 - x0, d: z1 - z0 };
}

/** Where a handle sits on the floor. */
export function handlePoint(r: Rect, h: HandleId): Pt {
  const x = h.includes('w') ? r.x : h.includes('e') ? r.x + r.w : r.x + r.w / 2;
  const z = h.includes('n') ? r.z : h.includes('s') ? r.z + r.d : r.z + r.d / 2;
  return { x, z };
}

/** CSS cursor for a handle. */
export function handleCursor(h: HandleId) {
  if (h === 'n' || h === 's') return 'ns-resize';
  if (h === 'e' || h === 'w') return 'ew-resize';
  return h === 'nw' || h === 'se' ? 'nwse-resize' : 'nesw-resize';
}

/**
 * Drags a handle by (dx, dz) metres: the edges it holds follow, snapped, and never come closer
 * than `min` to the opposite edge (the rectangle does not flip).
 */
export function resizeRect(r: Rect, h: HandleId, dx: number, dz: number, min = ZONE_MIN, step = SNAP): Rect {
  let x0 = r.x;
  let x1 = r.x + r.w;
  let z0 = r.z;
  let z1 = r.z + r.d;
  if (h.includes('w')) x0 = Math.min(snap(x0 + dx, step), x1 - min);
  if (h.includes('e')) x1 = Math.max(snap(x1 + dx, step), x0 + min);
  if (h.includes('n')) z0 = Math.min(snap(z0 + dz, step), z1 - min);
  if (h.includes('s')) z1 = Math.max(snap(z1 + dz, step), z0 + min);
  return { x: x0, z: z0, w: x1 - x0, d: z1 - z0 };
}

/** Moves a rectangle by (dx, dz), snapped; with bounds it stops at the walls instead of crossing them. */
export function moveRect(r: Rect, dx: number, dz: number, bounds?: { width: number; depth: number }, step = SNAP): Rect {
  let x = snap(r.x + dx, step);
  let z = snap(r.z + dz, step);
  if (bounds) {
    x = clamp(x, 0, Math.max(0, bounds.width - r.w));
    z = clamp(z, 0, Math.max(0, bounds.depth - r.d));
  }
  return { ...r, x, z };
}

export const insideRect = (r: Rect, p: Pt, pad = 0) => p.x >= r.x - pad && p.x <= r.x + r.w + pad && p.z >= r.z - pad && p.z <= r.z + r.d + pad;

/** The nearest screen target within `tol` pixels of (px, py), or null. */
export function hitTarget<T>(targets: readonly { id: T; x: number; y: number }[], px: number, py: number, tol: number): T | null {
  let best: T | null = null;
  let bestD = tol;
  for (const t of targets) {
    const d = Math.hypot(t.x - px, t.y - py);
    if (d <= bestD) {
      bestD = d;
      best = t.id;
    }
  }
  return best;
}

/* ── Walls and docks ───────────────────────────────────────────────────── */

export type WallId = 'e' | 's' | 'se';

/** Grab points of the movable walls: the east wall (x = width), the front wall (z = depth), their corner. */
export function wallPoints(width: number, depth: number): { id: WallId; x: number; z: number }[] {
  return [
    { id: 'e', x: width, z: depth / 2 },
    { id: 's', x: width / 2, z: depth },
    { id: 'se', x: width, z: depth },
  ];
}

/** The floor size while a wall is dragged by (dx, dz): snapped and kept within FLOOR_MIN … FLOOR_MAX. */
export function wallResize(wall: WallId, width: number, depth: number, dx: number, dz: number) {
  const w = wall === 's' ? width : clamp(snap(width + dx), FLOOR_MIN, FLOOR_MAX);
  const d = wall === 'e' ? depth : clamp(snap(depth + dz), FLOOR_MIN, FLOOR_MAX);
  return { w, d };
}

export const wallCursor = (w: WallId) => (w === 'e' ? 'ew-resize' : w === 's' ? 'ns-resize' : 'nwse-resize');

/** The dock whose apron (outside the front wall) holds the point. */
export function dockAt(layout: Pick<Layout, 'docks' | 'depth'>, p: Pt): Dock | undefined {
  return layout.docks.find((k) => Math.abs(p.x - k.x) <= DOCK_W / 2 && p.z >= layout.depth - 0.3 && p.z <= layout.depth + APRON_D + 0.3);
}

/* ── Measurements ("red lines") ────────────────────────────────────────── */

export type Dir = 'w' | 'e' | 'n' | 's';
export const DIRS: readonly Dir[] = ['w', 'e', 'n', 's'];

export interface Measure {
  dir: Dir;
  /** On the measured object's edge. */
  from: Pt;
  /** On the neighbour's edge. */
  to: Pt;
  dist: number;
}

/**
 * What a dragged object is measured against: racks (minus the moving ones), solid furniture, the
 * four walls and, optionally, the other zones.
 */
export function obstacles(
  layout: Layout,
  opts: { skipRacks?: ReadonlySet<string>; zones?: boolean; skipZone?: string; walls?: boolean; width?: number; depth?: number } = {},
): Box[] {
  const W = opts.width ?? layout.width;
  const D = opts.depth ?? layout.depth;
  const out: Box[] = [];
  for (const r of layout.racks) if (!opts.skipRacks?.has(r.id)) out.push(footprint(r));
  for (const f of solidFixtures(layout)) out.push(fixtureBox(f));
  if (opts.zones) for (const z of layout.zones) if (z.id !== opts.skipZone) out.push(rectBox(z));
  if (opts.walls !== false)
    out.push(
      { minX: -1, maxX: 0, minZ: 0, maxZ: D },
      { minX: W, maxX: W + 1, minZ: 0, maxZ: D },
      { minX: 0, maxX: W, minZ: -1, maxZ: 0 },
      { minX: 0, maxX: W, minZ: D, maxZ: D + 1 },
    );
  return out;
}

const EPS = 1e-6;

/**
 * For each direction, the gap from the box's edge to the nearest obstacle that lies entirely
 * beyond that edge and overlaps the box across it. The line runs through the middle of the
 * overlap, as in Figma. Directions with no such neighbour (or no gap) are left out.
 */
export function measure(box: Box, obs: readonly Box[], dirs: readonly Dir[] = DIRS): Measure[] {
  const out: Measure[] = [];
  for (const dir of dirs) {
    const alongX = dir === 'w' || dir === 'e';
    let best: { dist: number; at: number; edge: number } | null = null;
    for (const o of obs) {
      const lo = alongX ? Math.max(box.minZ, o.minZ) : Math.max(box.minX, o.minX);
      const hi = alongX ? Math.min(box.maxZ, o.maxZ) : Math.min(box.maxX, o.maxX);
      if (hi - lo <= EPS) continue;
      let dist: number;
      let edge: number;
      if (dir === 'e') [dist, edge] = [o.minX - box.maxX, o.minX];
      else if (dir === 'w') [dist, edge] = [box.minX - o.maxX, o.maxX];
      else if (dir === 's') [dist, edge] = [o.minZ - box.maxZ, o.minZ];
      else [dist, edge] = [box.minZ - o.maxZ, o.maxZ];
      if (dist < -EPS) continue;
      if (!best || dist < best.dist) best = { dist, at: (lo + hi) / 2, edge };
    }
    if (!best || best.dist <= 0.01) continue;
    const start = dir === 'e' ? box.maxX : dir === 'w' ? box.minX : dir === 's' ? box.maxZ : box.minZ;
    out.push(
      alongX
        ? { dir, from: { x: start, z: best.at }, to: { x: best.edge, z: best.at }, dist: best.dist }
        : { dir, from: { x: best.at, z: start }, to: { x: best.at, z: best.edge }, dist: best.dist },
    );
  }
  return out;
}

/* ── Formatting ────────────────────────────────────────────────────────── */

/** Metres with at most one decimal: 2.9, 6, 0.5. */
export const fmtM = (n: number) => String(Math.round(n * 10) / 10);
export const metres = (n: number) => `${fmtM(n)} מ׳`;
export const sizeText = (w: number, d: number) => `${fmtM(w)} × ${fmtM(d)} מ׳`;

/* ── Creating a zone from a drawn rectangle ────────────────────────────── */

/** Same palette as structure.addZone, so drawn and added zones look alike. */
export const ZONE_COLORS = ['#0F6E56', '#3B6FB6', '#7A5BB5', '#B9770E', '#A23B5E', '#2F7F8F', '#6B7A3A', '#8A5A3C'];

export function nextZoneId(layout: Pick<Layout, 'zones'>) {
  const used = new Set(layout.zones.map((z) => z.id));
  return 'abcdefghijklmnopqrstuvwxyz'.split('').find((c) => !used.has(c)) ?? `z${layout.zones.length + 1}`;
}

export function nextZoneColor(layout: Pick<Layout, 'zones'>) {
  return ZONE_COLORS.find((c) => !layout.zones.some((z) => z.color.toLowerCase() === c.toLowerCase())) ?? ZONE_COLORS[0]!;
}

/** The zone a drawn rectangle would become (next free letter and colour), before validation. */
export function draftZone(layout: Pick<Layout, 'zones'>, r: Rect): Zone {
  const id = nextZoneId(layout);
  return { id, name: `אזור ${id.toUpperCase()}`, color: nextZoneColor(layout), x: snap(r.x), z: snap(r.z), w: snap(r.w), d: snap(r.d) };
}

/** Adds a zone exactly where it was drawn, or says why not (structure.zoneProblem). */
export function addZoneRect(layout: Layout, r: Rect): EditResult & { id?: string } {
  const zone = draftZone(layout, r);
  const problem = zoneProblem(layout, zone);
  if (problem) return { ok: false, reason: problem };
  // updateZone with no change re-validates and moves racks standing on the new zone into it.
  const res = updateZone({ ...layout, zones: [...layout.zones, zone] }, zone.id, {});
  return res.ok ? { ...res, id: zone.id } : res;
}
