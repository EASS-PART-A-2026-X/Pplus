/*
 * Furniture and landmarks ("fixtures") that help people orient on the map: offices, packing
 * tables, charging stations, pillars, signs … Catalog (names, colours, categories) plus pure edits
 * that return the new layout or the reason they were refused (unit-tested in
 * e2e/unit/warehouse-fixtures.spec.ts). Sizes and the shared collision rules are in model.ts.
 */
import {
  FIXTURE_SIZES,
  boxesOverlap,
  fixtureBox,
  footprint,
  insideFloor,
  snap,
  solidFixtures,
  type EditResult,
  type Fixture,
  type FixtureKind,
  type Layout,
  type Rot,
} from './model';

export type FixtureCategory = 'rooms' | 'work' | 'structure' | 'safety';

export const FIXTURE_CATEGORIES: { id: FixtureCategory; name: string }[] = [
  { id: 'rooms', name: 'חדרים' },
  { id: 'work', name: 'עמדות עבודה' },
  { id: 'structure', name: 'מבנה' },
  { id: 'safety', name: 'בטיחות והכוונה' },
];

/** Name, category and body colour of each kind (3D models are drawn by the furniture module). */
export const FIXTURE_CATALOG: Record<FixtureKind, { name: string; category: FixtureCategory; color: string; labelled?: boolean }> = {
  office: { name: 'משרד', category: 'rooms', color: '#DCE3E8', labelled: true },
  kitchen: { name: 'מטבחון', category: 'rooms', color: '#E6DED2', labelled: true },
  restroom: { name: 'שירותים', category: 'rooms', color: '#DDE6E2' },
  packing: { name: 'שולחן אריזה', category: 'work', color: '#B89A74' },
  scale: { name: 'משקל משטחים', category: 'work', color: '#8C969E' },
  charging: { name: 'עמדת טעינה למלגזות', category: 'work', color: '#3B6FB6' },
  recycling: { name: 'מיחזור ופסולת', category: 'work', color: '#4E7D5B' },
  pillar: { name: 'עמוד', category: 'structure', color: '#A7B0B6' },
  stairs: { name: 'מדרגות', category: 'structure', color: '#9AA4AB' },
  door: { name: 'דלת', category: 'structure', color: '#6B7780' },
  fire: { name: 'עמדת כיבוי', category: 'safety', color: '#B5463C' },
  sign: { name: 'שלט', category: 'safety', color: '#1F5EFF', labelled: true },
};

export const FIXTURE_KINDS = Object.keys(FIXTURE_CATALOG) as FixtureKind[];

export const fixtureName = (f: Pick<Fixture, 'kind' | 'label'>) => f.label?.trim() || FIXTURE_CATALOG[f.kind].name;

/** Why a fixture cannot stand here, or null. Walk-through kinds (signs, doors, fire points) only need the floor. */
export function fixtureProblem(layout: Layout, f: Fixture): string | null {
  const b = fixtureBox(f);
  if (!insideFloor(layout, b)) return 'מחוץ לקירות המחסן';
  if (FIXTURE_SIZES[f.kind].walk) return null;
  const rack = layout.racks.find((r) => boxesOverlap(b, footprint(r), 0.1));
  if (rack) return `עומד על המדף ${rack.code}`;
  const other = solidFixtures(layout).find((o) => o.id !== f.id && boxesOverlap(b, fixtureBox(o), 0));
  if (other) return `חופף ל${fixtureName(other)}`;
  return null;
}

const put = (layout: Layout, f: Fixture): EditResult => {
  const problem = fixtureProblem(layout, f);
  if (problem) return { ok: false, reason: problem };
  const list = layout.fixtures ?? [];
  const exists = list.some((o) => o.id === f.id);
  return { ok: true, layout: { ...layout, fixtures: exists ? list.map((o) => (o.id === f.id ? f : o)) : [...list, f] } };
};

const NO_FIXTURE: EditResult = { ok: false, reason: 'הפריט לא נמצא' };
const find = (layout: Layout, id: string) => (layout.fixtures ?? []).find((f) => f.id === id);

/** Places a fixture with its centre snapped to the grid (pillars and signs to 0.25 m). */
export function addFixture(layout: Layout, kind: FixtureKind, x: number, z: number, rot: Rot, id: string, label?: string): EditResult {
  const step = FIXTURE_SIZES[kind].w < 1 ? 0.25 : 0.5;
  return put(layout, { id, kind, x: snap(x, step), z: snap(z, step), rot, ...(label ? { label } : {}) });
}

export function moveFixture(layout: Layout, id: string, x: number, z: number): EditResult {
  const f = find(layout, id);
  if (!f) return NO_FIXTURE;
  const step = FIXTURE_SIZES[f.kind].w < 1 ? 0.25 : 0.5;
  return put(layout, { ...f, x: snap(x, step), z: snap(z, step) });
}

export function rotateFixture(layout: Layout, id: string): EditResult {
  const f = find(layout, id);
  return f ? put(layout, { ...f, rot: f.rot === 0 ? 90 : 0 }) : NO_FIXTURE;
}

export function relabelFixture(layout: Layout, id: string, label: string): EditResult {
  const f = find(layout, id);
  if (!f) return NO_FIXTURE;
  const t = label.trim();
  if (t.length > 40) return { ok: false, reason: 'הטקסט ארוך מדי (עד 40 תווים)' };
  const next: Fixture = { ...f };
  if (t) next.label = t;
  else delete next.label;
  return { ok: true, layout: { ...layout, fixtures: (layout.fixtures ?? []).map((o) => (o.id === id ? next : o)) } };
}

export function removeFixture(layout: Layout, id: string): EditResult {
  if (!find(layout, id)) return NO_FIXTURE;
  return { ok: true, layout: { ...layout, fixtures: (layout.fixtures ?? []).filter((f) => f.id !== id) } };
}

export const newFixtureId = () => `f-${crypto.randomUUID().slice(0, 8)}`;
