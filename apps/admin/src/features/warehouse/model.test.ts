import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  addRack,
  assignSlot,
  assignedBeyond,
  autoPlace,
  BAY_W,
  boxesOverlap,
  DEFAULT_CAPACITY,
  distribute,
  fillOf,
  findRack,
  fixtureBox,
  footprint,
  insideFloor,
  placementProblem,
  placements,
  parseSlotKey,
  matchItems,
  moveRack,
  nextCode,
  loadLayout,
  maxLevels,
  prune,
  rackSize,
  removeRack,
  resizeRack,
  rotateRack,
  saveLayout,
  slotCode,
  slotKey,
  slotsOf,
  slotsOfItem,
  snap,
  solidFixtures,
  zoneAt,
  type Item,
  type Layout,
  type Rack,
  type Zone,
} from './model';
import { defaultLayout } from './template';

const zone = (over: Partial<Zone> = {}): Zone => ({ id: 'a', name: 'א', color: '#0F6E56', x: 0, z: 0, w: 20, d: 10, ...over });
const rack = (over: Partial<Rack> = {}): Rack => ({ id: 'r1', code: 'A-01', zoneId: 'a', kind: 'rack', x: 5, z: 3, rot: 0, bays: 3, levels: 2, ...over });

function layout(over: Partial<Layout> = {}): Layout {
  return {
    width: 20,
    depth: 10,
    zones: [zone()],
    racks: [rack()],
    docks: [{ id: 'd1', label: 'רמפה 1', x: 5 }],
    assign: {},
    slotCapacity: 40,
    ...over,
  };
}

const item = (over: Partial<Item> & { id: string }): Item => ({ sku: `S-${over.id}`, name: 'מוצר', unit: 'carton', onHand: 0, low: false, ...over });

beforeEach(() => localStorage.clear());

describe('geometry', () => {
  it('a rack is bays × the pallet width long and one rack deep, turned by its rotation', () => {
    expect(rackSize({ bays: 3, rot: 0 })).toEqual({ w: 3 * BAY_W, d: 1.1 });
    expect(rackSize({ bays: 3, rot: 90 })).toEqual({ w: 1.1, d: 3 * BAY_W });
  });

  it('footprint is centred on the rack position', () => {
    const fp = footprint(rack({ x: 10, z: 5, bays: 2 }));
    expect(fp.minX).toBeCloseTo(10 - BAY_W);
    expect(fp.maxX).toBeCloseTo(10 + BAY_W);
    expect(fp.minZ).toBeCloseTo(5 - 0.55);
  });

  it('snap rounds to the grid', () => {
    expect(snap(1.26)).toBe(1.5);
    expect(snap(1.2, 1)).toBe(1);
  });

  it('boxes overlap only when they are closer than the walkway gap', () => {
    const a = { minX: 0, maxX: 1, minZ: 0, maxZ: 1 };
    expect(boxesOverlap(a, { minX: 1.1, maxX: 2, minZ: 0, maxZ: 1 })).toBe(true);
    expect(boxesOverlap(a, { minX: 1.3, maxX: 2, minZ: 0, maxZ: 1 })).toBe(false);
    expect(boxesOverlap(a, { minX: 1.3, maxX: 2, minZ: 0, maxZ: 1 }, 0)).toBe(false);
  });

  it('the floor test requires the whole box inside the walls', () => {
    expect(insideFloor({ width: 10, depth: 10 }, { minX: 0, maxX: 10, minZ: 0, maxZ: 10 })).toBe(true);
    expect(insideFloor({ width: 10, depth: 10 }, { minX: -0.1, maxX: 5, minZ: 0, maxZ: 5 })).toBe(false);
  });

  it('a fixture box turns with its rotation', () => {
    const f = { kind: 'office' as const, x: 10, z: 10, rot: 0 as const };
    const flat = fixtureBox(f);
    const turned = fixtureBox({ ...f, rot: 90 });
    expect(flat.maxX - flat.minX).toBe(4);
    expect(turned.maxX - turned.minX).toBe(3);
  });

  it('solidFixtures leaves out walk-through markers', () => {
    const l = layout({ fixtures: [{ id: 'f1', kind: 'sign', x: 1, z: 1, rot: 0 }, { id: 'f2', kind: 'office', x: 5, z: 5, rot: 0 }] });
    expect(solidFixtures(l).map((f) => f.id)).toEqual(['f2']);
  });
});

