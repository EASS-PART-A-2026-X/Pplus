import { expect, test } from '@playwright/test';
import { fillFrom, lineKeys, paintSlots, slotsNeeded, suggestSlots } from '@/features/warehouse/build/brush-logic';
import type { Layout, Rack } from '@/features/warehouse/model';

/* Product brush rules (src/features/warehouse/build/brush-logic.ts). */

const rack = (p: Partial<Rack> & Pick<Rack, 'id' | 'x' | 'z'>): Rack => ({
  code: p.id.toUpperCase(),
  zoneId: 'a',
  kind: 'rack',
  rot: 0,
  bays: 4,
  levels: 3,
  ...p,
});

// A 30 × 20 m floor, one dock at x = 2 (its door point is (2, 19.25)).
// `near` stands by the dock, `far` across the floor.
const layout = (assign: Record<string, string> = {}, racks?: Rack[]): Layout => ({
  width: 30,
  depth: 20,
  slotCapacity: 40,
  zones: [{ id: 'a', name: 'A', color: '#000', x: 0, z: 0, w: 30, d: 20 }],
  racks: racks ?? [rack({ id: 'far', x: 25, z: 3 }), rack({ id: 'near', x: 5, z: 16 })],
  docks: [{ id: 'd1', label: 'רמפה 1', x: 2 }],
  assign,
});

test.describe('paintSlots', () => {
  test('paints a whole stroke in one result and counts what changed', () => {
    const l = layout({ 'near/1/2': 'other' });
    const r = paintSlots(l, ['near/1/1', 'near/1/2', 'near/1/1', 'near/1/3'], 'bag');
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.changed).toBe(3);
    expect(r.layout.assign).toEqual({ 'near/1/1': 'bag', 'near/1/2': 'bag', 'near/1/3': 'bag' });
    expect(l.assign).toEqual({ 'near/1/2': 'other' }); // input untouched
  });

  test('skips slots that do not exist and refuses a stroke that changes nothing', () => {
    const l = layout({ 'near/1/1': 'bag' });
    const r = paintSlots(l, ['near/1/1', 'near/9/1', 'gone/1/1', 'junk'], 'bag');
    expect(r).toEqual({ ok: false, reason: 'המוצר כבר משובץ בתאים האלה' });
  });

  test('the eraser clears assignments and refuses an empty stroke', () => {
    const l = layout({ 'near/1/1': 'bag', 'near/1/2': 'other' });
    const r = paintSlots(l, ['near/1/1', 'near/1/2', 'near/1/3'], null);
    expect(r.ok && r.layout.assign).toEqual({});
    expect(r.ok && r.changed).toBe(2);
    expect(paintSlots(layout(), ['near/1/1'], null)).toEqual({ ok: false, reason: 'אין שיבוצים לנקות כאן' });
  });
});

test.describe('lineKeys', () => {
  test('runs along the anchor level between the two bays, either direction', () => {
    const l = layout();
    expect(lineKeys(l, { rackId: 'near', level: 2, bay: 1 }, { rackId: 'near', level: 3, bay: 3 })).toEqual([
      'near/2/1',
      'near/2/2',
      'near/2/3',
    ]);
    expect(lineKeys(l, { rackId: 'near', level: 1, bay: 4 }, { rackId: 'near', level: 1, bay: 3 })).toEqual(['near/1/3', 'near/1/4']);
  });

  test('another rack or nothing under the pointer keeps just the anchor', () => {
    const l = layout();
    expect(lineKeys(l, { rackId: 'near', level: 1, bay: 2 }, { rackId: 'far', level: 1, bay: 4 })).toEqual(['near/1/2']);
    expect(lineKeys(l, { rackId: 'near', level: 1, bay: 2 }, null)).toEqual(['near/1/2']);
    expect(lineKeys(l, { rackId: 'gone', level: 1, bay: 2 }, null)).toEqual([]);
  });
});

test.describe('slotsNeeded and fillFrom', () => {
  test('needs ceil(onHand / capacity) less the slots it has, at least one', () => {
    const l = layout({ 'near/1/1': 'bag' });
    expect(slotsNeeded(l, { id: 'bag', onHand: 130 })).toBe(3); // 4 − 1
    expect(slotsNeeded(l, { id: 'new', onHand: 0 })).toBe(1);
    expect(slotsNeeded(l, { id: 'bag', onHand: 10 })).toBe(1);
  });

  test('a drop fills the free neighbours on the same level, never jumping a taken bay', () => {
    const l = layout({ 'near/1/1': 'other' });
    expect(fillFrom(l, { rackId: 'near', level: 1, bay: 2 }, 3)).toEqual(['near/1/2', 'near/1/3', 'near/1/4']);
    // From bay 3: up to 4, then down to 2, then the taken bay 1 stops it.
    expect(fillFrom(l, { rackId: 'near', level: 1, bay: 3 }, 5)).toEqual(['near/1/3', 'near/1/4', 'near/1/2']);
    expect(fillFrom(l, { rackId: 'near', level: 9, bay: 1 }, 2)).toEqual([]);
  });
});

test.describe('suggestSlots', () => {
  test('a fast mover goes near the dock and low, kept together on one rack', () => {
    const heat = new Map([['bag', 1]]);
    const s = suggestSlots(layout(), { id: 'bag' }, {}, heat, 3);
    expect(s).toHaveLength(3);
    expect(s.every((k) => k.startsWith('near/1/'))).toBe(true);
    expect(s[0]).toBe('near/1/1'); // the bay closest to the dock at x = 2
  });

  test('a slow mover goes far and high', () => {
    const s = suggestSlots(layout(), { id: 'bag' }, {}, new Map([['bag', 0.1]]), 2);
    expect(s.every((k) => k.startsWith('far/3/'))).toBe(true);
    expect(suggestSlots(layout(), { id: 'bag' }, {}, null, 1)[0]).toMatch(/^far\/3\//); // no history = slow
  });

  test('stays next to where the item already lives, skips taken slots, spills to the next rack', () => {
    const assign: Record<string, string> = { 'far/2/2': 'bag' };
    const s = suggestSlots(layout(assign), { id: 'bag' }, {}, new Map([['bag', 1]]), 2);
    expect(s).toEqual(['far/2/1', 'far/2/3']);

    const small = [rack({ id: 'near', x: 5, z: 16, bays: 2, levels: 1 }), rack({ id: 'far', x: 25, z: 3, bays: 2, levels: 1 })];
    const full = suggestSlots(layout({ 'near/1/1': 'x' }, small), { id: 'bag' }, {}, new Map([['bag', 1]]), 3);
    expect(full).toEqual(['near/1/2', 'far/1/1', 'far/1/2']);
    expect(suggestSlots(layout({}, small), { id: 'bag' }, {}, null, 0)).toEqual([]);
  });
});
