import { expect, test } from '@playwright/test';
import {
  FIXTURE_CATALOG,
  FIXTURE_CATEGORIES,
  FIXTURE_KINDS,
  addFixture,
  fixtureName,
  fixtureProblem,
  moveFixture,
  newFixtureId,
  relabelFixture,
  removeFixture,
  rotateFixture,
} from '@/features/warehouse/fixtures';
import { FIXTURE_SIZES, fixtureBox, placementProblem, type EditResult, type Fixture, type FixtureKind, type Layout, type Rack } from '@/features/warehouse/model';

const rack = (p: Partial<Rack> & Pick<Rack, 'id' | 'x' | 'z'>): Rack => ({
  code: p.id.toUpperCase(),
  zoneId: 'a',
  kind: 'rack',
  rot: 0,
  bays: 2,
  levels: 2,
  ...p,
});

/** 20 × 10 m floor with one rack (A-01) centred at (5, 2): x 3.65–6.35, z 1.45–2.55. */
const layout = (fixtures: Fixture[] = []): Layout => ({
  width: 20,
  depth: 10,
  slotCapacity: 40,
  zones: [{ id: 'a', name: 'A', color: '#000000', x: 0, z: 0, w: 20, d: 10 }],
  racks: [rack({ id: 'a-01', x: 5, z: 2 })],
  docks: [],
  assign: {},
  fixtures,
});

const ok = (r: EditResult) => {
  if (!r.ok) throw new Error(r.reason);
  return r.layout;
};
const refused = (r: EditResult) => {
  if (r.ok) throw new Error('expected a refusal');
  return r.reason;
};
const only = (l: Layout) => l.fixtures![0]!;

