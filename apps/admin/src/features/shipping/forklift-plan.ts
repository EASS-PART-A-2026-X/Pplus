import { LEVEL_H, slotsOfItem, type Layout, type SlotRef, type StockMap } from '@/features/warehouse/model';
import { accessPoint, aisleWalker, dockPoint } from '@/features/warehouse/tools';

/*
 * Pure forklift planning for the loading animation: which shelf a pallet comes from, the timed
 * legs of a trip along the aisles, and a dispatcher (at most N forklifts, one inside a dock at a
 * time, cancellation). No React, no three.js, no clock of its own: the renderer reads the legs.
 * Times are in ms; a plan's legs start at 0, the dispatcher shifts them to absolute time.
 */

type Spot = SlotRef | 'staging' | { dockId: string };
export type TripKind = 'load' | 'return' | 'transfer';

export interface Trip {
  id: string;
  kind: TripKind;
  itemId: string;
  lineKey: string;
  vehicleId: string;
  spot: number | null;
  /** Where in the truck the pallet goes (or comes from), when it has a place there. */
  truckSpot?: number | null;
  from: Spot;
  to: Spot;
}

export interface Leg {
  phase: 'drive' | 'lift' | 'lower' | 'wait' | 'enter' | 'exit';
  path: [number, number][];
  t0: number;
  t1: number;
  forkY0: number;
  forkY1: number;
  /** For `enter`, `exit` and `wait` at a dock: which dock's door. */
  dockId?: string;
}

export interface TripPlan {
  legs: Leg[];
  pickupAt: number;
  dropAt: number;
  duration: number;
}

export interface ActiveTrip {
  trip: Trip;
  legs: Leg[];
  startedAt: number;
  pickupAt: number;
  dropAt: number;
  endsAt: number;
  /** Set once the line was removed in transit. An aborted trip delivers nothing. */
  cancelled?: 'aborted' | 'returning';
}

/* ── Which shelf ───────────────────────────────────────────────────────── */

/**
 * The slot the next pallet of an item comes from: fullest slot first, each slot good for
 * ceil(qty / factor) pallets, minus the pallets of this item already on open drafts. Pure, so
 * every device agrees. 'staging' when the shelves have run out. Without a pallet factor a stocked
 * slot counts as one pallet.
 */
export function allocate(
  layout: Layout,
  stock: StockMap,
  palletFactorOf: (itemId: string) => number | null,
  alreadyLoaded: Map<string, number>,
  itemId: string,
): SlotRef | 'staging' {
  const factor = palletFactorOf(itemId);
  const held = slotsOfItem(layout, itemId)
    .map((ref) => ({ ref, qty: stock[`${ref.rackId}/${ref.level}/${ref.bay}`]?.qty ?? 0 }))
    .filter((s) => s.qty > 0)
    .sort((a, b) => b.qty - a.qty); // stable: ties keep pour order
  let taken = alreadyLoaded.get(itemId) ?? 0;
  for (const { ref, qty } of held) {
    const pallets = factor && factor > 0 ? Math.floor(qty / factor) + (qty % factor > 0 ? 1 : 0) : 1;
    if (taken < pallets) return ref;
    taken -= pallets;
  }
  return 'staging';
}

/* ── One trip as timed legs ────────────────────────────────────────────── */

const MIN_MS = 2000;
const MAX_MS = 4000;
/** Route length at which a trip reaches the maximum duration. */
const FULL_METRES = 80;
/** A lift or lower counts as this many metres of driving when time is shared out. */
const LIFT_WEIGHT_M = 2;
/** Driving into or out of a truck counts this many times its length: forklifts creep through a door. */
const DOOR_SLOW = 3;
/** Fork height with a pallet on, travelling. */
const CARRY_Y = 0.15;
/** Fork height at the dock and at staging (pallet on the floor or truck bed). */
const FLOOR_Y = 0.4;

