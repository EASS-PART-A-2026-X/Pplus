/*
 * Pure placement rules for the build bar's ghost: where a new rack, fixture or dock would land
 * for a floor point, whether it fits, and the edit that puts it there. No three.js, no React
 * (unit-tested in e2e/unit/warehouse-place.spec.ts).
 */
import { addFixture, fixtureProblem } from '../fixtures';
import {
  FIXTURE_SIZES,
  nextCode,
  placementProblem,
  snap,
  zoneAt,
  type Dock,
  type EditResult,
  type Fixture,
  type FixtureKind,
  type Layout,
  type Rack,
  type Rot,
  type Zone,
} from '../model';
import { dockProblem } from '../structure';
import { aisleWarning, magnet, type Guide } from '../tools';
import type { RackPreset } from './tool';

/** Half the width of a dock door (structure.ts keeps a 3 m opening). */
export const DOCK_HALF = 1.5;

const GHOST = '__ghost__';

/** Distance from a point to a zone's rectangle (0 inside). */
function zoneDistance(zn: Zone, x: number, z: number) {
  const dx = Math.max(zn.x - x, 0, x - (zn.x + zn.w));
  const dz = Math.max(zn.z - z, 0, z - (zn.z + zn.d));
  return Math.hypot(dx, dz);
}

/** The zone a rack centred at (x, z) belongs to: the one under it, else the nearest, else none. */
export function zoneFor(layout: Pick<Layout, 'zones'>, x: number, z: number): Zone | undefined {
  const under = zoneAt(layout, x, z);
  if (under) return under;
  let best: Zone | undefined;
  let bestD = Infinity;
  for (const zn of layout.zones) {
    const d = zoneDistance(zn, x, z);
    if (d < bestD) {
      best = zn;
      bestD = d;
    }
  }
  return best;
}

/** The rack a preset would become at (x, z): zone and next free code of that zone filled in. */
export function rackFromPreset(layout: Layout, preset: RackPreset, x: number, z: number, rot: Rot, id: string): Rack | null {
  const zone = zoneFor(layout, x, z);
  if (!zone) return null;
  return { id, code: nextCode(layout, zone), zoneId: zone.id, kind: preset.kind, x, z, rot, bays: preset.bays, levels: preset.levels };
}

export interface RackGhost {
  rack: Rack | null;
  /** Why it cannot stand here, or null. */
  problem: string | null;
  /** Fits, but the aisle beside it is narrow for a forklift. */
  note: string | null;
  /** Alignment lines the magnet snapped to. */
  guides: Guide[];
}

/**
 * The ghost of a preset under the pointer: snapped to the grid, then pulled onto neighbouring
 * racks' edges and centre lines (tools.magnet) so a new rack lines up with its row.
 */
export function rackGhost(layout: Layout, preset: RackPreset, px: number, pz: number, rot: Rot): RackGhost {
  const base = rackFromPreset(layout, preset, snap(px), snap(pz), rot, GHOST);
  if (!base) return { rack: null, problem: 'אין אזורים במחסן. ציירו אזור קודם', note: null, guides: [] };
  const m = magnet(layout, base, base.x, base.z);
  // The zone (and so the code) follows the magnet's final centre.
  const rack = rackFromPreset(layout, preset, m.x, m.z, rot, GHOST)!;
  const problem = placementProblem(layout, rack);
  return { rack, problem, note: problem ? null : aisleWarning(layout, rack), guides: problem ? [] : m.guides };
}

/**
 * Adds a rack from a preset centred at (x, z). Snaps to the grid unless `exact` (a position the
 * ghost already magnet-aligned), refuses a spot `placementProblem` rejects, takes the zone under
 * the centre (or the nearest one) and the next free code there.
 */
export function placeRackAt(layout: Layout, preset: RackPreset, x: number, z: number, rot: Rot, id: string, exact = false): EditResult {
  const rack = rackFromPreset(layout, preset, exact ? x : snap(x), exact ? z : snap(z), rot, id);
  if (!rack) return { ok: false, reason: 'אין אזורים במחסן. ציירו אזור קודם' };
  const problem = placementProblem(layout, rack);
  if (problem) return { ok: false, reason: problem };
  return { ok: true, layout: { ...layout, racks: [...layout.racks, rack] } };
}

/** Grid step a fixture snaps to (small kinds — pillars, signs — to 0.25 m), as fixtures.addFixture does. */
export const fixtureStep = (kind: FixtureKind) => (FIXTURE_SIZES[kind].w < 1 ? 0.25 : 0.5);

export function fixtureGhost(layout: Layout, kind: FixtureKind, px: number, pz: number, rot: Rot): { fixture: Fixture; problem: string | null } {
  const step = fixtureStep(kind);
  const fixture: Fixture = { id: GHOST, kind, x: snap(px, step), z: snap(pz, step), rot };
  return { fixture, problem: fixtureProblem(layout, fixture) };
}

export const placeFixtureAt = (layout: Layout, kind: FixtureKind, x: number, z: number, rot: Rot, id: string): EditResult =>
  addFixture(layout, kind, x, z, rot, id);

/** The next unused dock id and its default label ("רמפה N"). */
export function nextDock(layout: Pick<Layout, 'docks'>): { id: string; label: string } {
  const used = new Set(layout.docks.map((d) => d.id));
  let n = layout.docks.length + 1;
  while (used.has(`d${n}`)) n += 1;
  return { id: `d${n}`, label: `רמפה ${n}` };
}

/** A dock door slides along the front wall (z = depth): x snapped and kept inside the wall. */
export function dockGhost(layout: Layout, px: number): { dock: Dock; problem: string | null } {
  const { id, label } = nextDock(layout);
  const x = Math.min(Math.max(snap(px), DOCK_HALF), layout.width - DOCK_HALF);
  const dock: Dock = { id, label, x };
  return { dock, problem: dockProblem(layout, dock) };
}

/** Adds a dock door on the front wall at x (snapped). `id` defaults to the next free one. */
export function placeDockAt(layout: Layout, x: number, id?: string): EditResult {
  const next = nextDock(layout);
  const dock: Dock = { id: id ?? next.id, label: next.label, x: snap(x) };
  const problem = dockProblem(layout, dock);
  if (problem) return { ok: false, reason: problem };
  return { ok: true, layout: { ...layout, docks: [...layout.docks, dock] } };
}
