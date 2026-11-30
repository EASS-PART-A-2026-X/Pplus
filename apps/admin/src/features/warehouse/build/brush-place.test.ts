import { describe, expect, it } from 'vitest';
import type { Layout, Rack, Zone } from '../model';
import { slotKey } from '../model';
import { fillFrom, FAST, lineKeys, paintSlots, slotsNeeded, suggestSlots } from './brush-logic';
import {
  dockGhost,
  DOCK_HALF,
  fixtureGhost,
  fixtureStep,
  nextDock,
  placeDockAt,
  placeFixtureAt,
  placeRackAt,
  rackFromPreset,
  rackGhost,
  zoneFor,
} from './place';
import { RACK_PRESETS, getTool, resetTool, setTool, useTool } from './tool';
import { renderHook, act } from '@testing-library/react';

const zone = (over: Partial<Zone> = {}): Zone => ({ id: 'a', name: 'א', color: '#0F6E56', x: 0, z: 0, w: 40, d: 20, ...over });
const rack = (over: Partial<Rack> = {}): Rack => ({ id: 'r1', code: 'A-01', zoneId: 'a', kind: 'rack', x: 10, z: 5, rot: 0, bays: 3, levels: 2, ...over });
const layout = (over: Partial<Layout> = {}): Layout => ({
  width: 40,
  depth: 20,
  slotCapacity: 10,
  assign: {},
  zones: [zone()],
  racks: [rack()],
  docks: [{ id: 'd1', label: 'רמפה 1', x: 5 }],
  ...over,
});
const key = (rackId: string, level: number, bay: number) => slotKey({ rackId, level, bay });

describe('paintSlots (the product brush)', () => {
  it('paints a stroke of slots with one product and reports how many changed', () => {
    const r = paintSlots(layout(), [key('r1', 1, 1), key('r1', 1, 2)], 'it');
    expect(r.ok && r.changed).toBe(2);
    expect(r.ok && r.layout.assign).toEqual({ [key('r1', 1, 1)]: 'it', [key('r1', 1, 2)]: 'it' });
  });

  it('a stroke over the same slot twice paints it once', () => {
    const r = paintSlots(layout(), [key('r1', 1, 1), key('r1', 1, 1)], 'it');
    expect(r.ok && r.changed).toBe(1);
  });

  it('clearing removes only slots that held something', () => {
    const base = layout({ assign: { [key('r1', 1, 1)]: 'it' } });
    const r = paintSlots(base, [key('r1', 1, 1), key('r1', 1, 2)], null);
    expect(r.ok && r.changed).toBe(1);
    expect(paintSlots(base, [key('r1', 2, 2)], null)).toEqual({ ok: false, reason: 'אין שיבוצים לנקות כאן' });
  });

  it('a stroke that changes nothing is refused with a reason', () => {
    const base = layout({ assign: { [key('r1', 1, 1)]: 'it' } });
    expect(paintSlots(base, [key('r1', 1, 1)], 'it')).toEqual({ ok: false, reason: 'המוצר כבר משובץ בתאים האלה' });
  });

  it('slots that do not exist are skipped, not errors', () => {
    expect(paintSlots(layout(), ['nope/1/1', key('r1', 9, 9)], 'it')).toEqual({ ok: false, reason: 'המוצר כבר משובץ בתאים האלה' });
  });
});

describe('lineKeys (Shift+drag along one level)', () => {
  it('covers every bay between the anchor and the pointer on the same rack and level', () => {
    const anchor = { rackId: 'r1', level: 2, bay: 3 };
    expect(lineKeys(layout(), anchor, { rackId: 'r1', level: 1, bay: 1 })).toEqual([key('r1', 2, 1), key('r1', 2, 2), key('r1', 2, 3)]);
  });

  it('a pointer on another rack keeps the run to the anchor', () => {
    expect(lineKeys(layout(), { rackId: 'r1', level: 1, bay: 2 }, { rackId: 'other', level: 1, bay: 1 })).toEqual([key('r1', 1, 2)]);
    expect(lineKeys(layout(), { rackId: 'r1', level: 1, bay: 2 }, null)).toEqual([key('r1', 1, 2)]);
  });

  it('a pointer past the last bay stops at the rack end, and an unknown rack gives nothing', () => {
    expect(lineKeys(layout(), { rackId: 'r1', level: 1, bay: 1 }, { rackId: 'r1', level: 1, bay: 99 })).toHaveLength(3);
    expect(lineKeys(layout(), { rackId: 'zzz', level: 1, bay: 1 }, null)).toEqual([]);
  });
});

