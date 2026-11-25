import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Layout } from '../warehouse/model';
import { dockPoint } from '../warehouse/tools';
import type { SceneExt, WarehouseScene } from '../warehouse/scene';
import { ForkliftDispatcher, planTrip, type Leg, type SideApproach, type Trip } from './forklift-plan';
import type { LoadingExt } from './loading-ext';

/*
 * The forklifts of the warehouse map: low-poly trucks that act out the trips planned by
 * `forklift-plan.ts`. Decoration only: the line, the meters and saving never wait for them.
 * `onLanded(trip)` fires the moment a pallet is set down in a truck (or at once when the
 * animation is off or finished early), and is the caller's cue to put it into the truck model.
 * It does not fire for return trips (truck → shelf): there is nothing left to land.
 *
 * Timing is read from the planner's legs against the clock handed to `frame`; the extension owns
 * no timers, and an idle yard costs nothing (`frame` returns at once).
 */

export interface ForkliftExt extends SceneExt {
  /** Fetches the trip's pallet. With the animation off the pallet lands at once. */
  load(trip: Trip): void;
  /**
   * The line was removed. Before pick-up the forklift gives up; after it, it carries the pallet
   * back to its shelf; once the pallet sits in the truck, a forklift fetches it out again.
   */
  cancel(lineKey: string, spot: number | null): void;
  /** Everything still on the way lands now; the forklifts vanish. */
  finishAll(): void;
  /** True while any trip is queued or a forklift is on the floor. */
  readonly busy: boolean;
  dispose(): void;
}

export interface ForkliftOptions {
  enabled: () => boolean;
  onLanded(trip: Trip): void;
  /** Trips on the way (queued and moving), whenever that number changes. */
  onQueue(n: number): void;
  /** The clock `frame` timestamps come from; defaults to `performance.now`. */
  now?: () => number;
}

const MAX = 3;
/** Metres a forklift keeps to the right of the route, so two passing do not overlap. */
const LANE = 0.35;
/** The truck bed is this high above the aisle floor; forklifts climb onto it across the threshold. */
const BED_Y = 1.06;
const RAMP_FROM = 0.4;
const RAMP_LEN = 1.2;
/** How quickly the nose follows the route (1/s): the routes have rounded corners, so it keeps on the curve. */
const TURN = 14;
/** How far ahead of the forklift's origin the pallet on its forks sits (the cargo's local x). */
const REACH = 1.4;
/** How quickly the lane offset follows a change of direction (1/s). */
const LANE_EASE = 5;
/** The truck bed starts at this distance past the wall (the rear of a parked truck). */
const BED_FROM = 0.55;
/** Clearance between the truck's side and the front of the mast when the forks are in. */
const SIDE_GAP = 0.85;
/** How far off that point the forklift squares up to the truck before driving in. */
const SIDE_RUN = 1.3;
/** Out of a door, the forklift first drives this far into the yard. */
const OUT = 1.6;

type Pt = [number, number];

const key = (lineKey: string, spot: number | null) => `${lineKey}|${spot ?? ''}`;
const isDock = (s: Trip['to']) => typeof s === 'object' && 'dockId' in s;
/** The zero-length stand-in the planner leaves for a trip cancelled before it moved. */
const placeholder = (l: Leg) => l.phase === 'wait' && l.t1 === l.t0 && !l.dockId;

/** Point `f` (0..1) along a polyline, with the direction of the segment it is on. */
function along(path: Pt[], f: number): { x: number; z: number; dx: number; dz: number } {
  let total = 0;
  for (let i = 1; i < path.length; i++) total += Math.hypot(path[i]![0] - path[i - 1]![0], path[i]![1] - path[i - 1]![1]);
  let left = total * Math.min(1, Math.max(0, f));
  let dx = 0;
  let dz = 0;
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1]!;
    const b = path[i]!;
    const d = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (d === 0) continue;
    dx = (b[0] - a[0]) / d;
    dz = (b[1] - a[1]) / d;
    if (left <= d) return { x: a[0] + dx * left, z: a[1] + dz * left, dx, dz };
    left -= d;
  }
  const end = path[path.length - 1]!;
  return { x: end[0], z: end[1], dx, dz };
}