type P = { x: number; z: number };
const slotY = (ref: SlotRef) => (ref.level - 1) * LEVEL_H + 0.4;
const isDock = (s: Spot): s is { dockId: string } => typeof s === 'object' && 'dockId' in s;

const length = (path: [number, number][]) => {
  let m = 0;
  for (let i = 1; i < path.length; i++) m += Math.hypot(path[i]![0] - path[i - 1]![0], path[i]![1] - path[i - 1]![1]);
  return m;
};

/** How far a turn's corner is cut, in metres (at most half of either side of it). */
const CORNER_R = 1.4;

/** The polyline with every corner replaced by a short curve, so a forklift sweeps round it instead of pivoting. */
export function rounded(path: [number, number][], r = CORNER_R): [number, number][] {
  if (path.length < 3) return path;
  const out: [number, number][] = [path[0]!];
  for (let i = 1; i < path.length - 1; i++) {
    const a = path[i - 1]!;
    const b = path[i]!;
    const c = path[i + 1]!;
    const la = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const lc = Math.hypot(c[0] - b[0], c[1] - b[1]);
    const cut = Math.min(r, la / 2, lc / 2);
    if (cut < 1e-3) continue;
    const p0: [number, number] = [b[0] + ((a[0] - b[0]) * cut) / la, b[1] + ((a[1] - b[1]) * cut) / la];
    const p2: [number, number] = [b[0] + ((c[0] - b[0]) * cut) / lc, b[1] + ((c[1] - b[1]) * cut) / lc];
    // A quadratic curve with the corner as its control point, sampled.
    for (let k = 0; k <= 6; k++) {
      const t = k / 6;
      const u = 1 - t;
      out.push([u * u * p0[0] + 2 * u * t * b[0] + t * t * p2[0], u * u * p0[1] + 2 * u * t * b[1] + t * t * p2[1]]);
    }
  }
  out.push(path[path.length - 1]!);
  return out;
}

/**
 * One trip as timed legs. `inside` is where the forklift stops in the truck to set the pallet down
 * (or pick it up): it lines up with that spot outside the door and drives straight in, so it never
 * runs through the truck's front wall or the pallets already loaded. Without it, a point 4 m in.
 */
