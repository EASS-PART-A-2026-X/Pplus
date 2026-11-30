/*
 * The building itself: floor size, zones and loading docks. Pure edits over the layout, each
 * returning the new layout or the reason it was refused (unit-tested in
 * e2e/unit/warehouse-structure.spec.ts). Racks keep their positions; their zone follows the floor
 * under their centre.
 */
import { fixtureBox, footprint, insideFloor, snap, zoneAt, type Dock, type EditResult, type Layout, type Zone } from './model';

export const FLOOR_MIN = 8;
export const FLOOR_MAX = 200;
const DOCK_W = 3;
const DOCK_MARGIN = DOCK_W / 2;

const HEX = /^#[0-9a-f]{6}$/i;

function reassign(layout: Layout): Layout {
  return {
    ...layout,
    racks: layout.racks.map((r) => {
      const z = zoneAt(layout, r.x, r.z);
      return z && z.id !== r.zoneId ? { ...r, zoneId: z.id } : r;
    }),
  };
}

const overlaps = (a: Zone, b: Zone) => a.x < b.x + b.w && b.x < a.x + a.w && a.z < b.z + b.d && b.z < a.z + a.d;

export function zoneProblem(layout: Layout, z: Zone): string | null {
  if (!z.name.trim()) return 'לאזור צריך שם';
  if (z.name.trim().length > 40) return 'שם האזור ארוך מדי (עד 40 תווים)';
  if (!HEX.test(z.color)) return 'צבע לא תקין';
  if (z.w < 1 || z.d < 1) return 'אזור צריך להיות לפחות מטר על מטר';
  if (z.x < 0 || z.z < 0 || z.x + z.w > layout.width + 1e-9 || z.z + z.d > layout.depth + 1e-9) return 'האזור יוצא מקירות המחסן';
  const hit = layout.zones.find((o) => o.id !== z.id && overlaps(o, z));
  if (hit) return `האזור חופף ל"${hit.name}"`;
  return null;
}

/** Changes the floor. Refused while a rack would end up outside; zones and docks are pulled in. */
export function resizeFloor(layout: Layout, width: number, depth: number): EditResult {
  const w = snap(width);
  const d = snap(depth);
  if (!(w >= FLOOR_MIN && w <= FLOOR_MAX && d >= FLOOR_MIN && d <= FLOOR_MAX))
    return { ok: false, reason: `גודל המחסן: בין ${FLOOR_MIN} ל-${FLOOR_MAX} מ׳ לכל צד` };
  const out = layout.racks.find((r) => !insideFloor({ width: w, depth: d }, footprint(r)));
  if (out) return { ok: false, reason: `המדף ${out.code} יישאר מחוץ לקירות. הזיזו אותו קודם` };
  // Furniture counts too: an office or a pillar must not be stranded outside the new walls.
  const strayFixture = (layout.fixtures ?? []).find((f) => !insideFloor({ width: w, depth: d }, fixtureBox(f)));
  if (strayFixture) return { ok: false, reason: 'פריט ריהוט יישאר מחוץ לקירות. הזיזו אותו קודם' };
  const zones: Zone[] = [];
  for (const z of layout.zones) {
    const nw = Math.min(z.w, w - z.x);
    const nd = Math.min(z.d, d - z.z);
    if (nw < 1 || nd < 1) return { ok: false, reason: `האזור "${z.name}" ייעלם. הקטינו או הזיזו אותו קודם` };
    zones.push(nw === z.w && nd === z.d ? z : { ...z, w: nw, d: nd });
  }
  const docks = layout.docks.map((k) => ({ ...k, x: Math.min(Math.max(k.x, DOCK_MARGIN), w - DOCK_MARGIN) }));
  return { ok: true, layout: reassign({ ...layout, width: w, depth: d, zones, docks }) };
}

export type ZonePatch = Partial<Pick<Zone, 'name' | 'color' | 'x' | 'z' | 'w' | 'd'>>;

export function updateZone(layout: Layout, id: string, patch: ZonePatch): EditResult {
  const z = layout.zones.find((k) => k.id === id);
  if (!z) return { ok: false, reason: 'האזור לא נמצא' };
  const next: Zone = { ...z, ...patch };
  for (const k of ['x', 'z', 'w', 'd'] as const) next[k] = snap(next[k]);
  if (patch.name !== undefined) next.name = patch.name.trim();
  const problem = zoneProblem(layout, next);
  if (problem) return { ok: false, reason: problem };
  return { ok: true, layout: reassign({ ...layout, zones: layout.zones.map((k) => (k.id === id ? next : k)) }) };
}