describe('placement', () => {
  it('a rack must stay inside the floor', () => {
    expect(placementProblem(layout(), rack({ x: 0.5 }))).toBe('מחוץ לקירות המחסן');
  });

  it('a rack too close to another asks for an aisle', () => {
    const other = rack({ id: 'r2', code: 'A-02', x: 5 + 3 * BAY_W + 0.1 });
    expect(placementProblem(layout({ racks: [rack(), other] }), rack())).toMatch(/צמוד מדי ל-A-02/);
  });

  it('a rack on furniture or a pillar is refused', () => {
    const l = layout({ racks: [], fixtures: [{ id: 'p', kind: 'pillar', x: 5, z: 3, rot: 0 }] });
    expect(placementProblem(l, rack())).toMatch(/ריהוט או עמוד/);
  });

  it('a rack with room is placed; the rack itself is not its own obstacle', () => {
    expect(placementProblem(layout(), rack())).toBeNull();
  });

  it('zoneAt finds the zone under a point, or none', () => {
    const l = layout({ zones: [zone({ id: 'a' }), zone({ id: 'b', x: 25 })] });
    expect(zoneAt(l, 5, 5)?.id).toBe('a');
    expect(zoneAt(l, 26, 5)?.id).toBe('b');
    expect(zoneAt(l, 100, 100)).toBeUndefined();
  });
});

describe('slots', () => {
  it('slots run bottom level first, bay 1 first', () => {
    const s = slotsOf(rack({ levels: 2, bays: 2 })).map((x) => `${x.level}-${x.bay}`);
    expect(s).toEqual(['1-1', '1-2', '2-1', '2-2']);
  });

  it('keys round-trip, and codes are zero-padded in the bay', () => {
    const ref = { rackId: 'r1', level: 2, bay: 3 };
    expect(parseSlotKey(slotKey(ref))).toEqual(ref);
    expect(slotCode({ code: 'A-01' }, 2, 3)).toBe('A-01-2-03');
    expect(parseSlotKey('r1/x/1')).toBeNull();
    expect(parseSlotKey('/1/1')).toBeNull();
  });

  it('slotsOfItem gives the item its slots in rack then level then bay order', () => {
    const r1 = rack({ id: 'r1', bays: 2, levels: 1 });
    const r2 = rack({ id: 'r2', code: 'A-02', x: 15, bays: 2, levels: 1 });
    const l = layout({ racks: [r1, r2], assign: { [slotKey({ rackId: 'r2', level: 1, bay: 1 })]: 'it', [slotKey({ rackId: 'r1', level: 1, bay: 2 })]: 'it' } });
    expect(slotsOfItem(l, 'it').map((s) => s.rackId + s.bay)).toEqual(['r12', 'r21']);
  });

  it('distribute pours stock into slots in order, a full slot at a time, the remainder on the last', () => {
    const r1 = rack({ id: 'r1', bays: 3, levels: 1 });
    const l = layout({
      racks: [r1],
      slotCapacity: 10,
      assign: {
        [slotKey({ rackId: 'r1', level: 1, bay: 1 })]: 'it',
        [slotKey({ rackId: 'r1', level: 1, bay: 2 })]: 'it',
        [slotKey({ rackId: 'r1', level: 1, bay: 3 })]: 'it',
      },
    });
    const out = distribute(l, [item({ id: 'it', onHand: 25 })]);
    expect(out[slotKey({ rackId: 'r1', level: 1, bay: 1 })]!.qty).toBe(10);
    expect(out[slotKey({ rackId: 'r1', level: 1, bay: 2 })]!.qty).toBe(10);
    expect(out[slotKey({ rackId: 'r1', level: 1, bay: 3 })]!.qty).toBe(5);
  });

  it('the last slot takes whatever does not fit, so totals always add up', () => {
    const r1 = rack({ id: 'r1', bays: 1, levels: 1 });
    const l = layout({ racks: [r1], slotCapacity: 10, assign: { [slotKey({ rackId: 'r1', level: 1, bay: 1 })]: 'it' } });
    expect(distribute(l, [item({ id: 'it', onHand: 35 })])[slotKey({ rackId: 'r1', level: 1, bay: 1 })]!.qty).toBe(35);
  });

  it('an item with no stock or no slot has no per-slot figures', () => {
    expect(distribute(layout(), [item({ id: 'it', onHand: 0 })])).toEqual({});
    expect(distribute(layout(), [item({ id: 'it', onHand: 5 })])).toEqual({});
  });

  it('placements flag stock that has no slot, and stock beyond the slots', () => {
    const l = layout({ slotCapacity: 10, assign: { [slotKey({ rackId: 'r1', level: 1, bay: 1 })]: 'a' } });
    const [a, b] = placements(l, [item({ id: 'a', onHand: 25 }), item({ id: 'b', onHand: 3 })]);
    expect(a).toMatchObject({ unplaced: false, overflow: 15 });
    expect(b).toMatchObject({ unplaced: true, overflow: 0 });
  });

  it('fillOf counts slots, assigned ones and occupied ones', () => {
    const r1 = rack({ id: 'r1', bays: 2, levels: 1 });
    const l = layout({ racks: [r1], assign: { [slotKey({ rackId: 'r1', level: 1, bay: 1 })]: 'x' } });
    const stock = { [slotKey({ rackId: 'r1', level: 1, bay: 1 })]: { itemId: 'x', qty: 1, capacity: 10 } };
    expect(fillOf(l, stock, [r1])).toEqual({ slots: 2, assigned: 1, occupied: 1, ratio: 0.5 });
    expect(fillOf(l, {}, [])).toEqual({ slots: 0, assigned: 0, occupied: 0, ratio: 0 });
  });
});

