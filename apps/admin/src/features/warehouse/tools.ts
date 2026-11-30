/*
 * Warehouse map tools: group edits, placement aids, the plan diff, pick routes and the lenses fed
 * by movement history. Pure functions over the model (no three.js, no React), unit-tested in
 * e2e/unit/warehouse-tools.spec.ts.
 */
import {
  BAY_W,
  NO_RACK,
  RACK_D,
  SNAP,
  assignedBeyond,
  findRack,
  fixtureBox,
  footprint,
  solidFixtures,
  nextCode,
  parseSlotKey,
  placementProblem,
  rackSize,
  snap,
  zoneAt,
  type EditResult,
  type Layout,
  type Rack,
  type RackId,
  type Rot,
  type SlotRef,
  type StockMap,
  type ZoneId,
} from './model';

/* ── Group edits (several racks at once; refused as a whole) ───────────── */

/** A forklift needs this much clear floor in front of a rack face (counterbalance ≈ 3.5 m, reach truck ≈ 2.7 m). */
export const AISLE_MIN = 2.5;

export type IdResult = EditResult & { ids?: RackId[] };

function withZones(layout: Layout, ids: Set<RackId>): Layout {
  return {
    ...layout,
    racks: layout.racks.map((r) => {
      if (!ids.has(r.id)) return r;
      const zone = zoneAt(layout, r.x, r.z);
      return zone ? { ...r, zoneId: zone.id } : r;
    }),
  };
}

function checkAll(layout: Layout, ids: Set<RackId>): EditResult {
  for (const r of layout.racks) {
    if (!ids.has(r.id)) continue;
    const problem = placementProblem(layout, r);
    if (problem) return { ok: false, reason: `${r.code}: ${problem}` };
  }
  return { ok: true, layout: withZones(layout, ids) };
}

const round3 = (v: number) => Math.round(v * 1000) / 1000;

/**
 * Moves racks together by (dx, dz). The offset is snapped, the positions are not: racks lined up
 * by their edges (`alignRacks`) keep that alignment when nudged.
 */
export function moveRacks(layout: Layout, ids: RackId[], dx: number, dz: number): EditResult {
  const set = new Set(ids);
  if (!layout.racks.some((r) => set.has(r.id))) return NO_RACK;
  const sx = snap(dx);
  const sz = snap(dz);
  const racks = layout.racks.map((r) => (set.has(r.id) ? { ...r, x: round3(r.x + sx), z: round3(r.z + sz) } : r));
  return checkAll({ ...layout, racks }, set);
}

/** Moves racks so the first one lands exactly on (x, z) and the rest keep their offsets (a drag). */
export function dragRacks(layout: Layout, ids: RackId[], lead: RackId, x: number, z: number): EditResult {
  const l = findRack(layout, lead);
  if (!l) return NO_RACK;
  const dx = x - l.x;
  const dz = z - l.z;
  const set = new Set(ids);
  const racks = layout.racks.map((r) => (set.has(r.id) ? { ...r, x: round3(r.x + dx), z: round3(r.z + dz) } : r));
  return checkAll({ ...layout, racks }, set);
}

export function rotateRacks(layout: Layout, ids: RackId[]): EditResult {
  const set = new Set(ids);
  const racks = layout.racks.map((r) => (set.has(r.id) ? { ...r, rot: (r.rot === 0 ? 90 : 0) as Rot } : r));
  return checkAll({ ...layout, racks }, set);
}

export function removeRacks(layout: Layout, ids: RackId[]): EditResult {
  const set = new Set(ids);
  const blocked = layout.racks.find((r) => set.has(r.id) && assignedBeyond(layout, r, 0, 0));
  if (blocked) return { ok: false, reason: `יש מוצרים משובצים ב-${blocked.code}. פנו אותם קודם` };
  return { ok: true, layout: { ...layout, racks: layout.racks.filter((r) => !set.has(r.id)) } };
}

export type AlignEdge = 'minX' | 'maxX' | 'minZ' | 'maxZ' | 'cx' | 'cz';