export function planTrip(layout: Layout, trip: Trip, park: P, inside?: P): TripPlan {
  const walk = aisleWalker(layout);
  const racks = new Map(layout.racks.map((r) => [r.id, r]));
  const dockOf = (id?: string) => {
    const door = dockPoint(layout, id);
    const x = inside?.x ?? door.x;
    return {
      id: layout.docks.find((d) => d.id === id)?.id ?? layout.docks[0]?.id,
      door: { x, z: door.z },
      wait: { x, z: layout.depth - 3 },
      bed: inside ?? { x, z: layout.depth + 4 },
    };
  };
  const firstDock = isDock(trip.from) ? trip.from.dockId : isDock(trip.to) ? trip.to.dockId : undefined;
  const stagingPoint = (): P => {
    const d = dockOf(firstDock);
    return { x: d.door.x + 2.5, z: layout.depth - 4.5 };
  };

  type Raw = Omit<Leg, 't0' | 't1'> & { weight: number };
  const raws: Raw[] = [];
  let pos: P = park;
  let pickIdx = -1;
  let dropIdx = -1;

  const drive = (to: P, y: number) => {
    const { path, metres } = walk(pos, to);
    raws.push({ phase: 'drive', path: rounded(path), forkY0: y, forkY1: y, weight: metres });
    pos = to;
  };
  const fork = (phase: 'lift' | 'lower', y0: number, y1: number) => {
    raws.push({ phase, path: [[pos.x, pos.z]], forkY0: y0, forkY1: y1, weight: LIFT_WEIGHT_M });
  };
  const through = (phase: 'enter' | 'exit', dock: ReturnType<typeof dockOf>, y: number) => {
    // Straight through the door; a spot at the very back is reached with the forks from the dock.
    const inward: [number, number][] =
      dock.bed.z > dock.door.z + 0.05
        ? [[dock.wait.x, dock.wait.z], [dock.door.x, dock.door.z], [dock.bed.x, dock.bed.z]]
        : [[dock.wait.x, dock.wait.z], [dock.bed.x, dock.bed.z]];
    const path = phase === 'enter' ? inward : [...inward].reverse();
    raws.push({ phase, path, forkY0: y, forkY1: y, dockId: dock.id, weight: length(path) * DOOR_SLOW });
    pos = phase === 'enter' ? dock.bed : dock.wait;
  };
  const slotPoint = (ref: SlotRef): P => {
    const rack = racks.get(ref.rackId);
    return rack ? accessPoint(rack, ref.bay, pos.x, pos.z) : stagingPoint();
  };

  // Fetch the pallet.
  if (isDock(trip.from)) {
    const d = dockOf(trip.from.dockId);
    drive(d.wait, 0);
    through('enter', d, 0);
    fork('lift', 0, FLOOR_Y);
    pickIdx = raws.length - 1;
    fork('lower', FLOOR_Y, CARRY_Y);
    through('exit', d, CARRY_Y);
  } else if (trip.from === 'staging') {
    drive(stagingPoint(), 0);
    fork('lift', 0, FLOOR_Y);
    pickIdx = raws.length - 1;
    fork('lower', FLOOR_Y, CARRY_Y);
  } else {
    drive(slotPoint(trip.from), 0);
    fork('lift', 0, slotY(trip.from));
    pickIdx = raws.length - 1;
    fork('lower', slotY(trip.from), CARRY_Y);
  }

  // Set it down.
  if (isDock(trip.to)) {
    const d = dockOf(trip.to.dockId);
    drive(d.wait, CARRY_Y);
    through('enter', d, CARRY_Y);
    fork('lower', CARRY_Y, 0);
    dropIdx = raws.length - 1;
    through('exit', d, 0);
  } else if (trip.to === 'staging') {
    drive(stagingPoint(), CARRY_Y);
    fork('lower', CARRY_Y, 0);
    dropIdx = raws.length - 1;
  } else {
    drive(slotPoint(trip.to), CARRY_Y);
    fork('lift', CARRY_Y, slotY(trip.to));
    dropIdx = raws.length - 1;
    fork('lower', slotY(trip.to), 0);
  }
  if (Math.hypot(pos.x - park.x, pos.z - park.z) > 1e-6) drive(park, 0);

  const metres = raws.reduce((m, r) => m + (r.phase === 'drive' ? r.weight : r.phase === 'enter' || r.phase === 'exit' ? r.weight / DOOR_SLOW : 0), 0);
  const duration = MIN_MS + (MAX_MS - MIN_MS) * Math.min(1, metres / FULL_METRES);
  const total = raws.reduce((m, r) => m + r.weight, 0);
  let t = 0;
  const legs = raws.map(({ weight, ...r }, i): Leg => {
    const t0 = t;
    t = i === raws.length - 1 ? duration : t + (duration * weight) / total;
    return { ...r, t0, t1: t };
  });
  return { legs, pickupAt: legs[pickIdx]!.t1, dropAt: legs[dropIdx]!.t1, duration };
}

/* ── Dispatcher ────────────────────────────────────────────────────────── */

interface Timeline {
  legs: Leg[];
  pickupAt: number;
  dropAt: number;
  endsAt: number;
}
interface Claim {
  dockId: string | undefined;
  from: number;
  to: number;
}

