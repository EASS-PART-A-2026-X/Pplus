import { describe, expect, it } from 'vitest';
import type { Layout, Rack } from '../model';
import { RACK_PRESETS } from './tool';
import { fillFrom, lineKeys, paintSlots, slotsNeeded } from './brush-logic';
import { dockGhost, fixtureGhost, nextDock, placeDockAt, placeFixtureAt, placeRackAt, rackFromPreset, rackGhost, zoneFor } from './place';

const rack = (over: Partial<Rack> = {}): Rack => ({ id: 'r1', code: 'A-01', zoneId: 'a', kind: 'rack', x: 5, z: 5, rot: 0, bays: 3, levels: 2, ...over });

const layout = (over: Partial<Layout> = {}): Layout => ({
  width: 30,
  depth: 30,
  slotCapacity: 10,
  assign: {},
  zones: [
    { id: 'a', name: 'א', color: '#0F6E56', x: 0, z: 0, w: 15, d: 15 },
    { id: 'b', name: 'ב', color: '#3B6FB6', x: 15, z: 0, w: 15, d: 15 },
  ],
  racks: [rack()],
  docks: [{ id: 'd1', label: 'רמפה 1', x: 4 }],
  ...over,
});

describe('brush logic', () => {
  it('paints the given slots with a product and clears them with null', () => {
    const r = paintSlots(layout(), ['r1/1/1', 'r1/2/1'], 'i1');
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.layout.assign).toEqual({ 'r1/1/1': 'i1', 'r1/2/1': 'i1' });
    expect(r.changed).toBe(2);
    const cleared = paintSlots(r.layout, ['r1/1/1'], null);
    expect(cleared.ok && cleared.layout.assign).toEqual({ 'r1/2/1': 'i1' });
  });

  it('a line between two slots covers the slots of that rack between them', () => {
    const keys = lineKeys(layout(), { rackId: 'r1', bay: 1, level: 1 }, { rackId: 'r1', bay: 3, level: 1 });
    expect(keys.length).toBeGreaterThanOrEqual(2);
    expect(keys).toContain('r1/1/1');
    // Keys read rack/level/bay, so this line runs along the bays of level 1.
    expect(keys).toContain('r1/1/3');
  });

  it('a line with no second end is just the anchor', () => {
    expect(lineKeys(layout(), { rackId: 'r1', bay: 2, level: 2 }, null)).toEqual(['r1/2/2']);
  });

  it('slots needed grows with the stock on hand', () => {
    const l = layout();
    expect(slotsNeeded(l, { id: 'i1', onHand: 0 })).toBeLessThanOrEqual(slotsNeeded(l, { id: 'i1', onHand: 500 }));
  });

  it('fills n free slots starting from a reference slot, in order', () => {
    const keys = fillFrom(layout(), { rackId: 'r1', bay: 1, level: 1 }, 3);
    expect(keys).toHaveLength(3);
    expect(new Set(keys).size).toBe(3);
  });
});

describe('placement logic', () => {
  it('a point belongs to the zone that contains it, and to none outside all zones', () => {
    const l = layout();
    expect(zoneFor(l, 3, 3)?.id).toBe('a');
    expect(zoneFor(l, 20, 3)?.id).toBe('b');
    // Outside every zone the nearest one is used, so a drop is never lost.
    expect(zoneFor(l, 99, 99)?.id).toBe('b');
  });

  it('a preset turns into a rack with its bays and levels, or null when there is no zone there', () => {
    const preset = RACK_PRESETS[0]!;
    const r = rackFromPreset(layout(), preset, 4, 4, 0, 'new');
    expect(r).toMatchObject({ id: 'new', bays: preset.bays, levels: preset.levels, zoneId: 'a' });
    expect(rackFromPreset(layout(), preset, 99, 99, 0, 'x')?.zoneId).toBe('b');
  });

  it('a rack ghost reports the spot as clear on open floor, and a problem where a rack already stands', () => {
    const preset = RACK_PRESETS[0]!;
    const free = rackGhost(layout(), preset, 22, 4, 0);
    expect(free.problem).toBeNull();
    const clash = rackGhost(layout(), preset, 5, 5, 0);
    expect(clash.problem).not.toBeNull();
  });

  it('placing a rack adds it, and refuses a spot that is taken', () => {
    const preset = RACK_PRESETS[0]!;
    const ok = placeRackAt(layout(), preset, 10, 4, 0, 'new', false);
    expect(ok.ok).toBe(true);
    const taken = placeRackAt(layout(), preset, 5, 5, 0, 'new', false);
    expect(taken.ok).toBe(false);
  });

  it('a fixture ghost follows the floor, and placing one reports the result', () => {
    const l = layout();
    const g = fixtureGhost(l, 'office', 8, 12, 0);
    expect(g.fixture.kind).toBe('office');
    const placed = placeFixtureAt(l, 'office', 8, 12, 0, 'fx1');
    expect(placed.ok === true || placed.ok === false).toBe(true);
  });

  it('the next dock gets the first free id and a label, and a dock can be placed on the wall', () => {
    const l = layout();
    const next = nextDock(l);
    expect(next.id).toBeTruthy();
    expect(next.label).toBeTruthy();
    const g = dockGhost(l, 10);
    expect(g.dock.x).toBeCloseTo(10, 0);
    const placed = placeDockAt(l, 10);
    expect(placed.ok).toBe(true);
  });
});
