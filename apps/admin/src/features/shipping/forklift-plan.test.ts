import { describe, expect, it } from 'vitest';
import { defaultLayout } from '@/features/warehouse/template';
import { LEVEL_H, slotKey, type SlotRef, type StockMap } from '@/features/warehouse/model';
import { ForkliftDispatcher, allocate, planTrip, rounded, type Trip } from './forklift-plan';

const layout = defaultLayout();
const park = { x: 5, z: 26 };
const s = (rackId: string, level: number, bay: number): SlotRef => ({ rackId, level, bay });
const withItem = (refs: SlotRef[]) => ({ ...layout, assign: Object.fromEntries(refs.map((r) => [slotKey(r), 'i1'])) });
const stockOf = (rows: [SlotRef, number][]): StockMap =>
  Object.fromEntries(rows.map(([r, qty]) => [slotKey(r), { itemId: 'i1', qty, capacity: 40 }]));
const factor = () => 10;

let n = 0;
const trip = (over: Partial<Trip> = {}): Trip => ({
  id: `t${++n}`,
  kind: 'load',
  itemId: 'i1',
  lineKey: `l${n}`,
  vehicleId: 'v1',
  spot: n,
  from: s('a-01', 1, 1),
  to: { dockId: 'd1' },
  ...over,
});
const plan = (t: Trip) => planTrip(layout, t, park);

describe('allocate', () => {
  const refs = [s('a-01', 1, 1), s('a-01', 1, 2)];
  const l = withItem(refs);
  const stock = stockOf([
    [refs[0]!, 20],
    [refs[1]!, 35],
  ]); // 2 pallets and 4 pallets (a part pallet counts as one)

  it('allocation never draws more pallets than a slot holds', () => {
    const picks = Array.from({ length: 7 }, (_, k) => allocate(l, stock, factor, new Map([['i1', k]]), 'i1'));
    expect(picks.slice(0, 4).every((p) => p !== 'staging' && p.bay === 2)).toBe(true);
    expect(picks.slice(4, 6).every((p) => p !== 'staging' && p.bay === 1)).toBe(true);
    expect(picks[6]).toBe('staging');
  });

  it('allocation falls back to staging when shelves are empty', () => {
    expect(allocate(l, {}, factor, new Map(), 'i1')).toBe('staging');
    expect(allocate(layout, stock, factor, new Map(), 'i1')).toBe('staging'); // the item has no slot
  });

  it('treats an unknown pallet factor as one pallet per stocked slot', () => {
    expect(allocate(l, stock, () => null, new Map(), 'i1')).toEqual(refs[1]);
    expect(allocate(l, stock, () => null, new Map([['i1', 2]]), 'i1')).toBe('staging');
  });
});