/** Lines racks up on one edge (or centre line) of the group, like align in a drawing tool. */
export function alignRacks(layout: Layout, ids: RackId[], edge: AlignEdge): EditResult {
  const set = new Set(ids);
  const sel = layout.racks.filter((r) => set.has(r.id));
  if (sel.length < 2) return { ok: false, reason: 'בחרו לפחות שני מדפים' };
  const fps = sel.map(footprint);
  const avg = (k: 'x' | 'z') => sel.reduce((a, r) => a + r[k], 0) / sel.length;
  const target = {
    minX: () => Math.min(...fps.map((f) => f.minX)),
    maxX: () => Math.max(...fps.map((f) => f.maxX)),
    minZ: () => Math.min(...fps.map((f) => f.minZ)),
    maxZ: () => Math.max(...fps.map((f) => f.maxZ)),
    cx: () => snap(avg('x')),
    cz: () => snap(avg('z')),
  }[edge]();
  const racks = layout.racks.map((r): Rack => {
    if (!set.has(r.id)) return r;
    const { w, d } = rackSize(r);
    if (edge === 'minX') return { ...r, x: round3(target + w / 2) };
    if (edge === 'maxX') return { ...r, x: round3(target - w / 2) };
    if (edge === 'minZ') return { ...r, z: round3(target + d / 2) };
    if (edge === 'maxZ') return { ...r, z: round3(target - d / 2) };
    if (edge === 'cx') return { ...r, x: target };
    return { ...r, z: target };
  });
  return checkAll({ ...layout, racks }, set);
}

/** Spreads three or more racks so the gaps between them along one axis are equal. */
export function distributeRacks(layout: Layout, ids: RackId[], axis: 'x' | 'z'): EditResult {
  const set = new Set(ids);
  const sel = layout.racks.filter((r) => set.has(r.id)).sort((a, b) => a[axis] - b[axis]);
  if (sel.length < 3) return { ok: false, reason: 'בחרו לפחות שלושה מדפים' };
  const size = (r: Rack) => (axis === 'x' ? rackSize(r).w : rackSize(r).d);
  const first = sel[0]!;
  const last = sel[sel.length - 1]!;
  const start = first[axis] - size(first) / 2;
  const end = last[axis] + size(last) / 2;
  const gap = (end - start - sel.reduce((a, r) => a + size(r), 0)) / (sel.length - 1);
  const pos = new Map<string, number>();
  let cur = start;
  for (const r of sel) {
    pos.set(r.id, round3(cur + size(r) / 2));
    cur += size(r) + gap;
  }
  const racks = layout.racks.map((r) => (pos.has(r.id) ? { ...r, [axis]: pos.get(r.id)! } : r));
  return checkAll({ ...layout, racks }, set);
}

function codeFor(layout: Layout, zoneId: ZoneId) {
  const zone = layout.zones.find((z) => z.id === zoneId);
  return zone ? nextCode(layout, zone) : `R-${String(layout.racks.length + 1).padStart(2, '0')}`;
}

/** Adds copies (empty: assignments are not copied), each with the next free code of its zone. */
function addCopies(layout: Layout, copies: Rack[]): EditResult {
  let next = layout;
  for (const c of copies) {
    const zoneId = zoneAt(next, c.x, c.z)?.id ?? c.zoneId;
    next = { ...next, racks: [...next.racks, { ...c, zoneId, code: codeFor(next, zoneId) }] };
  }
  return checkAll(next, new Set(copies.map((c) => c.id)));
}

/**
 * Copies racks into the nearest free spot: tries offsets beside the group (one row and an aisle
 * along z first, then along x), growing until a copy fits or the floor runs out.
 */