test.describe('fixture catalog', () => {
  const ALL: FixtureKind[] = ['office', 'packing', 'charging', 'pillar', 'stairs', 'kitchen', 'restroom', 'scale', 'recycling', 'fire', 'door', 'sign'];

  test('covers every kind, with a name, a known category and a colour', () => {
    expect([...FIXTURE_KINDS].sort()).toEqual([...ALL].sort());
    const cats = new Set(FIXTURE_CATEGORIES.map((c) => c.id));
    for (const k of ALL) {
      const c = FIXTURE_CATALOG[k];
      expect(c.name.trim().length).toBeGreaterThan(0);
      expect(cats.has(c.category)).toBe(true);
      expect(c.color).toMatch(/^#[0-9A-Fa-f]{6}$/);
      expect(FIXTURE_SIZES[k].w).toBeGreaterThan(0);
    }
  });

  test('fixtureName prefers the trimmed label, else the catalog name', () => {
    expect(fixtureName({ kind: 'office', label: '  משרד מנהל ' })).toBe('משרד מנהל');
    expect(fixtureName({ kind: 'office', label: '   ' })).toBe('משרד');
    expect(fixtureName({ kind: 'sign' })).toBe('שלט');
  });

  test('new ids are unique and prefixed', () => {
    const a = newFixtureId();
    expect(a).toMatch(/^f-[0-9a-f]{8}$/);
    expect(newFixtureId()).not.toBe(a);
  });
});

test.describe('placing and moving fixtures', () => {
  test('add snaps the centre to 0.5 m, small kinds to 0.25 m, and keeps the label', () => {
    const l = ok(addFixture(layout(), 'office', 12.3, 6.2, 0, 'o1', 'משרד מנהל'));
    expect(only(l)).toEqual({ id: 'o1', kind: 'office', x: 12.5, z: 6, rot: 0, label: 'משרד מנהל' });
    const p = only(ok(addFixture(layout(), 'pillar', 12.3, 6.2, 0, 'p1')));
    expect([p.x, p.z]).toEqual([12.25, 6.25]);
    expect(p.label).toBeUndefined();
  });

  test('move snaps the same way and keeps everything else', () => {
    const base = ok(addFixture(layout(), 'packing', 12, 6, 90, 't1'));
    const t = only(ok(moveFixture(base, 't1', 14.2, 7.8)));
    expect(t).toMatchObject({ id: 't1', kind: 'packing', x: 14, z: 8, rot: 90 });
    const s = only(ok(moveFixture(ok(addFixture(layout(), 'sign', 12, 6, 0, 's1')), 's1', 14.2, 7.8)));
    expect([s.x, s.z]).toEqual([14.25, 7.75]);
  });

  test('refused on a rack, with the rack named', () => {
    expect(refused(addFixture(layout(), 'packing', 5, 2, 0, 't1'))).toContain('A-01');
    // Just clear of the rack's 0.1 m margin is fine: table z 3.0–4.0 vs rack edge 2.55.
    ok(addFixture(layout(), 'packing', 5, 3.5, 0, 't1'));
  });

  test('refused on another solid fixture, with its name', () => {
    const base = ok(addFixture(layout(), 'office', 12, 6, 0, 'o1', 'משרד מנהל'));
    expect(refused(addFixture(base, 'kitchen', 13, 6.5, 0, 'k1'))).toContain('משרד מנהל');
    // Touching edges is allowed (no gap rule between fixtures): office x 10–14, kitchen x 14–17.
    ok(addFixture(base, 'kitchen', 15.5, 6, 0, 'k1'));
    // Moving onto it is refused too; moving itself in place is not a collision with itself.
    const two = ok(addFixture(base, 'packing', 17, 2, 0, 't1'));
    expect(refused(moveFixture(two, 't1', 12, 6))).toContain('משרד מנהל');
    ok(moveFixture(two, 'o1', 12.5, 6));
  });

  test('refused outside the floor', () => {
    expect(refused(addFixture(layout(), 'office', 1, 1, 0, 'o1'))).toBe('מחוץ לקירות המחסן');
    expect(refused(addFixture(layout(), 'sign', -1, 5, 0, 's1'))).toBe('מחוץ לקירות המחסן');
    const base = ok(addFixture(layout(), 'scale', 15, 5, 0, 'w1'));
    expect(refused(moveFixture(base, 'w1', 19.6, 5))).toBe('מחוץ לקירות המחסן');
  });

  test('walk-through kinds (sign, door, fire point) may stand anywhere on the floor', () => {
    for (const kind of ['sign', 'door', 'fire'] as const) {
      expect(FIXTURE_SIZES[kind].walk).toBe(true);
      ok(addFixture(layout(), kind, 5, 2, 0, 'w')); // on the rack
    }
    const base = ok(addFixture(layout(), 'office', 12, 6, 0, 'o1'));
    ok(addFixture(base, 'sign', 12, 6, 0, 's1')); // inside the office
    // …and a walk-through fixture never blocks a solid one either.
    const signed = ok(addFixture(layout(), 'sign', 12, 6, 0, 's1'));
    ok(addFixture(signed, 'office', 12, 6, 0, 'o1'));
  });

  test('missing ids are refused', () => {
    expect(refused(moveFixture(layout(), 'nope', 1, 1))).toBe('הפריט לא נמצא');
    expect(refused(rotateFixture(layout(), 'nope'))).toBe('הפריט לא נמצא');
    expect(refused(relabelFixture(layout(), 'nope', 'x'))).toBe('הפריט לא נמצא');
    expect(refused(removeFixture(layout(), 'nope'))).toBe('הפריט לא נמצא');
  });

  test('layouts without a fixtures list (older plans) still take a first fixture', () => {
    const { fixtures: _drop, ...old } = layout();
    expect(only(ok(addFixture(old, 'pillar', 10, 5, 0, 'p1'))).id).toBe('p1');
    expect(fixtureProblem(old, { id: 'x', kind: 'office', x: 12, z: 6, rot: 0 })).toBeNull();
  });
});

test.describe('rotate, relabel, remove', () => {
  test('rotate swaps the footprint and back', () => {
    const base = ok(addFixture(layout(), 'office', 12, 6, 0, 'o1'));
    const r = only(ok(rotateFixture(base, 'o1')));
    expect(r.rot).toBe(90);
    const b = fixtureBox(r);
    expect([b.maxX - b.minX, b.maxZ - b.minZ]).toEqual([3, 4]);
    expect(only(ok(rotateFixture(ok(rotateFixture(base, 'o1')), 'o1'))).rot).toBe(0);
  });

  test('rotate is refused when the turned footprint hits a rack', () => {
    // Stairs 1.2 × 3 at (7.5, 2): x 6.9–8.1 clears the rack (6.35 + 0.1); turned it is 3 wide: x 6–9.
    const base = ok(addFixture(layout(), 'stairs', 7.5, 2, 0, 'st'));
    expect(refused(rotateFixture(base, 'st'))).toContain('A-01');
  });

  test('relabel trims, limits to 40 characters and clears on empty', () => {
    const base = ok(addFixture(layout(), 'sign', 12, 6, 0, 's1'));
    expect(only(ok(relabelFixture(base, 's1', '  יציאה  '))).label).toBe('יציאה');
    ok(relabelFixture(base, 's1', 'א'.repeat(40)));
    expect(refused(relabelFixture(base, 's1', 'א'.repeat(41)))).toContain('40');
    const labelled = ok(relabelFixture(base, 's1', 'יציאה'));
    const cleared = only(ok(relabelFixture(labelled, 's1', '   ')));
    expect('label' in cleared).toBe(false);
    expect(fixtureName(cleared)).toBe('שלט');
  });

  test('remove drops only that fixture', () => {
    const base = ok(addFixture(ok(addFixture(layout(), 'pillar', 10, 5, 0, 'p1')), 'sign', 12, 5, 0, 's1'));
    const l = ok(removeFixture(base, 'p1'));
    expect(l.fixtures!.map((f) => f.id)).toEqual(['s1']);
    expect(base.fixtures).toHaveLength(2); // pure: the input is untouched
  });
});

test.describe('racks and furniture share the floor', () => {
  test('placementProblem refuses a rack over a solid fixture, not over a sign', () => {
    const r = rack({ id: 'a-02', x: 12, z: 6 });
    const withPillar = ok(addFixture(layout(), 'pillar', 12, 6, 0, 'p1'));
    expect(placementProblem(withPillar, r)).toBe('עומד על ריהוט או עמוד — הזיזו אחד מהם');
    const withSign = ok(addFixture(layout(), 'sign', 12, 6, 0, 's1'));
    expect(placementProblem(withSign, r)).toBeNull();
    expect(placementProblem(layout(), r)).toBeNull();
  });
});