describe('item search', () => {
  it('matches the name or SKU, ignoring case, and nothing for a blank query', () => {
    const items = [item({ id: 'a', name: 'Cup Large', sku: 'CUP-L' }), item({ id: 'b', name: 'Bag', sku: 'BAG-1' })];
    expect(matchItems(items, 'cup').map((i) => i.id)).toEqual(['a']);
    expect(matchItems(items, 'bag-1').map((i) => i.id)).toEqual(['b']);
    expect(matchItems(items, '   ')).toEqual([]);
  });

  it('needs every word, in any order and with any spacing', () => {
    const items = [item({ id: 'a', name: 'שקית אשפה 50×60 ס״מ', sku: 'BAG-50x60-20-LD' }), item({ id: 'b', name: 'שקית אשפה 75×90 ס״מ', sku: 'BAG-75x90-28-LD' })];
    expect(matchItems(items, 'BAG 50').map((i) => i.id)).toEqual(['a']);
    expect(matchItems(items, '50  שקית').map((i) => i.id)).toEqual(['a']);
    expect(matchItems(items, 'שקית אשפה 99')).toEqual([]);
  });

  it('treats ASCII, gershayim and curly quotes as the same character', () => {
    const items = [item({ id: 'a', name: 'גליל ניילון 200×100 ס"מ' }), item({ id: 'b', name: 'שקית 50×60 ס״מ' })];
    expect(matchItems(items, 'ס״מ').map((i) => i.id)).toEqual(['a', 'b']);
    expect(matchItems(items, 'ס"מ').map((i) => i.id)).toEqual(['a', 'b']);
    expect(matchItems(items, 'ס”מ').map((i) => i.id)).toEqual(['a', 'b']);
  });
});