/** Does the forklift back along this leg? */
const backs = (l: Leg) => l.reverse ?? l.phase === 'exit';

/** Which way the forklift's nose points at `f` along a leg, or null for a leg that goes nowhere. */
function heading(l: Leg, f: number): { dx: number; dz: number } | null {
  if (l.path.length < 2) return null;
  const p = along(l.path, f);
  if (p.dx === 0 && p.dz === 0) return null;
  // Backing out of a truck: the forks stay towards it.
  return backs(l) ? { dx: -p.dx, dz: -p.dz } : { dx: p.dx, dz: p.dz };
}

interface Pose {
  x: number;
  z: number;
  /** Direction of travel (for the lane offset) and of the nose. */
  tx: number;
  tz: number;
  nx: number;
  nz: number;
  forkY: number;
  /** On level ground (the yard): no climbing onto a truck bed. */
  flat: boolean;
}

/** Eases each moving leg in and out, so the forklift pulls away and comes to a stop instead of jerking. */
const ease = (l: Leg, f: number) => (l.phase === 'drive' || l.phase === 'enter' || l.phase === 'exit' ? f * f * (3 - 2 * f) : f);

/** Where a trip's forklift is at `now`; null when the legs say nothing usable. */
export function poseAt(legs: Leg[], now: number): Pose | null {
  const real = legs.filter((l) => !placeholder(l));
  if (!real.length) return null;
  let i = real.findIndex((l) => now < l.t1);
  if (i < 0) i = real.length - 1;
  const l = real[i]!;
  const lin = l.t1 > l.t0 ? Math.min(1, Math.max(0, (now - l.t0) / (l.t1 - l.t0))) : 1;
  const f = ease(l, lin);
  const p = l.path.length > 1 ? along(l.path, f) : { x: l.path[0]![0], z: l.path[0]![1], dx: 0, dz: 0 };
  let nose = heading(l, f);
  let travel = p.dx || p.dz ? { dx: p.dx, dz: p.dz } : null;
  // A leg that stands still keeps the way the forklift last faced.
  for (let j = i - 1; j >= 0 && (!nose || !travel); j--) {
    const prev = real[j]!;
    const n = heading(prev, 1);
    if (n) {
      nose ??= n;
      travel ??= backs(prev) ? { dx: -n.dx, dz: -n.dz } : n;
    }
  }
  if (!nose) {
    // Nothing behind it: face where it is about to go.
    for (let j = i + 1; j < real.length && !nose; j++) {
      nose = heading(real[j]!, 0);
      if (nose) travel ??= backs(real[j]!) ? { dx: -nose.dx, dz: -nose.dz } : nose;
    }
  }
  nose ??= { dx: 0, dz: -1 };
  travel ??= nose;
  return {
    x: p.x,
    z: p.z,
    tx: travel.dx,
    tz: travel.dz,
    nx: nose.dx,
    nz: nose.dz,
    forkY: l.forkY0 + (l.forkY1 - l.forkY0) * lin,
    flat: !!l.flat,
  };
}

/* ── The model ─────────────────────────────────────────────────────────── */

interface Kit {
  body: THREE.BufferGeometry;
  dark: THREE.BufferGeometry;
  carriage: THREE.BufferGeometry;
  cargo: THREE.BufferGeometry;
  matYellow: THREE.Material;
  matDark: THREE.Material;
  matCargo: THREE.Material[];
}

function box(w: number, h: number, d: number, x: number, y: number, z: number) {
  const g = new THREE.BoxGeometry(w, h, d);
  g.translate(x, y, z);
  return g;
}
function wheel(x: number, z: number) {
  const g = new THREE.CylinderGeometry(0.27, 0.27, 0.22, 10);
  g.rotateX(Math.PI / 2);
  g.translate(x, 0.27, z);
  return g;
}
const merged = (parts: THREE.BufferGeometry[], groups = false) => {
  const g = mergeGeometries(parts, groups) ?? new THREE.BufferGeometry();
  parts.forEach((p) => p.dispose());
  return g;
};