export function copyRacks(layout: Layout, ids: RackId[], newId: () => RackId): IdResult {
  const set = new Set(ids);
  const sel = layout.racks.filter((r) => set.has(r.id));
  if (!sel.length) return NO_RACK;
  const fps = sel.map(footprint);
  const w = Math.max(...fps.map((f) => f.maxX)) - Math.min(...fps.map((f) => f.minX));
  const d = Math.max(...fps.map((f) => f.maxZ)) - Math.min(...fps.map((f) => f.minZ));
  const offsets: [number, number][] = [];
  for (let k = 1; k <= 6; k++) {
    const oz = Math.ceil((k * (d + AISLE_MIN)) / SNAP) * SNAP;
    const ox = Math.ceil((k * (w + 1)) / SNAP) * SNAP;
    offsets.push([0, oz], [0, -oz], [ox, 0], [-ox, 0]);
  }
  for (const [dx, dz] of offsets) {
    const copies = sel.map((r) => ({ ...r, id: newId(), x: round3(r.x + dx), z: round3(r.z + dz) }));
    const r = addCopies(layout, copies);
    if (r.ok) return { ...r, ids: copies.map((c) => c.id) };
  }
  return { ok: false, reason: 'אין מקום פנוי להעתק. פנו מקום או הקטינו את הבחירה' };
}

/** Repeats a rack `count` more times, `spacing` metres apart (centre to centre) along an axis. */
export function arrayRack(layout: Layout, id: RackId, count: number, spacing: number, axis: 'x' | 'z', newId: () => RackId): IdResult {
  const r = findRack(layout, id);
  if (!r) return NO_RACK;
  if (!Number.isInteger(count) || count < 1 || count > 20) return { ok: false, reason: 'אפשר בין 1 ל-20 העתקים' };
  if (!(Math.abs(spacing) >= SNAP)) return { ok: false, reason: 'המרווח קטן מדי' };
  const step = snap(spacing);
  const copies = Array.from({ length: count }, (_, i) => ({ ...r, id: newId(), [axis]: round3(r[axis] + step * (i + 1)) }));
  const res = addCopies(layout, copies);
  return res.ok ? { ...res, ids: copies.map((c) => c.id) } : res;
}

/* ── Placement aids: aisle check and alignment magnet ──────────────────── */

/**
 * Clear floor in front of each long face of a rack, up to the next rack or wall. `front` is +z
 * for an unrotated rack (+x when rotated). Only racks that overlap the face's span count.
 */
export function aisleGaps(layout: Layout, rack: Rack): { front: number; back: number } {
  const fp = footprint(rack);
  const alongZ = rack.rot === 0;
  let front = alongZ ? layout.depth - fp.maxZ : layout.width - fp.maxX;
  let back = alongZ ? fp.minZ : fp.minX;
  for (const o of layout.racks) {
    if (o.id === rack.id) continue;
    const of = footprint(o);
    const overlaps = alongZ ? of.minX < fp.maxX && of.maxX > fp.minX : of.minZ < fp.maxZ && of.maxZ > fp.minZ;
    if (!overlaps) continue;
    if (alongZ) {
      if (of.minZ >= fp.maxZ) front = Math.min(front, of.minZ - fp.maxZ);
      if (of.maxZ <= fp.minZ) back = Math.min(back, fp.minZ - of.maxZ);
    } else {
      if (of.minX >= fp.maxX) front = Math.min(front, of.minX - fp.maxX);
      if (of.maxX <= fp.minX) back = Math.min(back, fp.minX - of.maxX);
    }
  }
  return { front: Math.max(0, front), back: Math.max(0, back) };
}

/**
 * A warning (not a refusal) when neither face of the rack leaves room for a forklift. One tight
 * face is normal: racks stand back to back or against a wall.
 */
export function aisleWarning(layout: Layout, rack: Rack): string | null {
  const { front, back } = aisleGaps(layout, rack);
  const best = Math.max(front, back);
  if (best >= AISLE_MIN) return null;
  return `מעבר של ${best.toFixed(1)} מ׳ בלבד — צר למלגזה (מומלץ ${AISLE_MIN} מ׳)`;
}

export interface Guide {
  /** 'x': a line of constant x (runs along z); 'z': a line of constant z. */
  axis: 'x' | 'z';
  at: number;
  from: number;
  to: number;
}