describe('edits', () => {
  it('moveRack snaps to the grid and reassigns the zone under its centre', () => {
    const l = layout({ zones: [zone({ id: 'a', w: 10 }), zone({ id: 'b', x: 10, w: 10 })] });
    const r = moveRack(l, 'r1', 12.3, 3);
    expect(r.ok).toBe(true);
    if (r.ok) expect(findRack(r.layout, 'r1')).toMatchObject({ x: 12.5, zoneId: 'b' });
  });

  it('moveRack refuses a move that breaks placement, and an unknown rack', () => {
    expect(moveRack(layout(), 'r1', 0, 0).ok).toBe(false);
    expect(moveRack(layout(), 'nope', 1, 1)).toEqual({ ok: false, reason: 'המדף לא נמצא' });
  });

  it('rotateRack turns a rack between 0 and 90 and reports a refused turn', () => {
    const r = rotateRack(layout(), 'r1');
    expect(r.ok && findRack(r.layout, 'r1')?.rot).toBe(90);
    expect(rotateRack(layout(), 'nope').ok).toBe(false);
  });

  it('resizeRack enforces the bay and level limits by kind', () => {
    const l = layout();
    expect(resizeRack(l, 'r1', 0, 1)).toEqual({ ok: false, reason: 'אפשר בין 1 ל-14 תאים' });
    expect(resizeRack(l, 'r1', 2, 0).ok).toBe(false);
    expect(resizeRack(l, 'r1', 2, 7).ok).toBe(false);
    expect(resizeRack(l, 'nope', 1, 1)).toEqual({ ok: false, reason: 'המדף לא נמצא' });
    const floor = layout({ racks: [rack({ kind: 'floor' })] });
    expect(resizeRack(floor, 'r1', 2, 4).ok).toBe(false);
    expect(maxLevels('floor')).toBe(3);
    expect(maxLevels('rack')).toBe(6);
  });

  it('resizing refuses to drop a level or bay that still holds an item', () => {
    const l = layout({ assign: { [slotKey({ rackId: 'r1', level: 2, bay: 1 })]: 'it' } });
    expect(assignedBeyond(l, rack(), 3, 1)).toBe(true);
    const r = resizeRack(l, 'r1', 3, 1);
    expect(r).toEqual({ ok: false, reason: 'יש מוצרים משובצים בתאים שיוסרו. פנו אותם קודם' });
    expect(resizeRack(l, 'r1', 3, 2).ok).toBe(true);
  });

  it('removeRack refuses a rack that holds stock, and removes an empty one', () => {
    const l = layout({ assign: { [slotKey({ rackId: 'r1', level: 1, bay: 1 })]: 'it' } });
    expect(removeRack(l, 'r1')).toEqual({ ok: false, reason: 'יש מוצרים משובצים במדף. פנו אותם קודם' });
    const r = removeRack(layout(), 'r1');
    expect(r.ok && r.layout.racks).toEqual([]);
    expect(removeRack(layout(), 'nope').ok).toBe(false);
  });

  it('nextCode continues the zone prefix with the next free number', () => {
    const l = layout({ racks: [rack({ code: 'A-01' }), rack({ id: 'r2', code: 'A-02' })] });
    expect(nextCode(l, zone())).toBe('A-03');
    expect(nextCode(layout({ racks: [] }), zone({ id: 'q' }))).toBe('Q-01');
  });

  it('addRack places a new rack in the first free snapped spot inside its zone', () => {
    const l = layout({ racks: [] });
    const r = addRack(l, 'a', 'rack', 'new');
    expect(r.ok).toBe(true);
    if (r.ok) {
      const added = findRack(r.layout, 'new')!;
      expect(added.code).toBe('A-01');
      expect(added.bays).toBe(4);
      expect(added.levels).toBe(3);
      expect(placementProblem(r.layout, added)).toBeNull();
    }
  });

  it('addRack refuses an unknown zone and a zone with no room', () => {
    expect(addRack(layout(), 'missing', 'rack', 'x')).toEqual({ ok: false, reason: 'האזור לא נמצא' });
    const tiny = layout({ zones: [zone({ w: 1, d: 1 })], racks: [] });
    expect(addRack(tiny, 'a', 'rack', 'x')).toEqual({ ok: false, reason: 'אין מקום פנוי באזור הזה' });
  });

  it('a floor-stacking block is three bays by one level', () => {
    const r = addRack(layout({ racks: [] }), 'a', 'floor', 'f');
    expect(r.ok && findRack(r.layout, 'f')).toMatchObject({ kind: 'floor', bays: 3, levels: 1 });
  });

  it('assignSlot puts an item in a real slot and clears it with null', () => {
    const ref = { rackId: 'r1', level: 1, bay: 2 };
    const a = assignSlot(layout(), ref, 'it');
    expect(a.ok && a.layout.assign[slotKey(ref)]).toBe('it');
    const cleared = a.ok ? assignSlot(a.layout, ref, null) : null;
    expect(cleared?.ok && cleared.layout.assign[slotKey(ref)]).toBeUndefined();
    expect(assignSlot(layout(), { rackId: 'r1', level: 9, bay: 1 }, 'it')).toEqual({ ok: false, reason: 'התא לא נמצא' });
  });

  it('autoPlace gives each item enough free slots, smallest SKU first, and counts what does not fit', () => {
    const l = layout({ racks: [rack({ bays: 1, levels: 3 })], slotCapacity: 10 });
    const items = [item({ id: 'big', sku: 'B', onHand: 15 }), item({ id: 'small', sku: 'A', onHand: 5 }), item({ id: 'none', sku: 'C', onHand: 0 })];
    const res = autoPlace(l, items);
    expect(res.placed).toBe(2);
    expect(res.left).toBe(0);
    expect(slotsOfItem(res.layout, 'small')).toHaveLength(1);
    expect(slotsOfItem(res.layout, 'big')).toHaveLength(2);
    const tight = autoPlace(layout({ racks: [rack({ bays: 1, levels: 1 })], slotCapacity: 10 }), [item({ id: 'x', sku: 'x', onHand: 30 })]);
    expect(tight).toMatchObject({ placed: 0, left: 1 });
  });

  it('autoPlace leaves items that already have a slot alone', () => {
    const l = layout({ assign: { [slotKey({ rackId: 'r1', level: 1, bay: 1 })]: 'have' } });
    const res = autoPlace(l, [item({ id: 'have', onHand: 5 })]);
    expect(res.placed).toBe(0);
  });

  it('prune drops assignments to vanished slots or items, and returns the same object when nothing changes', () => {
    const good = slotKey({ rackId: 'r1', level: 1, bay: 1 });
    const gone = slotKey({ rackId: 'nope', level: 1, bay: 1 });
    const l = layout({ assign: { [good]: 'keep', [gone]: 'keep', [slotKey({ rackId: 'r1', level: 1, bay: 2 })]: 'deleted-item' } });
    const pruned = prune(l, new Set(['keep']));
    expect(Object.keys(pruned.assign)).toEqual([good]);
    const clean = layout({ assign: { [good]: 'keep' } });
    expect(prune(clean, new Set(['keep']))).toBe(clean);
  });
});