/** One forklift, nose along +x, built once and shared by every instance. */
function buildKit(scene: WarehouseScene): Kit {
  const body = merged([
    box(1.5, 0.5, 0.95, -0.3, 0.55, 0), // chassis
    box(0.55, 0.75, 0.95, -1.2, 0.8, 0), // counterweight
    box(0.5, 0.35, 0.8, 0.2, 0.95, 0), // bonnet
  ]);
  const dark = merged([
    wheel(0.35, 0.5),
    wheel(0.35, -0.5),
    wheel(-0.95, 0.5),
    wheel(-0.95, -0.5),
    box(0.45, 0.1, 0.5, -0.45, 1.05, 0), // seat
    box(0.1, 0.5, 0.5, -0.7, 1.3, 0),
    box(0.06, 1.0, 0.06, -0.15, 1.55, 0.45), // cab posts
    box(0.06, 1.0, 0.06, -0.15, 1.55, -0.45),
    box(0.06, 0.9, 0.06, -0.85, 1.5, 0.45),
    box(0.06, 0.9, 0.06, -0.85, 1.5, -0.45),
    box(0.9, 0.06, 1.0, -0.5, 2.05, 0), // roof
    box(0.1, 1.9, 0.08, 0.7, 1.0, 0.3), // mast
    box(0.1, 1.9, 0.08, 0.7, 1.0, -0.3),
  ]);
  // The carriage rides the mast: backrest and two forks reaching forward.
  const carriage = merged([box(0.06, 0.7, 0.8, 0.82, 0.4, 0), box(1.1, 0.05, 0.12, 1.35, 0.03, 0.28), box(1.1, 0.05, 0.12, 1.35, 0.03, -0.28)]);
  // A shrink-wrapped pallet: boards, then the load.
  const cargo = merged([box(0.95, 0.12, 0.8, 0, 0.06, 0), box(0.85, 0.75, 0.72, 0, 0.5, 0)], true);
  return {
    body,
    dark,
    carriage,
    cargo,
    matYellow: scene.material(0xf2b01e, { rough: 0.6 }),
    matDark: scene.material(0x2a2f36, { rough: 0.7 }),
    matCargo: [scene.material(0xb08d57, { rough: 0.9 }), scene.material(0xd9d4c4, { rough: 0.8 })],
  };
}

class Forklift {
  readonly root = new THREE.Group();
  private readonly lift = new THREE.Group();
  private readonly cargo: THREE.Mesh;
  private yaw: number | null = null;
  private last = 0;
  /** The lane offset as drawn: it follows the wanted one smoothly, so reversing never makes it jump sides. */
  private lane: { x: number; z: number } | null = null;

  constructor(kit: Kit) {
    const mesh = (g: THREE.BufferGeometry, m: THREE.Material | THREE.Material[]) => {
      const o = new THREE.Mesh(g, m);
      o.castShadow = true;
      return o;
    };
    this.cargo = mesh(kit.cargo, kit.matCargo);
    this.cargo.position.set(1.4, 0.06, 0);
    this.lift.add(mesh(kit.carriage, kit.matDark), this.cargo);
    this.root.add(mesh(kit.body, kit.matYellow), mesh(kit.dark, kit.matDark), this.lift);
    this.root.visible = false;
  }