/**
 * Alignment magnet: when an edge or centre line of the dragged rack comes within `tol` of another
 * rack's, pull it onto that line. Returns the adjusted centre and the guide lines to draw.
 */
export function magnet(layout: Layout, rack: Rack, x: number, z: number, ignore: Set<RackId> = new Set(), tol = 0.3) {
  const me = footprint({ ...rack, x, z });
  const mine = { x: [me.minX, x, me.maxX], z: [me.minZ, z, me.maxZ] };
  const best: Record<'x' | 'z', { d: number; shift: number; at: number } | null> = { x: null, z: null };
  const others = layout.racks.filter((o) => o.id !== rack.id && !ignore.has(o.id)).map((o) => ({ o, f: footprint(o) }));
  const lines = (o: Rack, f: ReturnType<typeof footprint>) => ({ x: [f.minX, o.x, f.maxX], z: [f.minZ, o.z, f.maxZ] });
  for (const { o, f } of others) {
    const theirs = lines(o, f);
    for (const axis of ['x', 'z'] as const)
      for (const a of mine[axis])
        for (const b of theirs[axis]) {
          const d = Math.abs(b - a);
          if (d <= tol && (!best[axis] || d < best[axis].d)) best[axis] = { d, shift: b - a, at: b };
        }
  }
  const nx = round3(x + (best.x?.shift ?? 0));
  const nz = round3(z + (best.z?.shift ?? 0));
  const fp = footprint({ ...rack, x: nx, z: nz });
  const guides: Guide[] = [];
  for (const axis of ['x', 'z'] as const) {
    const hit = best[axis];
    if (!hit) continue;
    const span = others.filter(({ o, f }) => lines(o, f)[axis].some((v) => Math.abs(v - hit.at) < 0.001)).map(({ f }) => f);
    const lo = Math.min(axis === 'x' ? fp.minZ : fp.minX, ...span.map((f) => (axis === 'x' ? f.minZ : f.minX)));
    const hi = Math.max(axis === 'x' ? fp.maxZ : fp.maxX, ...span.map((f) => (axis === 'x' ? f.maxZ : f.maxX)));
    guides.push({ axis, at: hit.at, from: lo - 0.6, to: hi + 0.6 });
  }
  return { x: nx, z: nz, guides };
}

/* ── Plan diff: what an edit session changes, before it is saved ───────── */

export interface PlanDiff {
  added: Rack[];
  removed: Rack[];
  moved: { from: Rack; to: Rack }[];
  resized: { from: Rack; to: Rack }[];
  /** Slots whose item changed (assigned, cleared or swapped). */
  reassigned: string[];
  /** Slots holding stock today whose rack moves, rotates, shrinks past them or goes, or whose item changes. */
  stockSlots: string[];
  count: number;
}

export function planDiff(before: Layout, after: Layout, stock: StockMap): PlanDiff {
  const old = new Map(before.racks.map((r) => [r.id, r]));
  const now = new Map(after.racks.map((r) => [r.id, r]));
  const added = after.racks.filter((r) => !old.has(r.id));
  const removed = before.racks.filter((r) => !now.has(r.id));
  const moved: PlanDiff['moved'] = [];
  const resized: PlanDiff['resized'] = [];
  for (const r of after.racks) {
    const o = old.get(r.id);
    if (!o) continue;
    if (o.x !== r.x || o.z !== r.z || o.rot !== r.rot) moved.push({ from: o, to: r });
    if (o.bays !== r.bays || o.levels !== r.levels) resized.push({ from: o, to: r });
  }
  const keys = new Set([...Object.keys(before.assign), ...Object.keys(after.assign)]);
  const reassigned = [...keys].filter((k) => before.assign[k] !== after.assign[k]);
  const changed = new Set(reassigned);
  const shifted = new Set([...moved.map((m) => m.to.id), ...removed.map((r) => r.id)]);
  const stockSlots = Object.keys(stock).filter((k) => {
    const ref = parseSlotKey(k);
    if (!ref) return false;
    if (shifted.has(ref.rackId) || changed.has(k)) return true;
    const n = now.get(ref.rackId);
    return Boolean(n && (ref.bay > n.bays || ref.level > n.levels));
  });
  return {
    added,
    removed,
    moved,
    resized,
    reassigned,
    stockSlots,
    count: added.length + removed.length + moved.length + resized.length + reassigned.length,
  };
}