/** When each trip is inside a dock door: from `enter` (or from the start, if it begins inside) to `exit`. */
function claimsOf(legs: Leg[], endsAt: number): Claim[] {
  const out: Claim[] = [];
  let open: Claim | null = null;
  for (const l of legs) {
    if (l.phase === 'enter') open = { dockId: l.dockId, from: l.t0, to: endsAt };
    else if (l.phase === 'exit') {
      if (!open) open = { dockId: l.dockId, from: legs[0]!.t0, to: l.t1 };
      open.to = l.t1;
      out.push(open);
      open = null;
    }
  }
  if (open) out.push(open);
  return out;
}

/** Delays each `enter` until no other forklift is inside that dock, inserting a `wait` leg outside the door. */
function scheduleDocks(tl: Timeline, others: Claim[]): Timeline {
  const legs = [...tl.legs];
  let { pickupAt, dropAt, endsAt } = tl;
  for (let i = 0; i < legs.length; i++) {
    const enter = legs[i]!;
    if (enter.phase !== 'enter') continue;
    const out = legs.findIndex((l, j) => j > i && l.phase === 'exit' && l.dockId === enter.dockId);
    const span = (out < 0 ? endsAt : legs[out]!.t1) - enter.t0;
    const mine = others.filter((c) => c.dockId === enter.dockId);
    let t = enter.t0;
    for (let busy = mine.find((c) => c.from < t + span && t < c.to); busy; busy = mine.find((c) => c.from < t + span && t < c.to)) t = busy.to;
    const delta = t - enter.t0;
    if (delta <= 0) continue;
    const y = enter.forkY0;
    const at = enter.t0;
    for (let j = i; j < legs.length; j++) legs[j] = { ...legs[j]!, t0: legs[j]!.t0 + delta, t1: legs[j]!.t1 + delta };
    legs.splice(i, 0, { phase: 'wait', path: [enter.path[0]!], t0: at, t1: t, forkY0: y, forkY1: y, dockId: enter.dockId });
    if (pickupAt > at) pickupAt += delta;
    if (dropAt > at) dropAt += delta;
    endsAt += delta;
    i++; // skip the enter we just delayed
  }
  return { legs, pickupAt, dropAt, endsAt };
}

/** The first `f` of a polyline, by length. */
function cutPath(path: [number, number][], f: number): [number, number][] {
  if (f >= 1 || path.length < 2) return path;
  let left = length(path) * f;
  const out: [number, number][] = [path[0]!];
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1]!;
    const b = path[i]!;
    const d = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (d >= left) {
      out.push(d === 0 ? b : [a[0] + ((b[0] - a[0]) * left) / d, a[1] + ((b[1] - a[1]) * left) / d]);
      return out;
    }
    left -= d;
    out.push(b);
  }
  return out;
}

const FLIP: Record<Leg['phase'], Leg['phase']> = { drive: 'drive', lift: 'lower', lower: 'lift', enter: 'exit', exit: 'enter', wait: 'wait' };

/**
 * Everything the forklift did up to `now`, played backwards: it retraces its route to where it
 * started (the shelf, then the parking spot). Waiting is not replayed.
 */
function retrace(tl: Timeline, now: number, withDrop: boolean): Timeline {
  const done = tl.legs
    .filter((l) => l.t0 < now && l.phase !== 'wait')
    .map((l) => {
      const f = Math.min(1, (now - l.t0) / (l.t1 - l.t0));
      return { ...l, path: cutPath(l.path, f), t1: Math.min(l.t1, now), forkY1: l.forkY0 + (l.forkY1 - l.forkY0) * f, src: l };
    });
  const legs: Leg[] = [];
  let t = now;
  let dropAt = 0;
  for (const l of [...done].reverse()) {
    const dur = l.t1 - l.t0;
    legs.push({ phase: FLIP[l.phase], path: [...l.path].reverse(), t0: t, t1: t + dur, forkY0: l.forkY1, forkY1: l.forkY0, dockId: l.dockId });
    t += dur;
    // The pallet is back where it came from when the post-pickup leg has been undone.
    if (withDrop && l.src.t0 === tl.pickupAt) dropAt = t;
  }
  if (!legs.length) legs.push({ phase: 'wait', path: [[0, 0]], t0: now, t1: now, forkY0: 0, forkY1: 0 });
  return { legs, pickupAt: withDrop ? dropAt : t, dropAt: withDrop ? dropAt : t, endsAt: t };
}

