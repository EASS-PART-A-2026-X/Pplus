import { describe, expect, it, vi } from 'vitest';
import type { Layout, Rack, Zone } from './model';
import {
  FIXTURE_CATALOG,
  FIXTURE_CATEGORIES,
  FIXTURE_KINDS,
  addFixture,
  fixtureName,
  fixtureProblem,
  moveFixture,
  relabelFixture,
  removeFixture,
  rotateFixture,
  newFixtureId,
} from './fixtures';
import {
  addDock,
  addZone,
  dockProblem,
  FLOOR_MAX,
  FLOOR_MIN,
  removeDock,
  removeZone,
  resizeFloor,
  updateDock,
  updateZone,
  zoneProblem,
} from './structure';
import { defaultLayout } from './template';

const zone = (over: Partial<Zone> = {}): Zone => ({ id: 'a', name: 'א', color: '#0F6E56', x: 0, z: 0, w: 20, d: 10, ...over });
const rack = (over: Partial<Rack> = {}): Rack => ({ id: 'r1', code: 'A-01', zoneId: 'a', kind: 'rack', x: 5, z: 3, rot: 0, bays: 2, levels: 1, ...over });
const layout = (over: Partial<Layout> = {}): Layout => ({
  width: 20,
  depth: 10,
  zones: [zone()],
  racks: [rack()],
  docks: [{ id: 'd1', label: 'רמפה 1', x: 5 }],
  assign: {},
  slotCapacity: 40,
  ...over,
});

const okLayout = (r: { ok: boolean; reason?: string; layout?: Layout }) => {
  if (!r.ok) throw new Error(`expected ok, got: ${r.reason}`);
  return r.layout!;
};

describe('floor size', () => {
  it('resizes within the limits, snapping to the grid', () => {
    const l = okLayout(resizeFloor(layout(), 30.2, 12.7));
    expect([l.width, l.depth]).toEqual([30, 12.5]);
  });

  it('refuses sizes outside the limits', () => {
    expect(resizeFloor(layout(), FLOOR_MIN - 1, 10).ok).toBe(false);
    expect(resizeFloor(layout(), 10, FLOOR_MAX + 1).ok).toBe(false);
    expect(resizeFloor(layout(), 10, 10)).toMatchObject({ ok: true });
  });

  it('refuses to shrink past a piece of furniture', () => {
    const l = layout({ racks: [], fixtures: [{ id: 'f1', kind: 'office', x: 17, z: 5, rot: 0 }] });
    expect(resizeFloor(l, 10, 10)).toMatchObject({ ok: false });
    expect(resizeFloor(l, 20, 10)).toMatchObject({ ok: true });
  });

  it('refuses to shrink past a rack, and names it', () => {
    const r = resizeFloor(layout({ racks: [rack({ x: 15 })] }), 10, 10);
    expect(r).toEqual({ ok: false, reason: 'המדף A-01 יישאר מחוץ לקירות. הזיזו אותו קודם' });
  });

  it('refuses when a zone would disappear, and pulls docks inside', () => {
    expect(resizeFloor(layout({ zones: [zone({ x: 9.5, w: 5 })] }), 10, 10).ok).toBe(false);
    const l = okLayout(resizeFloor(layout({ docks: [{ id: 'd1', label: 'x', x: 19 }] }), 10, 10));
    expect(l.docks[0]!.x).toBe(10 - 1.5);
  });

  it('a zone that fits is shrunk to the new walls', () => {
    const l = okLayout(resizeFloor(layout({ zones: [zone({ x: 0, w: 20 })] }), 15, 10));
    expect(l.zones[0]!.w).toBe(15);
  });
});

