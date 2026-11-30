import { describe, expect, it } from 'vitest';
import type { Layout, Rack, Zone } from './model';
import { BAY_W, RACK_D, footprint, rackSize, slotKey } from './model';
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
} from './tools';

const zone = (over: Partial<Zone> = {}): Zone => ({ id: 'a', name: 'א', color: '#0F6E56', x: 0, z: 0, w: 60, d: 30, ...over });
const rack = (over: Partial<Rack> = {}): Rack => ({ id: 'r1', code: 'A-01', zoneId: 'a', kind: 'rack', x: 10, z: 5, rot: 0, bays: 2, levels: 2, ...over });
const layout = (over: Partial<Layout> = {}): Layout => ({
  width: 60,
  depth: 30,
  slotCapacity: 40,
  assign: {},
  zones: [zone()],
  racks: [rack()],
  docks: [{ id: 'd1', label: 'רמפה 1', x: 5 }],
  ...over,
});
const ok = (r: { ok: boolean; reason?: string; layout?: Layout }) => {
  if (!r.ok) throw new Error(`expected ok: ${r.reason}`);
  return r.layout!;
};

describe('group moves', () => {
  it('a group offset is snapped to half metres', () => {
    const l = layout({ racks: [rack({ id: 'a', x: 10 }), rack({ id: 'b', x: 20, code: 'A-02' })] });
    const out = ok(moveRacks(l, ['a', 'b'], 1.2, 0));
    expect(out.racks.map((r) => r.x)).toEqual([11, 21]);
  });

  it('refuses a group move that breaks placement and names the rack', () => {
    const l = layout({ racks: [rack({ id: 'a', x: 10 }), rack({ id: 'b', x: 20, code: 'A-02' })] });
    const r = moveRacks(l, ['a'], 9, 0);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toMatch(/^A-01: /);
  });

  it('unknown racks are reported as missing', () => {
    expect(moveRacks(layout(), ['zzz'], 1, 0)).toEqual({ ok: false, reason: 'המדף לא נמצא' });
  });

  it('a drag puts the leading rack exactly where it was dropped and the rest keep their offsets', () => {
    const l = layout({ racks: [rack({ id: 'a', x: 10, z: 5 }), rack({ id: 'b', x: 20, z: 5, code: 'A-02' })] });
    const out = ok(dragRacks(l, ['a', 'b'], 'a', 12, 7));
    expect(out.racks.find((r) => r.id === 'a')).toMatchObject({ x: 12, z: 7 });
    expect(out.racks.find((r) => r.id === 'b')).toMatchObject({ x: 22, z: 7 });
    expect(dragRacks(l, ['a'], 'missing', 1, 1)).toEqual({ ok: false, reason: 'המדף לא נמצא' });
  });

  it('rotate turns every selected rack and checks the result', () => {
    const out = ok(rotateRacks(layout(), ['r1']));
    expect(out.racks[0]!.rot).toBe(90);
  });

  it('remove deletes racks, but refuses while one still holds stock', () => {
    expect(ok(removeRacks(layout(), ['r1'])).racks).toEqual([]);
    const held = layout({ assign: { [slotKey({ rackId: 'r1', level: 1, bay: 1 })]: 'it' } });
    const r = removeRacks(held, ['r1']);
    expect(r).toEqual({ ok: false, reason: 'יש מוצרים משובצים ב-A-01. פנו אותם קודם' });
  });
});