describe('planTrip', () => {
  it('trip duration is clamped to 2000..4000 ms and the legs cover it', () => {
    const near = plan(trip({ from: 'staging' }));
    const far = plan(trip({ from: s('b-03', 4, 8) }));
    for (const p of [near, far]) {
      expect(p.duration).toBeGreaterThanOrEqual(2000);
      expect(p.duration).toBeLessThanOrEqual(4000);
      expect(p.legs[0]!.t0).toBe(0);
      expect(p.legs.at(-1)!.t1).toBeCloseTo(p.duration, 6);
      p.legs.forEach((leg, i) => i && expect(leg.t0).toBeCloseTo(p.legs[i - 1]!.t1, 6));
    }
    expect(far.duration).toBeGreaterThan(near.duration);
  });

  it('lifts to the slot level, picks before it drops, and ends parked', () => {
    const p = plan(trip({ from: s('a-01', 3, 2) }));
    const lift = p.legs.find((l) => l.phase === 'lift')!;
    expect(lift.forkY1).toBeGreaterThan(2 * LEVEL_H);
    expect(p.pickupAt).toBeCloseTo(lift.t1, 6);
    expect(p.dropAt).toBeGreaterThan(p.pickupAt);
    expect(p.dropAt).toBeLessThan(p.duration);
    expect(p.legs.at(-1)!.path.at(-1)).toEqual([park.x, park.z]);
  });

  it('drives straight into the truck to the spot it was given, lined up outside the door', () => {
    const inside = { x: 7.3, z: layout.depth + 2.2 };
    const p = planTrip(layout, trip(), park, inside);
    const enter = p.legs.find((l) => l.phase === 'enter')!;
    expect(enter.path.every(([x]) => x === inside.x)).toBe(true);
    expect(enter.path.at(-1)).toEqual([inside.x, inside.z]);
    const drop = p.legs.find((l) => l.t1 === p.dropAt)!;
    expect(drop.path[0]).toEqual([inside.x, inside.z]);
  });

  it('reaches a spot at the very back from the dock without passing the door', () => {
    const inside = { x: 7.3, z: layout.depth - 1 };
    const enter = planTrip(layout, trip(), park, inside).legs.find((l) => l.phase === 'enter')!;
    expect(enter.path).toEqual([
      [inside.x, layout.depth - 3],
      [inside.x, inside.z],
    ]);
  });

  describe('from the side', () => {
    // Truck at d1; the forklift leaves through d2 and squares up to the truck's curtain side.
    const d2 = layout.docks[1]!;
    const side = {
      dockId: d2.id,
      path: [
        { x: d2.x, z: layout.depth + 1.6 },
        { x: d2.x, z: layout.depth + 5 },
        { x: d2.x - 2, z: layout.depth + 5 },
      ],
      root: { x: d2.x - 3.3, z: layout.depth + 5 },
    };

    it('leaves through the free door, stays on level ground and sets the pallet down from beside the truck', () => {
      const p = planTrip(layout, trip(), park, undefined, side);
      const enter = p.legs.find((l) => l.phase === 'enter')!;
      expect(enter.dockId).toBe(d2.id);
      const out = p.legs.slice(p.legs.indexOf(enter));
      expect(out.every((l) => l.flat || l.phase === 'drive')).toBe(true);
      const drop = p.legs.find((l) => l.t1 === p.dropAt)!;
      expect(drop.phase).toBe('lower');
      expect(drop.path[0]).toEqual([side.root.x, side.root.z]);
      // The pallet rides above the bed (1.06 m) on the way in and the forks drop under it.
      expect(drop.forkY0).toBeGreaterThan(drop.forkY1);
      expect(drop.forkY1 - 0.4).toBeGreaterThan(0.9);
      // In forwards, out backwards, then home through the same door.
      const reach = p.legs.filter((l) => l.phase === 'drive' && l.path.length === 2 && l.flat);
      expect(reach.map((l) => !!l.reverse)).toEqual([false, true]);
      const exit = p.legs.find((l) => l.phase === 'exit')!;
      expect(exit.dockId).toBe(d2.id);
      expect(exit.reverse).toBe(false);
      expect(p.legs.at(-1)!.path.at(-1)).toEqual([park.x, park.z]);
    });

    it('fetches a pallet back out of the truck the same way', () => {
      const p = planTrip(layout, trip({ kind: 'return', from: { dockId: 'd1' }, to: s('a-01', 2, 1) }), park, undefined, side);
      const pick = p.legs.find((l) => l.t1 === p.pickupAt)!;
      expect(pick.phase).toBe('lift');
      expect(pick.path[0]).toEqual([side.root.x, side.root.z]);
      expect(p.dropAt).toBeGreaterThan(p.pickupAt);
    });
  });

  it('rounds the corners of a route and keeps its ends', () => {
    const path = rounded([
      [0, 0],
      [10, 0],
      [10, 10],
    ]);
    expect(path[0]).toEqual([0, 0]);
    expect(path.at(-1)).toEqual([10, 10]);
    expect(path).not.toContainEqual([10, 0]);
    // Every point of the curve stays inside the corner it replaces.
    expect(path.every(([x, z]) => x <= 10 && z >= 0)).toBe(true);
  });

  it('moves a return trip from the dock to the shelf', () => {
    const p = plan(trip({ kind: 'return', from: { dockId: 'd1' }, to: s('a-01', 2, 1) }));
    const phases = p.legs.map((l) => l.phase);
    expect(phases.indexOf('enter')).toBeLessThan(phases.indexOf('exit'));
    expect(p.pickupAt).toBeLessThan(p.dropAt);
  });

  it('carries a pallet from dock to dock', () => {
    const p = plan(trip({ kind: 'transfer', from: { dockId: 'd1' }, to: { dockId: 'd2' } }));
    const docks = p.legs.filter((l) => l.phase === 'enter').map((l) => l.dockId);
    expect(docks).toEqual(['d1', 'd2']);
  });
});