/* ── Pick route: walk the aisles from a dock through every stop and back ─ */

export interface RouteStop {
  itemId: string;
  ref: SlotRef;
  /** Where the picker stands: in the aisle, facing the bay. */
  x: number;
  z: number;
}
export interface Route {
  start: { x: number; z: number };
  stops: RouteStop[];
  /** Polyline on the floor, corners only. */
  path: [number, number][];
  metres: number;
}

const STEP = 0.5;

/** The aisle point in front of a bay, on the face nearer to (nx, nz). */
export function accessPoint(rack: Rack, bay: number, nx: number, nz: number) {
  const along = -(rack.bays * BAY_W) / 2 + (bay - 0.5) * BAY_W;
  const off = RACK_D / 2 + 0.6;
  if (rack.rot === 0) return { x: rack.x + along, z: rack.z + (nz >= rack.z ? off : -off) };
  return { x: rack.x + (nx >= rack.x ? off : -off), z: rack.z + along };
}

interface Grid {
  cols: number;
  rows: number;
  blocked: Uint8Array;
}

function floorGrid(layout: Layout): Grid {
  const cols = Math.ceil(layout.width / STEP);
  const rows = Math.ceil(layout.depth / STEP);
  const blocked = new Uint8Array(cols * rows);
  // Racks and floor-standing furniture are walls to the picker; signs and doors are not.
  for (const f of [...layout.racks.map(footprint), ...solidFixtures(layout).map(fixtureBox)]) {
    const c0 = Math.max(0, Math.floor((f.minX - 0.1) / STEP));
    const c1 = Math.min(cols, Math.ceil((f.maxX + 0.1) / STEP));
    const r0 = Math.max(0, Math.floor((f.minZ - 0.1) / STEP));
    const r1 = Math.min(rows, Math.ceil((f.maxZ + 0.1) / STEP));
    for (let w = r0; w < r1; w++) for (let c = c0; c < c1; c++) blocked[w * cols + c] = 1;
  }
  return { cols, rows, blocked };
}

function cellOf(g: Grid, x: number, z: number): number {
  const c = Math.min(g.cols - 1, Math.max(0, Math.floor(x / STEP)));
  const r = Math.min(g.rows - 1, Math.max(0, Math.floor(z / STEP)));
  if (!g.blocked[r * g.cols + c]) return r * g.cols + c;
  for (let k = 1; k < 16; k++)
    for (let dr = -k; dr <= k; dr++)
      for (let dc = -k; dc <= k; dc++) {
        if (Math.max(Math.abs(dr), Math.abs(dc)) !== k) continue;
        const cc = c + dc;
        const rr = r + dr;
        if (cc >= 0 && rr >= 0 && cc < g.cols && rr < g.rows && !g.blocked[rr * g.cols + cc]) return rr * g.cols + cc;
      }
  return r * g.cols + c;
}