describe('zones', () => {
  it('validates name, colour, minimum size, walls and overlaps', () => {
    const base = layout({ zones: [zone({ id: 'a', w: 10 }), zone({ id: 'b', x: 12, w: 4 })] });
    expect(zoneProblem(base, zone({ id: 'a', name: '  ' }))).toBe('לאזור צריך שם');
    expect(zoneProblem(base, zone({ id: 'a', name: 'x'.repeat(41) }))).toMatch(/ארוך מדי/);
    expect(zoneProblem(base, zone({ id: 'a', color: 'red' }))).toBe('צבע לא תקין');
    expect(zoneProblem(base, zone({ id: 'a', w: 0.5 }))).toMatch(/לפחות מטר/);
    expect(zoneProblem(base, zone({ id: 'a', x: 15, w: 10 }))).toBe('האזור יוצא מקירות המחסן');
    expect(zoneProblem(base, zone({ id: 'a', w: 10, x: 10, d: 4 }))).toMatch(/חופף ל"/);
    expect(zoneProblem(base, zone({ id: 'a', w: 10 }))).toBeNull();
  });

  it('updateZone snaps geometry, trims the name and refuses an invalid change', () => {
    const l = okLayout(updateZone(layout(), 'a', { name: '  חדש  ', x: 1.3, w: 7.2 }));
    expect(l.zones[0]).toMatchObject({ name: 'חדש', x: 1.5, w: 7 });
    expect(updateZone(layout(), 'missing', {})).toEqual({ ok: false, reason: 'האזור לא נמצא' });
    expect(updateZone(layout(), 'a', { color: 'nope' }).ok).toBe(false);
  });

  it('addZone creates a zone with a free letter and a free colour', () => {
    const l = okLayout(addZone(layout({ zones: [zone({ id: 'a', x: 0, z: 0, w: 1, d: 1 })] })));
    const added = l.zones.find((z) => z.id === 'b')!;
    expect(added.name).toBe('אזור B');
    expect(added.color).not.toBe('#0F6E56');
  });

  it('addZone reports when no room is left', () => {
    const r = addZone(layout({ width: 1, depth: 1, zones: [] }));
    expect(r.ok).toBe(false);
  });

  it('removeZone refuses while racks stand inside it', () => {
    expect(removeZone(layout(), 'a')).toEqual({ ok: false, reason: 'יש באזור מדף. הזיזו או הסירו אותם קודם' });
    const twoRacks = layout({ racks: [rack(), rack({ id: 'r2', x: 15 })] });
    expect(removeZone(twoRacks, 'a')).toEqual({ ok: false, reason: 'יש באזור 2 מדפים. הזיזו או הסירו אותם קודם' });
    expect(removeZone(layout({ racks: [] }), 'a').ok).toBe(true);
    expect(removeZone(layout(), 'missing').ok).toBe(false);
  });
});

describe('docks', () => {
  it('validates the name, the wall and the distance to another dock', () => {
    const base = layout({ width: 30, docks: [{ id: 'd1', label: 'רמפה 1', x: 5 }, { id: 'd2', label: 'רמפה 2', x: 20 }] });
    expect(dockProblem(base, { id: 'd3', label: ' ', x: 9 })).toBe('לרמפה צריך שם');
    expect(dockProblem(base, { id: 'd3', label: 'x', x: 0.5 })).toBe('הרמפה יוצאת מהקיר');
    expect(dockProblem(base, { id: 'd3', label: 'x', x: 5.5 })).toMatch(/צמוד מדי/);
    expect(dockProblem(base, { id: 'd3', label: 'x', x: 10 })).toBeNull();
  });

  it('updateDock snaps the position and refuses a bad change', () => {
    const l = okLayout(updateDock(layout(), 'd1', { x: 7.3, label: ' שער ' }));
    expect(l.docks[0]).toMatchObject({ x: 7.5, label: 'שער' });
    expect(updateDock(layout(), 'missing', {})).toEqual({ ok: false, reason: 'הרמפה לא נמצאה' });
    expect(updateDock(layout(), 'd1', { label: ' ' }).ok).toBe(false);
  });

  it('addDock finds the first free place along the front wall with a free number', () => {
    const l = okLayout(addDock(layout({ docks: [{ id: 'd1', label: 'רמפה 1', x: 5 }] })));
    const added = l.docks.find((d) => d.id === 'd2')!;
    expect(added.label).toBe('רמפה 2');
    expect(added.x).toBeGreaterThan(0);
  });

  it('addDock reports a full wall', () => {
    expect(addDock(layout({ width: 3, docks: [] })).ok).toBe(false);
  });

  it('removeDock keeps at least one dock', () => {
    expect(removeDock(layout(), 'd1')).toEqual({ ok: false, reason: 'צריך לפחות רמפה אחת' });
    const two = layout({ docks: [{ id: 'd1', label: 'a', x: 5 }, { id: 'd2', label: 'b', x: 12 }] });
    expect(okLayout(removeDock(two, 'd1')).docks.map((d) => d.id)).toEqual(['d2']);
    expect(removeDock(two, 'nope').ok).toBe(false);
  });
});

describe('fixtures catalogue', () => {
  it('every kind has a name, a category and a colour, and the categories are complete', () => {
    for (const k of FIXTURE_KINDS) {
      expect(FIXTURE_CATALOG[k].name).toBeTruthy();
      expect(FIXTURE_CATALOG[k].color).toMatch(/^#/);
      expect(FIXTURE_CATEGORIES.map((c) => c.id)).toContain(FIXTURE_CATALOG[k].category);
    }
  });

  it('a fixture is named by its own label, else by its kind', () => {
    expect(fixtureName({ kind: 'office', label: 'משרד מנהל' })).toBe('משרד מנהל');
    expect(fixtureName({ kind: 'office', label: '  ' })).toBe('משרד');
    expect(fixtureName({ kind: 'pillar' })).toBe('עמוד');
  });

  it('newFixtureId is a short unique-looking id', () => {
    expect(newFixtureId()).toMatch(/^f-/);
  });
});

describe('fixture placement', () => {
  it('a fixture must stay inside the floor', () => {
    expect(fixtureProblem(layout(), { id: 'f', kind: 'office', x: 0.5, z: 5, rot: 0 })).toBe('מחוץ לקירות המחסן');
  });

  it('solid fixtures may not stand on a rack or on another solid fixture', () => {
    const l = layout({ fixtures: [{ id: 'g', kind: 'pillar', x: 10, z: 5, rot: 0 }] });
    expect(fixtureProblem(l, { id: 'f', kind: 'office', x: 5, z: 3, rot: 0 })).toMatch(/עומד על המדף/);
    expect(fixtureProblem(l, { id: 'f', kind: 'office', x: 10, z: 5, rot: 0 })).toMatch(/חופף ל/);
    expect(fixtureProblem(l, { id: 'f', kind: 'office', x: 16, z: 8, rot: 0 })).toBeNull();
  });

  it('walk-through markers only need the floor', () => {
    const l = layout({ racks: [rack()] });
    expect(fixtureProblem(l, { id: 'f', kind: 'sign', x: 5, z: 3, rot: 0 })).toBeNull();
  });

  it('addFixture snaps to a finer grid for thin items and rounds the rest to 0.5 m', () => {
    const a = okLayout(addFixture(layout({ racks: [] }), 'sign', 12.3, 6.1, 0, 's1', 'יציאה'));
    // Thin items snap to 0.25 m: 12.3 → 12.25 and 6.1 → 6.
    expect(a.fixtures![0]).toMatchObject({ x: 12.25, z: 6, label: 'יציאה' });
    const b = okLayout(addFixture(layout({ racks: [] }), 'office', 12.3, 6.1, 90, 'o1'));
    expect(b.fixtures![0]).toMatchObject({ x: 12.5, z: 6, rot: 90 });
    expect(b.fixtures![0]).not.toHaveProperty('label');
  });

  it('moveFixture and rotateFixture re-check placement and report unknown ids', () => {
    const base = okLayout(addFixture(layout({ racks: [] }), 'office', 5, 5, 0, 'o1'));
    const moved = okLayout(moveFixture(base, 'o1', 12, 7));
    expect(moved.fixtures![0]).toMatchObject({ x: 12, z: 7 });
    expect(okLayout(rotateFixture(base, 'o1')).fixtures![0]!.rot).toBe(90);
    expect(moveFixture(base, 'missing', 1, 1)).toEqual({ ok: false, reason: 'הפריט לא נמצא' });
    expect(rotateFixture(base, 'missing').ok).toBe(false);
  });

  it('relabelFixture trims, clears on blank and limits the length', () => {
    const base = okLayout(addFixture(layout({ racks: [] }), 'sign', 5, 5, 0, 's1', 'ישן'));
    expect(okLayout(relabelFixture(base, 's1', '  חדש  ')).fixtures![0]!.label).toBe('חדש');
    expect(okLayout(relabelFixture(base, 's1', '   ')).fixtures![0]).not.toHaveProperty('label');
    expect(relabelFixture(base, 's1', 'x'.repeat(41)).ok).toBe(false);
    expect(relabelFixture(base, 'missing', 'x')).toEqual({ ok: false, reason: 'הפריט לא נמצא' });
  });

  it('removeFixture deletes one fixture and reports unknown ids', () => {
    const base = okLayout(addFixture(layout({ racks: [] }), 'pillar', 5, 5, 0, 'p1'));
    expect(okLayout(removeFixture(base, 'p1')).fixtures).toEqual([]);
    expect(removeFixture(base, 'missing').ok).toBe(false);
  });

  it('a fixture id is generated with crypto', () => {
    const spy = vi.spyOn(crypto, 'randomUUID').mockReturnValue('abcdef12-0000-0000-0000-000000000000');
    expect(newFixtureId()).toBe('f-abcdef12');
    spy.mockRestore();
  });
});

describe('the starting plan passes its own rules', () => {
  it('every starting zone and dock is valid', () => {
    const t = defaultLayout();
    for (const z of t.zones) expect(zoneProblem({ ...t, zones: t.zones.filter((o) => o.id !== z.id) }, z)).toBeNull();
    for (const d of t.docks) expect(dockProblem({ ...t, docks: t.docks.filter((o) => o.id !== d.id) }, d)).toBeNull();
  });
});