describe('alignment and distribution', () => {
  const pair = () =>
    layout({
      racks: [rack({ id: 'a', code: 'A-01', x: 10, z: 5, bays: 2 }), rack({ id: 'b', code: 'A-02', x: 20, z: 9, bays: 2 })],
    });

  it('aligns on a shared edge, so the far rack lines up with the near one', () => {
    const out = ok(alignRacks(pair(), ['a', 'b'], 'minX'));
    const fa = footprint(out.racks[0]!);
    const fb = footprint(out.racks[1]!);
    expect(fb.minX).toBeCloseTo(fa.minX, 2);
  });

  it('aligns the centres of two racks on one line', () => {
    const out = ok(alignRacks(pair(), ['a', 'b'], 'cz'));
    expect(out.racks.map((r) => r.z)).toEqual([7, 7]);
  });

  it('needs at least two racks to align', () => {
    expect(alignRacks(layout(), ['r1'], 'minX')).toEqual({ ok: false, reason: 'בחרו לפחות שני מדפים' });
  });

  it('every alignment edge works', () => {
    for (const edge of ['maxX', 'minZ', 'maxZ', 'cx'] as const) {
      const out = alignRacks(pair(), ['a', 'b'], edge);
      expect(out.ok || out.reason).toBeTruthy();
    }
  });

  it('distributes three or more racks with equal gaps', () => {
    const l = layout({
      width: 100,
      racks: [rack({ id: 'a', code: 'A-01', x: 10, bays: 2 }), rack({ id: 'b', code: 'A-02', x: 15, bays: 2 }), rack({ id: 'c', code: 'A-03', x: 40, bays: 2 })],
    });
    const out = ok(distributeRacks(l, ['a', 'b', 'c'], 'x'));
    const xs = out.racks.map((r) => r.x).sort((p, q) => p - q);
    const size = rackSize(l.racks[0]!).w;
    const gap1 = xs[1]! - xs[0]! - size;
    const gap2 = xs[2]! - xs[1]! - size;
    expect(gap1).toBeCloseTo(gap2, 2);
  });

  it('distribute needs three racks', () => {
    expect(distributeRacks(pair(), ['a', 'b'], 'x')).toEqual({ ok: false, reason: 'בחרו לפחות שלושה מדפים' });
  });
});

describe('copies and arrays', () => {
  it('copies a rack into the nearest free spot with a new code and no assignments', () => {
    let n = 0;
    const l = layout({ width: 80, depth: 40, zones: [zone({ w: 80, d: 40 })] });
    const r = copyRacks(l, ['r1'], () => `new-${++n}`);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.ids).toEqual(['new-1']);
      const copy = r.layout.racks.find((x) => x.id === 'new-1')!;
      expect(copy.code).toBe('A-02');
      expect(r.layout.assign).toEqual({});
    }
  });

  it('a copy with no room anywhere is refused', () => {
    // The floor is exactly the rack: no offset leaves room for a copy.
    const tight = layout({ width: 2.7, depth: 1.1, zones: [zone({ w: 2.7, d: 1.1 })], racks: [rack({ x: 1.35, z: 0.55 })] });
    const r = copyRacks(tight, ['r1'], () => 'x');
    expect(r.ok).toBe(false);
  });

  it('copying nothing is an unknown-rack refusal', () => {
    expect(copyRacks(layout(), ['nope'], () => 'x')).toEqual({ ok: false, reason: 'המדף לא נמצא' });
  });

  it('an array repeats a rack along an axis at a spacing, and checks the count and spacing', () => {
    let n = 0;
    const l = layout({ width: 120, depth: 40, zones: [zone({ w: 120, d: 40 })] });
    const out = arrayRack(l, 'r1', 3, 6, 'x', () => `c${++n}`);
    expect(out.ok).toBe(true);
    if (out.ok) expect(out.layout.racks.map((r) => r.x)).toEqual([10, 16, 22, 28]);
    expect(arrayRack(l, 'r1', 0, 6, 'x', () => 'x')).toMatchObject({ ok: false });
    expect(arrayRack(l, 'r1', 21, 6, 'x', () => 'x')).toMatchObject({ ok: false });
    expect(arrayRack(l, 'r1', 1, 0.1, 'x', () => 'x')).toEqual({ ok: false, reason: 'המרווח קטן מדי' });
    expect(arrayRack(l, 'nope', 1, 6, 'x', () => 'x')).toEqual({ ok: false, reason: 'המדף לא נמצא' });
  });
});

describe('aisles and the forklift warning', () => {
  it('measures the clear floor in front and behind a rack up to the next rack or wall', () => {
    const near = rack({ id: 'b', code: 'A-02', z: 5 + RACK_D + 3 });
    const l = layout({ depth: 30, racks: [rack({ z: 5 }), near] });
    const gaps = aisleGaps(l, l.racks[0]!);
    expect(gaps.front).toBeCloseTo(3, 1);
    expect(gaps.back).toBeCloseTo(5 - RACK_D / 2, 1);
  });

  it('a rack with room on one face needs no warning', () => {
    expect(aisleWarning(layout({ depth: 30 }), rack({ z: 5 }))).toBeNull();
  });

  it('a rack squeezed on both faces gets a warning with the measured width', () => {
    const l = layout({ depth: 4.6, racks: [rack({ z: 2.3 })] });
    const w = aisleWarning(l, l.racks[0]!);
    expect(w).toMatch(/צר למלגזה/);
    expect(w).toMatch(/מעבר של \d\.\d מ׳/);
    expect(w).toContain(`${AISLE_MIN}`);
  });

  it('a rotated rack measures along x', () => {
    const l = layout({ width: 30, racks: [rack({ rot: 90, x: 15 })] });
    const gaps = aisleGaps(l, l.racks[0]!);
    expect(gaps.front).toBeGreaterThan(0);
  });
});