interface Queued {
  trip: Trip;
  plan: TripPlan;
  queuedAt: number;
}

export class ForkliftDispatcher {
  private readonly max: number;
  private readonly now: () => number;
  private queue: Queued[] = [];
  private active: ActiveTrip[] = [];

  constructor(opts: { max: 3; now: () => number }) {
    this.max = opts.max;
    this.now = opts.now;
  }

  /** Queues a trip. Its source slot is fixed here: later reallocation never reroutes it. */
  enqueue(trip: Trip, plan: TripPlan): void {
    this.queue.push({ trip, plan, queuedAt: this.now() });
  }

  /** Removes a line's trip in transit. 'none' when nothing is left to undo (unknown, or already set down). */
  cancel(lineKey: string, spot: number | null): 'aborted' | 'returning' | 'none' {
    const match = (t: Trip) => t.lineKey === lineKey && t.spot === spot;
    const qi = this.queue.findIndex((q) => match(q.trip));
    const ai = this.active.findIndex((a) => !a.cancelled && match(a.trip));
    if (ai < 0) {
      if (qi < 0) return 'none';
      this.queue.splice(qi, 1);
      return 'aborted';
    }
    const a = this.active[ai]!;
    const now = this.now();
    if (now >= a.dropAt) return 'none';
    const others = this.claimsExcept(a);
    const back = now <= a.pickupAt ? 'aborted' : 'returning';
    const tl = scheduleDocks(retrace(a, now, back === 'returning'), others);
    this.active[ai] = {
      ...a,
      ...tl,
      cancelled: back,
      trip: back === 'returning' ? { ...a.trip, kind: 'return', from: a.trip.to, to: a.trip.from } : a.trip,
    };
    return back;
  }

  /** Completes everything now: the trips that were queued or in flight, in order. */
  finishAll(): Trip[] {
    const all = [...this.active.filter((a) => a.cancelled !== 'aborted').map((a) => a.trip), ...this.queue.map((q) => q.trip)];
    this.active = [];
    this.queue = [];
    return all;
  }

  tick(now: number): { active: ActiveTrip[]; done: Trip[]; queued: number } {
    const done: Trip[] = [];
    for (;;) {
      const ended = this.active.filter((a) => a.endsAt <= now).sort((a, b) => a.endsAt - b.endsAt)[0];
      if (ended) {
        this.active.splice(this.active.indexOf(ended), 1);
        if (ended.cancelled !== 'aborted') done.push(ended.trip);
        this.start(ended.endsAt);
        continue;
      }
      if (this.active.length < this.max && this.queue.length) {
        this.start(-Infinity);
        continue;
      }
      break;
    }
    return { active: this.active, done, queued: this.queue.length };
  }

  /** Starts the next queued trip if a forklift is free; it cannot start before it was queued or before `freedAt`. */
  private start(freedAt: number) {
    if (this.active.length >= this.max || !this.queue.length) return;
    const q = this.queue.shift()!;
    const at = Math.max(q.queuedAt, freedAt);
    const tl = scheduleDocks(
      {
        legs: q.plan.legs.map((l) => ({ ...l, t0: l.t0 + at, t1: l.t1 + at })),
        pickupAt: q.plan.pickupAt + at,
        dropAt: q.plan.dropAt + at,
        endsAt: q.plan.duration + at,
      },
      this.claimsExcept(null),
    );
    this.active.push({ trip: q.trip, startedAt: at, ...tl });
  }

  private claimsExcept(self: ActiveTrip | null): Claim[] {
    return this.active.filter((a) => a !== self).flatMap((a) => claimsOf(a.legs, a.endsAt));
  }
}
