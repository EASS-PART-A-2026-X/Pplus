import { expect, test } from '@playwright/test';
import {
  BAY_W,
  RACK_D,
  addRack,
  assignSlot,
  autoPlace,
  distribute,
  fillOf,
  footprint,
  matchItems,
  moveRack,
  parseSlotKey,
  placementProblem,
  placements,
  prune,
  removeRack,
  resizeRack,
  rotateRack,
  slotCode,
  slotKey,
  slotsOfItem,
  snap,
  type Item,
  type Layout,
  type Rack,
} from '@/features/warehouse/model';
import { defaultLayout } from '@/features/warehouse/template';

const rack = (p: Partial<Rack> & Pick<Rack, 'id' | 'x' | 'z'>): Rack => ({
  code: p.id.toUpperCase(),
  zoneId: 'a',
  kind: 'rack',
  rot: 0,
  bays: 2,
  levels: 2,
  ...p,
});

const layout = (racks: Rack[], assign: Record<string, string> = {}): Layout => ({
  width: 20,
  depth: 10,
  slotCapacity: 40,
  zones: [
    { id: 'a', name: 'A', color: '#000', x: 0, z: 0, w: 10, d: 10 },
    { id: 'b', name: 'B', color: '#111', x: 10, z: 0, w: 10, d: 10 },
  ],
  racks,
  docks: [],
  assign,
});

const item = (id: string, onHand: number, low = false): Item => ({ id, sku: id.toUpperCase(), name: `מוצר ${id}`, unit: 'carton', onHand, low });

const ok = (r: ReturnType<typeof moveRack>) => {
  if (!r.ok) throw new Error(r.reason);
  return r.layout;
};

test.describe('keys and geometry', () => {
  test('slot keys round-trip and codes are padded', () => {
    const ref = { rackId: 'a-01', level: 2, bay: 3 };
    expect(parseSlotKey(slotKey(ref))).toEqual(ref);
    expect(parseSlotKey('nonsense')).toBeNull();
    expect(slotCode({ code: 'A-01' }, 2, 3)).toBe('A-01-2-03');
  });

  test('a rotated rack swaps its footprint', () => {
    const flat = footprint({ x: 5, z: 5, bays: 4, rot: 0 });
    const turned = footprint({ x: 5, z: 5, bays: 4, rot: 90 });
    expect(flat.maxX - flat.minX).toBeCloseTo(4 * BAY_W);
    expect(flat.maxZ - flat.minZ).toBeCloseTo(RACK_D);
    expect(turned.maxX - turned.minX).toBeCloseTo(RACK_D);
    expect(turned.maxZ - turned.minZ).toBeCloseTo(4 * BAY_W);
  });

  test('snap rounds to the half-metre grid', () => {
    expect(snap(3.26)).toBe(3.5);
    expect(snap(3.24)).toBe(3);
  });

  test('the starting template is itself a valid floor', () => {
    const l = defaultLayout();
    for (const r of l.racks) expect(placementProblem(l, r), r.code).toBeNull();
  });
});

test.describe('moving racks', () => {
  const l = layout([rack({ id: 'r1', x: 3, z: 3 }), rack({ id: 'r2', x: 3, z: 6 })]);

  test('a move snaps and re-homes the rack to the zone under its centre', () => {
    const next = ok(moveRack(l, 'r1', 14.2, 3.1));
    const r = next.racks.find((x) => x.id === 'r1')!;
    expect([r.x, r.z, r.zoneId]).toEqual([14, 3, 'b']);
    expect(l.racks[0]!.x).toBe(3); // the input layout is untouched
  });

  test('refuses to leave the floor or crowd another rack', () => {
    expect(moveRack(l, 'r1', 0.5, 3)).toMatchObject({ ok: false, reason: 'מחוץ לקירות המחסן' });
    const crowd = moveRack(l, 'r1', 3, 5.5);
    expect(crowd.ok).toBe(false);
    expect(!crowd.ok && crowd.reason).toContain('R2');
  });

  test('rotation is refused where the turned rack would not fit', () => {
    const tight = layout([rack({ id: 'r1', x: 3, z: 0.6, bays: 6 })]);
    expect(rotateRack(tight, 'r1').ok).toBe(false);
    expect(ok(rotateRack(l, 'r1')).racks[0]!.rot).toBe(90);
  });
});