  /**
   * Places the forklift; `time` drives a smooth turn. `laneK` (0..1) is how much of the lane offset
   * applies here (none at the dock door, where it lines up with the truck), `ground` and `bed` the
   * floor height under the body and under the forks.
   */
  set(pose: Pose, carrying: boolean, time: number, ground: (z: number) => number, bed: (z: number) => number, laneK: (z: number) => number) {
    const dt = this.yaw === null ? 0 : Math.min(0.1, Math.max(0, (time - this.last) / 1000));
    // Keep to the right of the way it travels (looking down, x right and z towards you).
    const k = laneK(pose.z) * LANE;
    const wantLane = { x: -pose.tz * k, z: pose.tx * k };
    if (!this.lane) this.lane = wantLane;
    else {
      const a = 1 - Math.exp(-LANE_EASE * dt);
      this.lane = { x: this.lane.x + (wantLane.x - this.lane.x) * a, z: this.lane.z + (wantLane.z - this.lane.z) * a };
    }
    const x = pose.x + this.lane.x;
    const z = pose.z + this.lane.z;
    const want = Math.atan2(-pose.nz, pose.nx);
    if (this.yaw === null) this.yaw = want;
    else {
      let d = want - this.yaw;
      d = Math.atan2(Math.sin(d), Math.cos(d));
      this.yaw += d * (1 - Math.exp(-TURN * dt));
    }
    this.last = time;
    const y = pose.flat ? 0 : ground(z);
    this.root.position.set(x, y, z);
    this.root.rotation.y = this.yaw;
    // The forks keep level with the floor under them: over the truck bed while the body still climbs.
    const forkZ = z - Math.sin(this.yaw) * REACH;
    this.lift.position.y = Math.max(0, pose.forkY - 0.4) + (pose.flat ? 0 : Math.max(0, bed(forkZ) - y));
    this.cargo.visible = carrying;
    this.root.visible = true;
  }

  hide() {
    this.root.visible = false;
    this.yaw = null;
    this.lane = null;
  }
}

/* ── The extension ─────────────────────────────────────────────────────── */