/** A* on the floor grid, 4-connected, Manhattan heuristic, with a small turn penalty. */
function astar(g: Grid, a: number, b: number): number[] | null {
  const n = g.cols * g.rows;
  const cost = new Float64Array(n).fill(Infinity);
  const from = new Int32Array(n).fill(-1);
  const heap: [number, number][] = [];
  const push = (f: number, i: number) => {
    heap.push([f, i]);
    for (let k = heap.length - 1; k > 0; ) {
      const p = (k - 1) >> 1;
      if (heap[p]![0] <= heap[k]![0]) break;
      [heap[p], heap[k]] = [heap[k]!, heap[p]!];
      k = p;
    }
  };
  const pop = () => {
    const top = heap[0]!;
    const last = heap.pop()!;
    if (heap.length) {
      heap[0] = last;
      for (let k = 0; ; ) {
        const l = 2 * k + 1;
        let m = k;
        if (l < heap.length && heap[l]![0] < heap[m]![0]) m = l;
        if (l + 1 < heap.length && heap[l + 1]![0] < heap[m]![0]) m = l + 1;
        if (m === k) break;
        [heap[m], heap[k]] = [heap[k]!, heap[m]!];
        k = m;
      }
    }
    return top;
  };
  const bc = b % g.cols;
  const br = Math.floor(b / g.cols);
  const h = (i: number) => Math.abs((i % g.cols) - bc) + Math.abs(Math.floor(i / g.cols) - br);
  cost[a] = 0;
  push(h(a), a);
  const dirs = [1, -1, g.cols, -g.cols];
  while (heap.length) {
    const [f, i] = pop();
    if (f - h(i) > cost[i]! + 1e-9) continue; // stale entry
    if (i === b) {
      const out = [i];
      for (let k = i; from[k]! >= 0; ) out.push((k = from[k]!));
      return out.reverse();
    }
    const c = i % g.cols;
    for (const d of dirs) {
      const j = i + d;
      if (j < 0 || j >= n || g.blocked[j]) continue;
      if ((d === 1 && c === g.cols - 1) || (d === -1 && c === 0)) continue;
      const turn = from[i]! >= 0 && i - from[i]! !== d ? 0.3 : 0;
      const t = cost[i]! + 1 + turn;
      if (t < cost[j]!) {
        cost[j] = t;
        from[j] = i;
        push(t + h(j), j);
      }
    }
  }
  return null;
}

function cellsToPath(g: Grid, cells: number[]): [number, number][] {
  const pts = cells.map((i): [number, number] => [((i % g.cols) + 0.5) * STEP, (Math.floor(i / g.cols) + 0.5) * STEP]);
  return pts.filter((p, k) => {
    if (k === 0 || k === pts.length - 1) return true;
    const a = pts[k - 1]!;
    const b = pts[k + 1]!;
    return !((a[0] === p[0] && p[0] === b[0]) || (a[1] === p[1] && p[1] === b[1]));
  });
}

/**
 * Orders the stops nearest-first from the start (a dock), walking real aisles around the racks,
 * and includes the walk back. Good enough for a dozen lines; not a travelling-salesman solver.
 */
export function pickRoute(layout: Layout, picks: { itemId: string; ref: SlotRef }[], start: { x: number; z: number }): Route {
  const g = floorGrid(layout);
  const racks = new Map(layout.racks.map((r) => [r.id, r]));
  const left = picks.filter((p) => racks.has(p.ref.rackId));
  const stops: RouteStop[] = [];
  const path: [number, number][] = [];
  let metres = 0;
  let here = { x: start.x, z: start.z };
  const walk = (to: { x: number; z: number }) => {
    const cells = astar(g, cellOf(g, here.x, here.z), cellOf(g, to.x, to.z));
    const pts: [number, number][] = cells ? cellsToPath(g, cells) : [[here.x, here.z], [to.x, to.z]];
    metres += cells ? (cells.length - 1) * STEP : Math.abs(to.x - here.x) + Math.abs(to.z - here.z);
    path.push(...(path.length ? pts.slice(1) : pts));
  };
  while (left.length) {
    let bi = 0;
    let bd = Infinity;
    left.forEach((p, i) => {
      const a = accessPoint(racks.get(p.ref.rackId)!, p.ref.bay, here.x, here.z);
      const d = Math.abs(a.x - here.x) + Math.abs(a.z - here.z);
      if (d < bd) {
        bd = d;
        bi = i;
      }
    });
    const p = left.splice(bi, 1)[0]!;
    const a = accessPoint(racks.get(p.ref.rackId)!, p.ref.bay, here.x, here.z);
    walk(a);
    stops.push({ ...p, ...a });
    here = a;
  }
  if (stops.length) walk(start);
  return { start, stops, path, metres: Math.round(metres) };
}