const ZONE_COLORS = ['#0F6E56', '#3B6FB6', '#7A5BB5', '#B9770E', '#A23B5E', '#2F7F8F', '#6B7A3A', '#8A5A3C'];

/** A new 6 × 4 m zone in the first free spot (scanning the floor), with the next unused letter. */
export function addZone(layout: Layout): EditResult & { id?: string } {
  const used = new Set(layout.zones.map((z) => z.id));
  const id = 'abcdefghijklmnopqrstuvwxyz'.split('').find((c) => !used.has(c)) ?? `z${layout.zones.length + 1}`;
  const color = ZONE_COLORS.find((c) => !layout.zones.some((z) => z.color.toLowerCase() === c.toLowerCase())) ?? ZONE_COLORS[0]!;
  for (const [w, d] of [
    [6, 4],
    [4, 3],
    [2, 2],
  ] as const)
    for (let z = 0.5; z + d <= layout.depth; z += 0.5)
      for (let x = 0.5; x + w <= layout.width; x += 0.5) {
        const zone: Zone = { id, name: `אזור ${id.toUpperCase()}`, color, x, z, w, d };
        if (!zoneProblem(layout, zone)) return { ok: true, id, layout: reassign({ ...layout, zones: [...layout.zones, zone] }) };
      }
  return { ok: false, reason: 'אין מקום פנוי לאזור חדש. הקטינו אזור קיים או הגדילו את המחסן' };
}

export function removeZone(layout: Layout, id: string): EditResult {
  const z = layout.zones.find((k) => k.id === id);
  if (!z) return { ok: false, reason: 'האזור לא נמצא' };
  const inside = layout.racks.filter((r) => zoneAt(layout, r.x, r.z)?.id === id);
  if (inside.length) return { ok: false, reason: `יש באזור ${inside.length === 1 ? 'מדף' : `${inside.length} מדפים`}. הזיזו או הסירו אותם קודם` };
  return { ok: true, layout: { ...layout, zones: layout.zones.filter((k) => k.id !== id) } };
}

export function dockProblem(layout: Layout, dock: Dock): string | null {
  if (!dock.label.trim()) return 'לרמפה צריך שם';
  if (dock.x < DOCK_MARGIN || dock.x > layout.width - DOCK_MARGIN) return 'הרמפה יוצאת מהקיר';
  const hit = layout.docks.find((o) => o.id !== dock.id && Math.abs(o.x - dock.x) < DOCK_W + 0.5);
  if (hit) return `צמוד מדי ל"${hit.label}"`;
  return null;
}

export function updateDock(layout: Layout, id: string, patch: Partial<Pick<Dock, 'label' | 'x'>>): EditResult {
  const k = layout.docks.find((d) => d.id === id);
  if (!k) return { ok: false, reason: 'הרמפה לא נמצאה' };
  const next: Dock = { ...k, ...patch, x: snap(patch.x ?? k.x), label: (patch.label ?? k.label).trim() };
  const problem = dockProblem(layout, next);
  if (problem) return { ok: false, reason: problem };
  return { ok: true, layout: { ...layout, docks: layout.docks.map((d) => (d.id === id ? next : d)) } };
}

/** A dock door in the first free place along the front wall. */
export function addDock(layout: Layout): EditResult {
  const used = new Set(layout.docks.map((d) => d.id));
  let n = layout.docks.length + 1;
  while (used.has(`d${n}`)) n += 1;
  for (let x = DOCK_MARGIN + 1; x <= layout.width - DOCK_MARGIN; x += 0.5) {
    const dock: Dock = { id: `d${n}`, label: `רמפה ${n}`, x };
    if (!dockProblem(layout, dock)) return { ok: true, layout: { ...layout, docks: [...layout.docks, dock] } };
  }
  return { ok: false, reason: 'אין מקום לרמפה נוספת בקיר הקדמי' };
}

export function removeDock(layout: Layout, id: string): EditResult {
  if (!layout.docks.some((d) => d.id === id)) return { ok: false, reason: 'הרמפה לא נמצאה' };
  if (layout.docks.length === 1) return { ok: false, reason: 'צריך לפחות רמפה אחת' };
  return { ok: true, layout: { ...layout, docks: layout.docks.filter((d) => d.id !== id) } };
}