describe('slot counting and filling', () => {
  it('slotsNeeded is what the stock still needs beyond the slots it has, at least one', () => {
    const l = layout({ assign: { [key('r1', 1, 1)]: 'it' } });
    expect(slotsNeeded(l, { id: 'it', onHand: 35 })).toBe(3);
    expect(slotsNeeded(l, { id: 'it', onHand: 5 })).toBe(1);
    expect(slotsNeeded(l, { id: 'none', onHand: 0 })).toBe(1);
  });

  it('fillFrom starts at the drop point and grows to the free bays beside it, never jumping a taken one', () => {
    const l = layout({ assign: { [key('r1', 1, 1)]: 'x' } });
    const run = fillFrom(l, { rackId: 'r1', level: 1, bay: 2 }, 3);
    expect(run).toEqual([key('r1', 1, 2), key('r1', 1, 3)]);
  });

  it('fillFrom returns nothing for an unknown or out-of-range slot', () => {
    expect(fillFrom(layout(), { rackId: 'zzz', level: 1, bay: 1 }, 2)).toEqual([]);
    expect(fillFrom(layout(), { rackId: 'r1', level: 9, bay: 1 }, 2)).toEqual([]);
  });

  it('suggestSlots keeps an item together on the rack it already lives on', () => {
    const l = layout({ racks: [rack({ id: 'r1' }), rack({ id: 'r2', code: 'A-02', x: 30 })], assign: { [key('r2', 1, 1)]: 'it' } });
    const s = suggestSlots(l, { id: 'it' }, {}, null, 2);
    expect(s.every((k) => k.startsWith('r2/'))).toBe(true);
  });

  it('a fast mover goes near the dock and low; a slow one goes far and high', () => {
    const l = layout({ racks: [rack({ id: 'near', x: 6 }), rack({ id: 'far', code: 'A-02', x: 34 })], docks: [{ id: 'd1', label: 'x', x: 5 }] });
    const fast = suggestSlots(l, { id: 'f' }, {}, new Map([['f', FAST]]), 1);
    const slow = suggestSlots(l, { id: 's' }, {}, new Map([['s', 0]]), 1);
    expect(fast[0]!.startsWith('near/')).toBe(true);
    expect(slow[0]!.startsWith('far/')).toBe(true);
  });

  it('zero requested slots suggests none', () => {
    expect(suggestSlots(layout(), { id: 'x' }, {}, null, 0)).toEqual([]);
  });
});