/** The floor point just inside a dock door, where a route starts and ends. */
export function dockPoint(layout: Layout, dockId?: string) {
  const d = layout.docks.find((k) => k.id === dockId) ?? layout.docks[0];
  return { x: d?.x ?? layout.width / 2, z: layout.depth - 0.75 };
}

/** A walker over the aisles: the corner points from a to b (both exact) and their length in metres, never through racks. */
export function aisleWalker(layout: Layout) {
  const g = floorGrid(layout);
  return (a: { x: number; z: number }, b: { x: number; z: number }): { path: [number, number][]; metres: number } => {
    const cells = astar(g, cellOf(g, a.x, a.z), cellOf(g, b.x, b.z));
    const mid = cells ? cellsToPath(g, cells).slice(1, -1) : [];
    const raw: [number, number][] = [[a.x, a.z], ...mid, [b.x, b.z]];
    const path = raw.filter((p, i) => i === 0 || p[0] !== raw[i - 1]![0] || p[1] !== raw[i - 1]![1]);
    let metres = 0;
    for (let i = 1; i < path.length; i++) metres += Math.hypot(path[i]![0] - path[i - 1]![0], path[i]![1] - path[i - 1]![1]);
    return { path, metres };
  };
}

/* ── Lenses fed by movement history ────────────────────────────────────── */

export interface MoveLite {
  item_id: string;
  line_id: string;
  document_kind: string;
}

/**
 * Pick frequency per item, 0..1 against the busiest item: how many shipment lines took it.
 * Every item that moved at all is in `moved`, so "idle" means stocked and not in that set.
 */
export function pickHeat(moves: MoveLite[]): { heat: Map<string, number>; moved: Set<string> } {
  const lines = new Map<string, Set<string>>();
  const moved = new Set<string>();
  for (const m of moves) {
    moved.add(m.item_id);
    if (m.document_kind !== 'shipment') continue;
    let s = lines.get(m.item_id);
    if (!s) lines.set(m.item_id, (s = new Set()));
    s.add(m.line_id);
  }
  const max = Math.max(1, ...[...lines.values()].map((s) => s.size));
  return { heat: new Map([...lines].map(([id, s]) => [id, s.size / max])), moved };
}

/* ── Reservations: a shelf kept for a product, stocked or not ──────────── */

export interface ReserveScope {
  /** One level of the rack, or the whole rack when omitted. */
  level?: number;
  /** Also take slots already kept for another product (otherwise only free slots). */
  overwrite?: boolean;
}

/**
 * Keeps the slots of a rack (or one level of it) for a product. The product does not need stock:
 * the slot shows as reserved until stock arrives. `itemId = null` clears the scope instead (only
 * slots of that scope; with `onlyItem`, only that product's slots).
 */
export function reserveSlots(
  layout: Layout,
  rackId: RackId,
  itemId: string | null,
  scope: ReserveScope = {},
  onlyItem?: string,
): EditResult & { changed?: number } {
  const r = findRack(layout, rackId);
  if (!r) return NO_RACK;
  if (scope.level !== undefined && (scope.level < 1 || scope.level > r.levels)) return { ok: false, reason: 'אין קומה כזו במדף' };
  const assign = { ...layout.assign };
  let changed = 0;
  for (let level = 1; level <= r.levels; level++) {
    if (scope.level !== undefined && level !== scope.level) continue;
    for (let bay = 1; bay <= r.bays; bay++) {
      const key = `${r.id}/${level}/${bay}`;
      const cur = assign[key];
      if (itemId === null) {
        if (cur && (!onlyItem || cur === onlyItem)) {
          delete assign[key];
          changed += 1;
        }
      } else if (cur !== itemId && (!cur || scope.overwrite)) {
        assign[key] = itemId;
        changed += 1;
      }
    }
  }
  if (!changed)
    return {
      ok: false,
      reason: itemId === null ? 'אין שיבוצים לנקות כאן' : 'אין תאים פנויים כאן. סמנו "גם תאים תפוסים" כדי להחליף',
    };
  return { ok: true, layout: { ...layout, assign }, changed };
}