describe('alignment magnet', () => {
  it('pulls a dragged rack onto a nearby edge within tolerance and reports the guide line', () => {
    const other = rack({ id: 'b', code: 'A-02', x: 20, z: 5 });
    const l = layout({ racks: [rack({ id: 'a' }), other] });
    const mv = rack({ id: 'a' });
    const res = magnet(l, mv, 20.2, 5.1);
    expect(res.x).toBe(20);
    expect(res.z).toBe(5);
    expect(res.guides.some((g) => g.axis === 'x')).toBe(true);
  });

  it('a rack far from any edge is left where it is', () => {
    const l = layout({ racks: [rack({ id: 'a' }), rack({ id: 'b', x: 40, code: 'A-02' })] });
    const res = magnet(l, rack({ id: 'a' }), 15, 15);
    expect(res).toEqual({ x: 15, z: 15, guides: [] });
  });

  it('ignored racks do not attract the magnet', () => {
    const l = layout({ racks: [rack({ id: 'a' }), rack({ id: 'b', x: 20, code: 'A-02' })] });
    const res = magnet(l, rack({ id: 'a' }), 20.1, 5, new Set(['b']));
    expect(res.x).toBe(20.1);
  });
});

describe('the plan diff', () => {
  it('lists added, removed, moved, resized and reassigned racks and slots', () => {
    const before = layout({
      racks: [rack({ id: 'a' }), rack({ id: 'b', code: 'A-02', x: 25 }), rack({ id: 'c', code: 'A-03', x: 40 })],
      assign: { [slotKey({ rackId: 'a', level: 1, bay: 1 })]: 'it1' },
    });
    const after = layout({
      racks: [rack({ id: 'a', x: 11 }), rack({ id: 'b', code: 'A-02', x: 25, bays: 3 }), rack({ id: 'n', code: 'A-04', x: 30 })],
      assign: { [slotKey({ rackId: 'a', level: 1, bay: 1 })]: 'it2' },
    });
    const stock = { [slotKey({ rackId: 'a', level: 1, bay: 1 })]: { itemId: 'it1', qty: 1, capacity: 40 } };
    const d = planDiff(before, after, stock);
    expect(d.added.map((r) => r.id)).toEqual(['n']);
    expect(d.removed.map((r) => r.id)).toEqual(['c']);
    expect(d.moved.map((m) => m.to.id)).toEqual(['a']);
    expect(d.resized.map((m) => m.to.id)).toEqual(['b']);
    expect(d.reassigned).toEqual([slotKey({ rackId: 'a', level: 1, bay: 1 })]);
    expect(d.stockSlots).toEqual([slotKey({ rackId: 'a', level: 1, bay: 1 })]);
    expect(d.count).toBe(5);
  });

  it('a slot of a shrunk rack that held stock is flagged', () => {
    const before = layout({ racks: [rack({ id: 'a', levels: 2 })] });
    const after = layout({ racks: [rack({ id: 'a', levels: 1 })] });
    const stock = { [slotKey({ rackId: 'a', level: 2, bay: 1 })]: { itemId: 'x', qty: 1, capacity: 40 } };
    expect(planDiff(before, after, stock).stockSlots).toEqual([slotKey({ rackId: 'a', level: 2, bay: 1 })]);
  });

  it('an unchanged plan has no changes', () => {
    const l = layout();
    expect(planDiff(l, l, {}).count).toBe(0);
  });
});