export function createForkliftExt(scene: WarehouseScene, loading: LoadingExt, opts: ForkliftOptions): ForkliftExt {
  const clock = opts.now ?? (() => performance.now());
  const dispatcher = new ForkliftDispatcher({ max: MAX, now: clock });
  const group = new THREE.Group();
  group.name = 'forklifts';
  scene.three.scene.add(group);

  let kit: Kit | null = null;
  const pool: Forklift[] = [];
  const inUse = new Map<string, Forklift>();
  /** Delivered pallets that are sitting in a truck, so removing the line can send a forklift for them. */
  const landed = new Map<string, Trip>();
  /** Trips whose pallet was already set down (so it lands once). */
  const set = new Set<string>();
  let reported = -1;
  let parkNo = 0;
  let outstanding = 0;
  let disposed = false;

  const layout = (): Layout | null => scene.current.layout;

  /** Where a forklift waits between trips: inside the front wall, a little beside its dock. */
  const park = (l: Layout, trip: Trip) => {
    const dockId = isDock(trip.to) ? (trip.to as { dockId: string }).dockId : isDock(trip.from) ? (trip.from as { dockId: string }).dockId : undefined;
    const door = loading.dockWorld(dockId ?? l.docks[0]?.id ?? '');
    const slot = parkNo++ % MAX;
    return { x: Math.max(1.5, door.x - 2.2 - 1.6 * slot), z: l.depth - 1.6 };
  };

  const ground = (l: Layout) => (z: number) => {
    const k = Math.min(1, Math.max(0, (z - l.depth - RAMP_FROM) / RAMP_LEN));
    return BED_Y * k * k * (3 - 2 * k);
  };

  /** The real floor under the forks: the aisle, then the truck bed past its rear edge. */
  const bed = (l: Layout) => (z: number) => {
    const k = Math.min(1, Math.max(0, (z - l.depth - BED_FROM + 0.5) / 0.5));
    return BED_Y * k * k * (3 - 2 * k);
  };
  /** The lane offset fades out over the last metres before the front wall. */
  const laneK = (l: Layout) => (z: number) => Math.min(1, Math.max(0, (l.depth - 1 - z) / 2));

  /** Where the forklift stops in the truck to handle this trip's pallet: its forks over the spot. */
  const insideFor = (l: Layout, trip: Trip) => {
    const dockId = isDock(trip.to) ? (trip.to as { dockId: string }).dockId : isDock(trip.from) ? (trip.from as { dockId: string }).dockId : undefined;
    const truck = loading.truckAt(trip.truckId ?? trip.vehicleId);
    if (!dockId || !truck || trip.truckSpot == null) return undefined;
    const at = truck.spotWorld(trip.truckSpot);
    const door = loading.dockWorld(dockId);
    // Only a truck standing at that dock: one in the yard is not where the forklift is going.
    if (Math.abs(at.x - door.x) > 2 || at.z < l.depth) return undefined;
    return { x: at.x, z: at.z - REACH };
  };

  /**
   * The way round to the truck's curtain side (world +x: trucks stand cab out, curtain on their
   * right), or undefined when no dock door is free to drive out through (then it loads from the back).
   * The forklift prefers a free door on the curtain side with no other truck in between; otherwise it
   * goes round the front of the trucks.
   */
  const sideFor = (l: Layout, trip: Trip): SideApproach | undefined => {
    const dockId = isDock(trip.to) ? (trip.to as { dockId: string }).dockId : isDock(trip.from) ? (trip.from as { dockId: string }).dockId : undefined;
    const truck = loading.truckAt(trip.truckId ?? trip.vehicleId);
    if (!dockId || !truck || trip.truckSpot == null) return undefined;
    const parked = loading.parked();
    if (parked.get(dockId) !== truck) return undefined;
    const free = l.docks.filter((d) => !parked.has(d.id));
    if (!free.length) return undefined;
    const at = truck.spotWorld(trip.truckSpot);
    const cx = truck.home.x;
    const half = truck.spec.width / 2 + 0.12;
    const side = cx + half;
    const xOf = (id: string) => l.docks.find((d) => d.id === id)?.x ?? 0;
    const others = [...parked.keys()].filter((id) => id !== dockId).map(xOf);
    // The next truck on the curtain side bounds the lane the forklift uses.
    const wall = Math.min(Infinity, ...others.filter((x) => x > cx).map((x) => x - half));
    const root = { x: side + SIDE_GAP, z: at.z };
    const preX = Number.isFinite(wall) ? Math.min(root.x + SIDE_RUN, Math.max(root.x + 0.3, (side + wall) / 2)) : root.x + SIDE_RUN;
    const outZ = l.depth + OUT;
    const direct = free.filter((d) => d.x > preX + 0.8 && !others.some((x) => x > cx && x < d.x)).sort((a, b) => a.x - b.x)[0];
    if (direct) {
      const door = dockPoint(l, direct.id);
      return { dockId: direct.id, root, path: [{ x: door.x, z: outZ }, { x: door.x, z: at.z }, { x: preX, z: at.z }] };
    }
    // Round the front of the trucks (past the cabs), then down the lane beside this one.
    const exit = [...free].sort((a, b) => Math.abs(a.x - cx) - Math.abs(b.x - cx))[0]!;
    const door = dockPoint(l, exit.id);
    let front = at.z + 4;
    for (const m of parked.values()) front = Math.max(front, new THREE.Box3().setFromObject(m.root).max.z + 2);
    const lane = Number.isFinite(wall) ? (side + wall) / 2 : preX + 1;
    const path = [{ x: door.x, z: outZ }, { x: door.x, z: front }, { x: lane, z: front }, { x: lane, z: at.z }, { x: preX, z: at.z }];
    return { dockId: exit.id, root, path: path.filter((p, i) => i === 0 || Math.hypot(p.x - path[i - 1]!.x, p.z - path[i - 1]!.z) > 0.05) };
  };

  /** Trips that hold a truck's curtain open: trip id to vehicle id. */
  const curtains = new Map<string, string>();
  const letGo = (id: string) => {
    const v = curtains.get(id);
    if (v === undefined) return;
    curtains.delete(id);
    loading.holdCurtain(v, false);
  };

  const land = (trip: Trip) => {
    if (trip.kind === 'return') return;
    if (isDock(trip.to)) landed.set(key(trip.lineKey, trip.spot), trip);
    opts.onLanded(trip);
  };

  const report = () => {
    if (outstanding === reported) return;
    reported = outstanding;
    opts.onQueue(outstanding);
  };

  const release = (id: string) => {
    const f = inUse.get(id);
    if (!f) return;
    f.hide();
    inUse.delete(id);
    pool.push(f);
  };

  /** Runs the dispatcher to `now`: lands what was set down, retires what finished. */
  const pump = (now: number) => {
    const r = dispatcher.tick(now);
    for (const a of r.active) {
      if (!set.has(a.trip.id) && now >= a.dropAt && !a.cancelled) {
        set.add(a.trip.id);
        land(a.trip);
      }
    }
    for (const t of r.done) {
      // A trip can end in the same tick it was dropped (long frame): land it first.
      if (!set.has(t.id)) land(t);
      set.delete(t.id);
    }
    // Forklifts of finished trips go back to the pool (an aborted trip is not in `done`).
    const running = new Set(r.active.map((a) => a.trip.id));
    for (const id of [...inUse.keys()]) if (!running.has(id)) release(id);
    // A trip that is neither moving nor waiting its turn no longer holds its truck's curtain open.
    const waiting = dispatcher.queuedIds();
    for (const id of [...curtains.keys()]) if (!running.has(id) && !waiting.has(id)) letGo(id);
    outstanding = r.active.filter((a) => a.cancelled !== 'aborted').length + r.queued;
    return r;
  };

  const forklift = (id: string) => {
    let f = inUse.get(id);
    if (f) return f;
    kit ??= buildKit(scene);
    f = pool.pop() ?? new Forklift(kit);
    group.add(f.root);
    inUse.set(id, f);
    return f;
  };

  const plan = (trip: Trip) => {
    const l = layout();
    if (!l) return false;
    const side = sideFor(l, trip);
    dispatcher.enqueue(trip, planTrip(l, trip, park(l, trip), side ? undefined : insideFor(l, trip), side));
    if (side) {
      curtains.set(trip.id, trip.truckId ?? trip.vehicleId);
      loading.holdCurtain(trip.truckId ?? trip.vehicleId, true);
    }
    pump(clock());
    report();
    return true;
  };

  const ext: ForkliftExt = {
    get busy() {
      return outstanding > 0 || inUse.size > 0;
    },

    load(trip) {
      if (!opts.enabled() || disposed || !plan(trip)) {
        land(trip);
        return;
      }
      // A line that is put back after being removed has no pallet to fetch out any more.
      landed.delete(key(trip.lineKey, trip.spot));
    },

    cancel(lineKey, spot) {
      const now = clock();
      pump(now);
      const r = dispatcher.cancel(lineKey, spot);
      if (r === 'none') {
        const was = landed.get(key(lineKey, spot));
        landed.delete(key(lineKey, spot));
        if (was && opts.enabled() && !disposed) {
          plan({ ...was, id: `${was.id}:back`, kind: 'return', from: was.to, to: was.from });
        }
        return;
      }
      pump(now);
      report();
    },

    finishAll() {
      const trips = dispatcher.finishAll();
      for (const t of trips) if (!set.has(t.id)) land(t);
      set.clear();
      for (const id of [...inUse.keys()]) release(id);
      for (const id of [...curtains.keys()]) letGo(id);
      outstanding = 0;
      report();
    },

    frame(now) {
      if (!ext.busy) return;
      if (!opts.enabled()) {
        ext.finishAll();
        return;
      }
      const l = layout();
      const r = pump(now);
      if (l) {
        const lift = ground(l);
        const under = bed(l);
        const lanes = laneK(l);
        for (const a of r.active) {
          const pose = poseAt(a.legs, now);
          const f = inUse.get(a.trip.id) ?? (pose ? forklift(a.trip.id) : null);
          if (!f || !pose) continue;
          const carrying = a.cancelled === 'returning' ? now < a.dropAt : now > a.pickupAt && now < a.dropAt;
          f.set(pose, carrying, now, lift, under, lanes);
        }
      }
      report();
    },

    dispose() {
      if (disposed) return;
      disposed = true;
      scene.three.scene.remove(group);
      if (kit) {
        kit.body.dispose();
        kit.dark.dispose();
        kit.carriage.dispose();
        kit.cargo.dispose();
      }
      for (const id of [...curtains.keys()]) letGo(id);
      pool.length = 0;
      inUse.clear();
      landed.clear();
      set.clear();
    },
  };
  return ext;
}