describe('placement of racks', () => {
  const preset = RACK_PRESETS[0]!;

  it('the zone for a point is the one under it, else the nearest', () => {
    const l = layout({ zones: [zone({ id: 'a' }), zone({ id: 'b', x: 50, w: 10 })] });
    expect(zoneFor(l, 10, 5)?.id).toBe('a');
    expect(zoneFor(l, 47, 5)?.id).toBe('b');
    expect(zoneFor(layout({ zones: [] }), 1, 1)).toBeUndefined();
  });

  it('a preset becomes a rack in that zone with the next free code', () => {
    const r = rackFromPreset(layout(), preset, 20, 15, 0, 'new');
    expect(r).toMatchObject({ zoneId: 'a', code: 'A-02', bays: preset.bays, levels: preset.levels, kind: 'rack' });
    expect(rackFromPreset(layout({ zones: [] }), preset, 1, 1, 0, 'n')).toBeNull();
  });

  it('the ghost snaps to the grid, reports a clash, and warns about a narrow aisle', () => {
    const clash = rackGhost(layout(), preset, 10, 5, 0);
    expect(clash.problem).toMatch(/צמוד מדי|מחוץ/);
    expect(clash.rack).not.toBeNull();
    const clear = rackGhost(layout({ racks: [] }), preset, 20.2, 12.3, 0);
    expect(clear.problem).toBeNull();
    expect(clear.rack!.x).toBe(20);
    expect(clear.rack!.z).toBe(12.5);
  });

  it('a ghost in a floor without zones has no rack and says what to do', () => {
    const g = rackGhost(layout({ zones: [] }), preset, 5, 5, 0);
    expect(g).toMatchObject({ rack: null, problem: 'אין אזורים במחסן. ציירו אזור קודם' });
  });

  it('placing a rack adds it on a snapped spot, or refuses with the reason', () => {
    const ok = placeRackAt(layout({ racks: [] }), preset, 20.2, 12.3, 0, 'new');
    expect(ok.ok && ok.layout.racks.map((r) => r.id)).toEqual(['new']);
    expect(placeRackAt(layout({ racks: [] }), preset, 20, 12, 0, 'x', true).ok).toBe(true);
    expect(placeRackAt(layout({ zones: [] }), preset, 20, 12, 0, 'x').ok).toBe(false);
    const blocked = placeRackAt(layout(), preset, 10, 5, 0, 'x');
    expect(blocked.ok).toBe(false);
  });
});

describe('placement of fixtures and docks', () => {
  it('a fixture ghost snaps to its own step and reports its problem', () => {
    expect(fixtureStep('pillar')).toBe(0.25);
    expect(fixtureStep('office')).toBe(0.5);
    const g = fixtureGhost(layout({ racks: [] }), 'office', 20.3, 12.1, 0);
    expect(g.fixture).toMatchObject({ x: 20.5, z: 12 });
    expect(g.problem).toBeNull();
    expect(fixtureGhost(layout({ racks: [] }), 'office', 0.2, 12, 0).problem).toBe('מחוץ לקירות המחסן');
  });

  it('placing a fixture delegates to the fixture rules', () => {
    expect(placeFixtureAt(layout({ racks: [] }), 'pillar', 5, 5, 0, 'p1').ok).toBe(true);
  });

  it('the next dock is the first free id with its default label', () => {
    expect(nextDock(layout())).toEqual({ id: 'd2', label: 'רמפה 2' });
    expect(nextDock({ docks: [{ id: 'd1', label: 'a', x: 1 }, { id: 'd2', label: 'b', x: 9 }] })).toEqual({ id: 'd3', label: 'רמפה 3' });
  });

  it('a dock ghost slides along the front wall, kept inside the wall', () => {
    expect(DOCK_HALF).toBe(1.5);
    const g = dockGhost(layout({ docks: [] }), 0.2);
    expect(g.dock.x).toBe(DOCK_HALF);
    const right = dockGhost(layout({ docks: [] }), 99);
    expect(right.dock.x).toBe(40 - DOCK_HALF);
    expect(dockGhost(layout({ docks: [] }), 15).problem).toBeNull();
  });

  it('placing a dock adds it, and refuses one too close to another', () => {
    expect(placeDockAt(layout({ docks: [] }), 15).ok).toBe(true);
    const close = placeDockAt(layout({ docks: [{ id: 'd1', label: 'a', x: 15 }] }), 15.5);
    expect(close.ok).toBe(false);
  });
});

describe('the build tool store', () => {
  it('starts on select, and changes notify subscribers', () => {
    resetTool();
    expect(getTool()).toEqual({ kind: 'select' });
    const { result } = renderHook(() => useTool());
    act(() => setTool({ kind: 'dock' }));
    expect(result.current).toEqual({ kind: 'dock' });
    act(() => resetTool());
    expect(result.current).toEqual({ kind: 'select' });
  });

  it('setting the very same tool object again does nothing (the store compares by reference)', () => {
    resetTool();
    const before = getTool();
    setTool(before);
    expect(getTool()).toBe(before);
  });

  it('the presets cover racks and floor blocks', () => {
    expect(RACK_PRESETS.some((p) => p.kind === 'floor')).toBe(true);
    expect(RACK_PRESETS.every((p) => p.bays >= 1 && p.levels >= 1)).toBe(true);
  });
});