test.describe('resizing and removing', () => {
  const l = layout([rack({ id: 'r1', x: 3, z: 3 })], { 'r1/2/2': 'i1' });

  test('a rack cannot shrink away from, or be removed with, an assigned slot', () => {
    expect(resizeRack(l, 'r1', 1, 2).ok).toBe(false);
    expect(resizeRack(l, 'r1', 2, 1).ok).toBe(false);
    expect(removeRack(l, 'r1').ok).toBe(false);
    expect(ok(resizeRack(l, 'r1', 3, 3)).racks[0]).toMatchObject({ bays: 3, levels: 3 });
  });

  test('an emptied rack can be removed; limits are enforced', () => {
    const cleared = ok(assignSlot(l, { rackId: 'r1', level: 2, bay: 2 }, null));
    expect(ok(removeRack(cleared, 'r1')).racks).toHaveLength(0);
    expect(resizeRack(cleared, 'r1', 0, 2).ok).toBe(false);
    expect(resizeRack(cleared, 'r1', 2, 99).ok).toBe(false);
  });

  test('a new rack lands in free space in its zone with the next code', () => {
    const next = ok(addRack(l, 'a', 'rack', 'new'));
    const added = next.racks.find((r) => r.id === 'new')!;
    expect(added.code).toBe('R1-01'); // prefix follows the zone's existing racks
    expect(placementProblem(next, added)).toBeNull();
    expect(addRack(l, 'nope', 'rack', 'x').ok).toBe(false);
  });
});

test.describe('assignment and stock', () => {
  const base = layout([rack({ id: 'r1', x: 3, z: 3 }), rack({ id: 'r2', x: 3, z: 6 })]);

  test('assigning needs a real slot', () => {
    expect(assignSlot(base, { rackId: 'r1', level: 9, bay: 1 }, 'i1').ok).toBe(false);
    expect(ok(assignSlot(base, { rackId: 'r1', level: 1, bay: 1 }, 'i1')).assign).toEqual({ 'r1/1/1': 'i1' });
  });

  test('on-hand pours into the item’s slots in order and always adds up', () => {
    const l = { ...base, assign: { 'r1/1/1': 'i1', 'r1/1/2': 'i1', 'r2/1/1': 'i1', 'r1/2/1': 'i2' } };
    const stock = distribute(l, [item('i1', 100), item('i2', 0)]);
    expect(stock['r1/1/1']!.qty).toBe(40);
    expect(stock['r1/1/2']!.qty).toBe(40);
    expect(stock['r2/1/1']!.qty).toBe(20);
    expect(stock['r1/2/1']).toBeUndefined(); // assigned, but the item ran dry
    expect(fillOf(l, stock, l.racks)).toMatchObject({ slots: 8, assigned: 4, occupied: 3 });
  });

  test('stock beyond the slots’ capacity stays on the last slot and is reported', () => {
    const l = { ...base, assign: { 'r1/1/1': 'i1', 'r1/1/2': 'i1' } };
    const items = [item('i1', 130), item('i2', 5), item('i3', 0)];
    const stock = distribute(l, items);
    expect(stock['r1/1/1']!.qty + stock['r1/1/2']!.qty).toBe(130);
    expect(stock['r1/1/2']!.qty).toBe(90);
    const [p1, p2, p3] = placements(l, items);
    expect(p1).toMatchObject({ overflow: 50, unplaced: false });
    expect(p2).toMatchObject({ unplaced: true });
    expect(p3).toMatchObject({ unplaced: false }); // nothing in stock: nothing to place
  });

  test('auto-place gives each unplaced item enough contiguous slots and skips placed ones', () => {
    const l = { ...base, assign: { 'r1/1/1': 'i0' } };
    const r = autoPlace(l, [item('i0', 10), item('b', 70), item('a', 5), item('z', 0)]);
    expect(r.placed).toBe(2);
    expect(r.left).toBe(0);
    expect(slotsOfItem(r.layout, 'a').map(slotKey)).toEqual(['r1/1/2']);
    expect(slotsOfItem(r.layout, 'b').map(slotKey)).toEqual(['r1/2/1', 'r1/2/2']);
    expect(slotsOfItem(r.layout, 'z')).toEqual([]);
  });

  test('auto-place reports what did not fit and leaves it unplaced', () => {
    const one = layout([rack({ id: 'r1', x: 3, z: 3, bays: 1, levels: 1 })]);
    const r = autoPlace(one, [item('a', 30), item('b', 500)]);
    expect([r.placed, r.left]).toEqual([1, 1]);
    expect(slotsOfItem(r.layout, 'b')).toEqual([]);
  });

  test('prune drops assignments to vanished slots and items, and is a no-op otherwise', () => {
    const l = { ...base, assign: { 'r1/1/1': 'i1', 'r1/9/9': 'i1', 'gone/1/1': 'i1', 'r1/1/2': 'deleted' } };
    expect(prune(l, new Set(['i1'])).assign).toEqual({ 'r1/1/1': 'i1' });
    const clean = { ...base, assign: { 'r1/1/1': 'i1' } };
    expect(prune(clean, new Set(['i1']))).toBe(clean);
  });

  test('search matches name or sku, case-insensitively', () => {
    const items = [item('bag-75', 1), item('roll', 1)];
    expect(matchItems(items, 'BAG').map((i) => i.id)).toEqual(['bag-75']);
    expect(matchItems(items, 'מוצר roll').map((i) => i.id)).toEqual(['roll']);
    expect(matchItems(items, '  ')).toEqual([]);
  });
});