describe('ForkliftDispatcher', () => {
  const make = () => {
    const clock = { t: 0 };
    return { clock, d: new ForkliftDispatcher({ max: 3, now: () => clock.t }) };
  };

  it('dispatcher runs at most 3 trips at once', () => {
    const { d } = make();
    for (let i = 0; i < 5; i++) {
      const t = trip({ to: { dockId: ['d1', 'd2', 'd3'][i % 3]! } });
      d.enqueue(t, plan(t));
    }
    const r = d.tick(1);
    expect(r.active).toHaveLength(3);
    expect(r.queued).toBe(2);
    const later = d.tick(60000);
    expect(later.done).toHaveLength(5);
    expect(later.active).toHaveLength(0);
  });

  it('second forklift waits outside the dock while the first is inside', () => {
    const { d } = make();
    const a = trip();
    const b = trip();
    d.enqueue(a, plan(a));
    d.enqueue(b, plan(b));
    const [pa, pb] = d.tick(1).active;
    const aOut = pa!.legs.find((l) => l.phase === 'exit')!.t1;
    const wait = pb!.legs.find((l) => l.phase === 'wait');
    expect(wait).toBeDefined();
    expect(wait!.t1).toBeCloseTo(aOut, 6);
    expect(pb!.legs.find((l) => l.phase === 'enter')!.t0).toBeGreaterThanOrEqual(aOut - 1e-6);
    pb!.legs.forEach((l, i) => i && expect(l.t0).toBeCloseTo(pb!.legs[i - 1]!.t1, 6));
    expect(pb!.dropAt).toBeGreaterThan(wait!.t1);
    expect(pb!.endsAt).toBeCloseTo(pb!.legs.at(-1)!.t1, 6);
  });

  it('does not make forklifts at different docks wait', () => {
    const { d } = make();
    const a = trip();
    const b = trip({ to: { dockId: 'd2' } });
    d.enqueue(a, plan(a));
    d.enqueue(b, plan(b));
    expect(d.tick(1).active.every((x) => !x.legs.some((l) => l.phase === 'wait'))).toBe(true);
  });

  it('cancel before pickup aborts', () => {
    const { clock, d } = make();
    const t = trip();
    const p = plan(t);
    d.enqueue(t, p);
    d.tick(0);
    clock.t = p.pickupAt / 2;
    expect(d.cancel(t.lineKey, t.spot)).toBe('aborted');
    const [act] = d.tick(clock.t).active;
    expect(act!.legs.at(-1)!.path.at(-1)).toEqual([park.x, park.z]);
    expect(act!.legs.some((l) => l.phase === 'enter')).toBe(false);
    const end = d.tick(1e6);
    expect(end.active).toHaveLength(0);
    expect(end.done).toHaveLength(0); // an aborted trip delivered nothing
  });

  it('cancel after pickup returns to shelf', () => {
    const { clock, d } = make();
    const t = trip({ from: s('a-01', 2, 1) });
    const p = plan(t);
    d.enqueue(t, p);
    d.tick(0);
    clock.t = (p.pickupAt + p.dropAt) / 2;
    expect(d.cancel(t.lineKey, t.spot)).toBe('returning');
    const [act] = d.tick(clock.t).active;
    expect(act!.trip.kind).toBe('return');
    expect(act!.trip.from).toEqual(t.to);
    expect(act!.trip.to).toEqual(t.from);
    expect(act!.dropAt).toBeGreaterThan(clock.t);
    expect(act!.dropAt).toBeLessThanOrEqual(act!.endsAt);
    expect(act!.legs.at(-1)!.path.at(-1)).toEqual([park.x, park.z]);
    expect(d.tick(1e6).done.map((x) => x.kind)).toEqual(['return']);
  });

  it('cancel after the drop, or for an unknown line, does nothing; a queued trip is dropped', () => {
    const { clock, d } = make();
    const t = trip();
    const p = plan(t);
    d.enqueue(t, p);
    d.tick(0);
    clock.t = p.dropAt + 1;
    expect(d.cancel(t.lineKey, t.spot)).toBe('none');
    expect(d.cancel('nope', null)).toBe('none');
    for (let i = 0; i < 3; i++) {
      const o = trip({ to: { dockId: 'd2' } });
      d.enqueue(o, plan(o));
    }
    const q = trip({ to: { dockId: 'd3' } });
    d.enqueue(q, plan(q));
    const queuedBefore = d.tick(clock.t).queued;
    expect(queuedBefore).toBeGreaterThan(0);
    expect(d.cancel(q.lineKey, q.spot)).toBe('aborted');
    expect(d.tick(clock.t).queued).toBe(queuedBefore - 1);
  });

  it('finishAll completes every queued and active trip', () => {
    const { d } = make();
    const ts = Array.from({ length: 5 }, () => trip());
    ts.forEach((t) => d.enqueue(t, plan(t)));
    d.tick(1);
    expect(
      d
        .finishAll()
        .map((t) => t.id)
        .sort(),
    ).toEqual(ts.map((t) => t.id).sort());
    const r = d.tick(2);
    expect(r.active).toHaveLength(0);
    expect(r.queued).toBe(0);
  });

  it('active trip keeps its source slot after reallocation', () => {
    const { d } = make();
    const refs = [s('a-01', 1, 1), s('a-01', 1, 2)];
    const l = withItem(refs);
    const before = allocate(l, stockOf([[refs[0]!, 50], [refs[1]!, 20]]), factor, new Map(), 'i1');
    expect(before).toEqual(refs[0]);
    const t = trip({ from: before });
    d.enqueue(t, plan(t));
    d.tick(1);
    // a refetch flips which slot is fullest; the running trip does not change course
    const after = allocate(l, stockOf([[refs[0]!, 20], [refs[1]!, 50]]), factor, new Map(), 'i1');
    expect(after).toEqual(refs[1]);
    const next = trip({ from: after, to: { dockId: 'd2' } });
    d.enqueue(next, plan(next));
    const [running, second] = d.tick(2).active;
    expect(running!.trip.from).toEqual(refs[0]);
    expect(second!.trip.from).toEqual(refs[1]);
  });
});