describe('persistence of the plan', () => {
  it('saves and loads a layout, defaulting a bad capacity', () => {
    const l = layout();
    expect(saveLayout(l)).toBe(true);
    expect(loadLayout()).toEqual(l);
    localStorage.setItem('pplus.warehouse.layout.v2', JSON.stringify({ ...l, slotCapacity: -4 }));
    expect(loadLayout()!.slotCapacity).toBe(DEFAULT_CAPACITY);
  });

  it('rejects stored data with the wrong shape', () => {
    expect(loadLayout()).toBeNull();
    localStorage.setItem('pplus.warehouse.layout.v2', '{broken');
    expect(loadLayout()).toBeNull();
    localStorage.setItem('pplus.warehouse.layout.v2', JSON.stringify({ racks: [], zones: [], docks: [], width: 'x', depth: 1, assign: {} }));
    expect(loadLayout()).toBeNull();
  });

  it('a full or blocked store reports failure instead of throwing', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('quota');
    });
    expect(saveLayout(layout())).toBe(false);
    vi.restoreAllMocks();
  });
});

describe('template (the starting plan)', () => {
  it('is a 48 × 30 m floor with four zones, nine racks, three floor blocks and three docks', () => {
    const t = defaultLayout();
    expect([t.width, t.depth]).toEqual([48, 30]);
    expect(t.zones).toHaveLength(4);
    expect(t.racks).toHaveLength(12);
    expect(t.racks.filter((r) => r.kind === 'floor')).toHaveLength(3);
    expect(t.docks).toHaveLength(3);
  });

  it('every starting rack sits inside the floor, in its own zone, without overlaps', () => {
    const t = defaultLayout();
    for (const r of t.racks) {
      expect(placementProblem(t, r)).toBeNull();
      expect(zoneAt(t, r.x, r.z)?.id).toBe(r.zoneId);
    }
  });
});

it('the default layout is a valid starting point for the editors', () => {
  const t = defaultLayout();
  expect(distribute(t, [])).toEqual({});
  expect(placements(t, [item({ id: 'z', onHand: 0 })])[0]).toMatchObject({ slots: [], unplaced: false });
});