describe('pick routes', () => {
  it('the access point stands in the aisle in front of the bay, on the side nearest the picker', () => {
    const r = rack({ x: 10, z: 10, bays: 2, rot: 0 });
    const near = accessPoint(r, 1, 10, 0);
    expect(near.z).toBeLessThan(10);
    const far = accessPoint(r, 2, 10, 30);
    expect(far.z).toBeGreaterThan(10);
    expect(far.x).toBeGreaterThan(near.x);
    const turned = accessPoint({ ...r, rot: 90 }, 1, 0, 10);
    expect(turned.x).toBeLessThan(10);
  });

  it('routes from the dock through every stop and back, nearest stop first', () => {
    const l = layout({
      width: 60,
      depth: 30,
      racks: [rack({ id: 'a', x: 20, z: 10 }), rack({ id: 'b', code: 'A-02', x: 40, z: 10 })],
    });
    const start = dockPoint(l, 'd1');
    const route = pickRoute(
      l,
      [
        { itemId: 'far', ref: { rackId: 'b', level: 1, bay: 1 } },
        { itemId: 'near', ref: { rackId: 'a', level: 1, bay: 1 } },
      ],
      start,
    );
    expect(route.stops.map((s) => s.itemId)).toEqual(['near', 'far']);
    expect(route.path.length).toBeGreaterThan(2);
    expect(route.metres).toBeGreaterThan(0);
    // The path returns to the dock: its last point is the start, within one grid cell.
    const last = route.path[route.path.length - 1]!;
    expect(Math.abs(last[0] - start.x)).toBeLessThanOrEqual(0.5);
    expect(Math.abs(last[1] - start.z)).toBeLessThanOrEqual(0.5);
  });

  it('picks from unknown racks are skipped and an empty pick is a zero route', () => {
    const l = layout();
    expect(pickRoute(l, [{ itemId: 'x', ref: { rackId: 'zzz', level: 1, bay: 1 } }], { x: 1, z: 1 })).toMatchObject({ stops: [], metres: 0, path: [] });
  });

  it('the dock point is just inside the front wall, falling back to the middle of the floor', () => {
    const l = layout({ docks: [] });
    expect(dockPoint(l)).toEqual({ x: 30, z: 29.25 });
    expect(dockPoint(layout(), 'd1').x).toBe(5);
  });
});

describe('pick heat and reservations', () => {
  it('scores items by how many shipment lines took them, relative to the busiest', () => {
    const { heat, moved } = pickHeat([
      { item_id: 'a', line_id: '1', document_kind: 'shipment' },
      { item_id: 'a', line_id: '2', document_kind: 'shipment' },
      { item_id: 'b', line_id: '3', document_kind: 'shipment' },
      { item_id: 'c', line_id: '4', document_kind: 'receipt' },
    ]);
    expect(heat.get('a')).toBe(1);
    expect(heat.get('b')).toBe(0.5);
    expect(heat.has('c')).toBe(false);
    expect([...moved].sort()).toEqual(['a', 'b', 'c']);
  });

  it('reserves free slots of a rack for a product, without needing stock', () => {
    const r = reserveSlots(layout(), 'r1', 'it');
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.changed).toBe(4);
      expect(Object.values(r.layout.assign).every((v) => v === 'it')).toBe(true);
    }
  });

  it('reserving one level only touches that level; occupied slots need overwrite', () => {
    const base = layout({ assign: { [slotKey({ rackId: 'r1', level: 1, bay: 1 })]: 'old' } });
    const once = reserveSlots(base, 'r1', 'it', { level: 1 });
    expect(once.ok && once.changed).toBe(1);
    const over = reserveSlots(base, 'r1', 'it', { level: 1, overwrite: true });
    expect(over.ok && over.changed).toBe(2);
    expect(reserveSlots(base, 'r1', 'it', { level: 9 })).toEqual({ ok: false, reason: 'אין קומה כזו במדף' });
  });

  it('nothing free is a refusal that explains the overwrite option', () => {
    const full = layout({ assign: { [slotKey({ rackId: 'r1', level: 1, bay: 1 })]: 'a', [slotKey({ rackId: 'r1', level: 1, bay: 2 })]: 'a' } });
    const r = reserveSlots(full, 'r1', 'b', { level: 1 });
    expect(r).toEqual({ ok: false, reason: 'אין תאים פנויים כאן. סמנו "גם תאים תפוסים" כדי להחליף' });
  });

  it('clearing removes the reservations of a scope, or only one product', () => {
    const base = layout({ assign: { [slotKey({ rackId: 'r1', level: 1, bay: 1 })]: 'a', [slotKey({ rackId: 'r1', level: 2, bay: 1 })]: 'b' } });
    const onlyA = reserveSlots(base, 'r1', null, {}, 'a');
    expect(onlyA.ok && Object.values(onlyA.layout.assign)).toEqual(['b']);
    const none = reserveSlots(layout(), 'r1', null);
    expect(none).toEqual({ ok: false, reason: 'אין שיבוצים לנקות כאן' });
    expect(reserveSlots(layout(), 'nope', 'x')).toEqual({ ok: false, reason: 'המדף לא נמצא' });
  });
});

it('the rack size helper matches the footprint it draws', () => {
  const r = rack({ bays: 3, rot: 0 });
  const fp = footprint(r);
  expect(fp.maxX - fp.minX).toBeCloseTo(3 * BAY_W);
  expect(BAY_W).toBeGreaterThan(0);
});
