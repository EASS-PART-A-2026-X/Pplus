/*
 * Warehouse map model: the physical floor, its racks, and which item lives in which slot.
 *
 * Pure data and pure functions only — no three.js, no React — so the rules (snapping, collisions,
 * what may be resized or removed, how stock spreads over slots) are unit-tested in isolation
 * (e2e/unit/warehouse.spec.ts).
 *
 * What is real and what is not (docs/specs/backlog.md, "Warehouse map"):
 *   - Items and their on-hand quantities come from the API (`/items`, `stat.on_hand_display`).
 *   - The backend keeps one balance per item per location and has no geometry, so the floor plan
 *     and the item → slot assignment are a plan kept on this device. Per-slot quantities are
 *     therefore derived: an item's on-hand is poured into its slots in order (`distribute`).
 *
 * Units: metres on the floor plane. x runs along the warehouse width, z along its depth, y is up.
 * A rack's (x, z) is its centre. Levels and bays are 1-based; level 1 is on the floor.
 * Quantities are in the item's display unit.
 */

export type ZoneId = string;
export type RackId = string;
export type Rot = 0 | 90;
export type RackKind = 'rack' | 'floor';

export interface Zone {
  id: ZoneId;
  name: string;
  /** Tint used on the floor and in "by zone" colouring. */
  color: string;
  x: number;
  z: number;
  w: number;
  d: number;
}

export interface Rack {
  id: RackId;
  code: string;
  zoneId: ZoneId;
  kind: RackKind;
  x: number;
  z: number;
  rot: Rot;
  bays: number;
  levels: number;
}

/** The slice of a catalog item the map needs (mapped from the API in the page). */
export interface Item {
  id: string;
  sku: string;
  name: string;
  /** Display unit code, e.g. `carton`. */
  unit: string;
  onHand: number;
  /** Available is below the reorder point (same rule as the items list). */
  low: boolean;
  /** Map colour `#rrggbb` chosen on this device (looks.ts); unset → the scene's kraft shade. */
  color?: string;
  /** How the pallet is packed on the map (looks.ts); unset → cartons. */
  pack?: import('./looks').Pack;
}

/** Packaging shown on the map; defined with the per-device looks (type-only, no React here). */
export type { Pack } from './looks';

export interface SlotStock {
  itemId: string;
  qty: number;
  capacity: number;
}
export type StockMap = Record<string, SlotStock>;

export interface Dock {
  id: string;
  label: string;
  x: number;
}

export interface Layout {
  width: number;
  depth: number;
  zones: Zone[];
  racks: Rack[];
  docks: Dock[];
  /** slotKey → item id. The putaway plan: where each item belongs. */
  assign: Record<string, string>;
  /** How much one slot (a pallet position) holds, in display units. */
  slotCapacity: number;
  /**
   * Set only on the combined, read-only view of several warehouses: each warehouse's floor as a
   * strip along x (its own slab, walls and docks). Racks, zones and docks are already offset.
   */
  sites?: SiteArea[];
  /** Furniture and landmarks for orientation (offices, tables, pillars, signs …). Optional: older plans have none. */
  fixtures?: Fixture[];
}

/* ── Furniture (fixtures) ──────────────────────────────────────────────── */

export type FixtureKind =
  | 'office'
  | 'packing'
  | 'charging'
  | 'pillar'
  | 'stairs'
  | 'kitchen'
  | 'restroom'
  | 'scale'
  | 'recycling'
  | 'fire'
  | 'door'
  | 'sign';

export interface Fixture {
  id: string;
  kind: FixtureKind;
  /** Centre on the floor, metres. */
  x: number;
  z: number;
  rot: Rot;
  /** Free text: an office's name, a sign's words. */
  label?: string;
}

/**
 * Footprint (w along x, d along z when unrotated) and height of each kind, metres. `walk` kinds
 * are flat or tiny and do not block an aisle (a sign, a fire point on the wall, a door marker).
 * Names, colours and 3D models live in fixtures.ts; this is the part the rules need.
 */
export const FIXTURE_SIZES: Record<FixtureKind, { w: number; d: number; h: number; walk?: boolean }> = {
  office: { w: 4, d: 3, h: 2.6 },
  packing: { w: 2, d: 1, h: 0.9 },
  charging: { w: 2, d: 2, h: 1.6 },
  pillar: { w: 0.5, d: 0.5, h: 6 },
  stairs: { w: 1.2, d: 3, h: 3 },
  kitchen: { w: 3, d: 2.5, h: 2.6 },
  restroom: { w: 2.5, d: 2, h: 2.6 },
  scale: { w: 1.5, d: 1.5, h: 0.1 },
  recycling: { w: 1.5, d: 1, h: 1.2 },
  fire: { w: 0.4, d: 0.4, h: 1.2, walk: true },
  door: { w: 1.2, d: 0.3, h: 2.1, walk: true },
  sign: { w: 0.4, d: 0.4, h: 2.2, walk: true },
};

export function fixtureBox(f: Pick<Fixture, 'kind' | 'x' | 'z' | 'rot'>): Box {
  const s = FIXTURE_SIZES[f.kind];
  const w = f.rot === 0 ? s.w : s.d;
  const d = f.rot === 0 ? s.d : s.w;
  return { minX: f.x - w / 2, maxX: f.x + w / 2, minZ: f.z - d / 2, maxZ: f.z + d / 2 };
}

/** Fixtures that take floor space (everything but wall-mounted markers and signs). */
export const solidFixtures = (layout: Pick<Layout, 'fixtures'>) => (layout.fixtures ?? []).filter((f) => !FIXTURE_SIZES[f.kind].walk);

/** One warehouse's floor inside a combined layout. */
export interface SiteArea {
  id: string;
  name: string;
  /** Left edge of this warehouse's floor in the combined layout. */
  x: number;
  w: number;
  d: number;
}

export interface SlotRef {
  rackId: RackId;
  level: number;
  bay: number;
}

/* ── Geometry constants ────────────────────────────────────────────────── */

export const BAY_W = 1.35; // one EUR pallet plus clearance
export const RACK_D = 1.1;
export const LEVEL_H = 1.5;
export const SNAP = 0.5;
/** Minimum walkway kept between two racks, so the aisle survives an edit. */
export const MIN_GAP = 0.2;
export const MAX_BAYS = 14;
export const MAX_LEVELS = 6;
export const DEFAULT_CAPACITY = 40;

/* ── Keys and codes ────────────────────────────────────────────────────── */

export const slotKey = (s: SlotRef) => `${s.rackId}/${s.level}/${s.bay}`;

export function parseSlotKey(key: string): SlotRef | null {
  const [rackId, l, b] = key.split('/');
  const level = Number(l);
  const bay = Number(b);
  if (!rackId || !Number.isInteger(level) || !Number.isInteger(bay)) return null;
  return { rackId, level, bay };
}

/** Human code printed on the shelf label: rack A-01, level 2, bay 3 → "A-01-2-03". */
export const slotCode = (rack: Pick<Rack, 'code'>, level: number, bay: number) =>
  `${rack.code}-${level}-${String(bay).padStart(2, '0')}`;

/* ── Footprints, snapping, collisions ──────────────────────────────────── */

export interface Box {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

export function rackSize(r: Pick<Rack, 'bays' | 'rot'>) {
  const len = r.bays * BAY_W;
  return r.rot === 0 ? { w: len, d: RACK_D } : { w: RACK_D, d: len };
}

export function footprint(r: Pick<Rack, 'x' | 'z' | 'bays' | 'rot'>): Box {
  const { w, d } = rackSize(r);
  return { minX: r.x - w / 2, maxX: r.x + w / 2, minZ: r.z - d / 2, maxZ: r.z + d / 2 };
}

export const snap = (v: number, step = SNAP) => Math.round(v / step) * step;

export function boxesOverlap(a: Box, b: Box, gap = MIN_GAP) {
  return a.minX < b.maxX + gap && b.minX < a.maxX + gap && a.minZ < b.maxZ + gap && b.minZ < a.maxZ + gap;
}

export function insideFloor(layout: Pick<Layout, 'width' | 'depth'>, b: Box) {
  return b.minX >= 0 && b.minZ >= 0 && b.maxX <= layout.width && b.maxZ <= layout.depth;
}

/** Why a rack cannot stand where it is, or null if it can. */
export function placementProblem(layout: Layout, rack: Rack): string | null {
  const fp = footprint(rack);
  if (!insideFloor(layout, fp)) return 'מחוץ לקירות המחסן';
  const hit = layout.racks.find((o) => o.id !== rack.id && boxesOverlap(fp, footprint(o)));
  if (hit) return `צמוד מדי ל-${hit.code} — צריך להשאיר מעבר`;
  const fx = solidFixtures(layout).find((f) => boxesOverlap(fp, fixtureBox(f), 0.1));
  if (fx) return 'עומד על ריהוט או עמוד — הזיזו אחד מהם';
  return null;
}

/** The zone whose floor holds the point (racks may cross a zone's edge; the centre decides). */
export function zoneAt(layout: Pick<Layout, 'zones'>, x: number, z: number): Zone | undefined {
  return layout.zones.find((zn) => x >= zn.x && x <= zn.x + zn.w && z >= zn.z && z <= zn.z + zn.d);
}

/* ── Slots and stock ───────────────────────────────────────────────────── */

/** Every slot of a rack, bottom level first, bay 1 first — also the order stock is poured in. */
export function slotsOf(rack: Pick<Rack, 'id' | 'levels' | 'bays'>): SlotRef[] {
  const out: SlotRef[] = [];
  for (let level = 1; level <= rack.levels; level++)
    for (let bay = 1; bay <= rack.bays; bay++) out.push({ rackId: rack.id, level, bay });
  return out;
}

/** An item's slots in pour order: rack order of the layout, then level, then bay. */
export function slotsOfItem(layout: Layout, itemId: string): SlotRef[] {
  return layout.racks.flatMap((r) => slotsOf(r).filter((s) => layout.assign[slotKey(s)] === itemId));
}

/**
 * Per-slot quantities, derived. Each item's on-hand fills its slots in order, a full slot at a
 * time; whatever does not fit stays on the last slot (so totals always add up to the ledger).
 * A slot whose item has run dry is absent from the map: assigned, but empty.
 */
export function distribute(layout: Layout, items: Item[]): StockMap {
  const out: StockMap = {};
  const cap = layout.slotCapacity;
  for (const it of items) {
    if (it.onHand <= 0) continue;
    const slots = slotsOfItem(layout, it.id);
    let left = it.onHand;
    slots.forEach((s, i) => {
      if (left <= 0) return;
      const qty = i === slots.length - 1 ? left : Math.min(cap, left);
      out[slotKey(s)] = { itemId: it.id, qty, capacity: cap };
      left -= qty;
    });
  }
  return out;
}

export interface Placement {
  item: Item;
  slots: SlotRef[];
  low: boolean;
  /** Has stock but no slot on the map. */
  unplaced: boolean;
  /** More stock than its slots hold. */
  overflow: number;
}

export function placements(layout: Layout, items: Item[]): Placement[] {
  return items.map((item) => {
    const slots = slotsOfItem(layout, item.id);
    return {
      item,
      slots,
      low: item.low,
      unplaced: item.onHand > 0 && slots.length === 0,
      overflow: slots.length ? Math.max(0, item.onHand - slots.length * layout.slotCapacity) : 0,
    };
  });
}

export interface Fill {
  slots: number;
  assigned: number;
  occupied: number;
  /** occupied / slots, 0..1. */
  ratio: number;
}

export function fillOf(layout: Layout, stock: StockMap, racks: Rack[]): Fill {
  let slots = 0;
  let assigned = 0;
  let occupied = 0;
  for (const r of racks)
    for (const s of slotsOf(r)) {
      const k = slotKey(s);
      slots += 1;
      if (layout.assign[k]) assigned += 1;
      if (stock[k]) occupied += 1;
    }
  return { slots, assigned, occupied, ratio: slots ? occupied / slots : 0 };
}

/** Lower-case, one kind of quote (ASCII, gershayim and curly quotes are typed interchangeably in Hebrew), single spaces. */
const searchText = (s: string) =>
  s
    .toLowerCase()
    .replace(/[״“”]/g, '"')
    .replace(/[׳‘’]/g, "'")
    .replace(/\s+/g, ' ')
    .trim();

/** Item search by name or SKU: every word of the query must appear somewhere in the name or SKU, in any order. */
export function matchItems(items: Item[], query: string): Item[] {
  const words = searchText(query).split(' ').filter(Boolean);
  if (!words.length) return [];
  return items.filter((i) => {
    const hay = `${searchText(i.name)} ${searchText(i.sku)}`;
    return words.every((w) => hay.includes(w));
  });
}

/* ── Edits (each returns a new layout or the reason it was refused) ────── */

export type EditResult = { ok: true; layout: Layout } | { ok: false; reason: string };

const withRack = (layout: Layout, rack: Rack): Layout => ({
  ...layout,
  racks: layout.racks.map((r) => (r.id === rack.id ? rack : r)),
});

function place(layout: Layout, rack: Rack): EditResult {
  const problem = placementProblem(layout, rack);
  if (problem) return { ok: false, reason: problem };
  const zone = zoneAt(layout, rack.x, rack.z);
  return { ok: true, layout: withRack(layout, zone ? { ...rack, zoneId: zone.id } : rack) };
}

export const findRack = (layout: Layout, id: RackId) => layout.racks.find((r) => r.id === id);
export const NO_RACK: EditResult = { ok: false, reason: 'המדף לא נמצא' };

export function moveRack(layout: Layout, id: RackId, x: number, z: number): EditResult {
  const r = findRack(layout, id);
  return r ? place(layout, { ...r, x: snap(x), z: snap(z) }) : NO_RACK;
}

export function rotateRack(layout: Layout, id: RackId): EditResult {
  const r = findRack(layout, id);
  return r ? place(layout, { ...r, rot: r.rot === 0 ? 90 : 0 }) : NO_RACK;
}

export function assignedBeyond(layout: Layout, r: Rack, bays: number, levels: number) {
  return slotsOf(r).some((s) => (s.bay > bays || s.level > levels) && layout.assign[slotKey(s)]);
}

export const maxLevels = (kind: RackKind) => (kind === 'floor' ? 3 : MAX_LEVELS);

export function resizeRack(layout: Layout, id: RackId, bays: number, levels: number): EditResult {
  const r = findRack(layout, id);
  if (!r) return NO_RACK;
  if (bays < 1 || bays > MAX_BAYS) return { ok: false, reason: `אפשר בין 1 ל-${MAX_BAYS} תאים` };
  if (levels < 1 || levels > maxLevels(r.kind)) return { ok: false, reason: `אפשר בין 1 ל-${maxLevels(r.kind)} קומות` };
  if (assignedBeyond(layout, r, bays, levels))
    return { ok: false, reason: 'יש מוצרים משובצים בתאים שיוסרו. פנו אותם קודם' };
  return place(layout, { ...r, bays, levels });
}

export function removeRack(layout: Layout, id: RackId): EditResult {
  const r = findRack(layout, id);
  if (!r) return NO_RACK;
  if (assignedBeyond(layout, r, 0, 0)) return { ok: false, reason: 'יש מוצרים משובצים במדף. פנו אותם קודם' };
  return { ok: true, layout: { ...layout, racks: layout.racks.filter((x) => x.id !== id) } };
}

export function nextCode(layout: Layout, zone: Zone) {
  const prefix = layout.racks.find((r) => r.zoneId === zone.id)?.code.split('-')[0] ?? zone.id.toUpperCase();
  const used = new Set(layout.racks.map((r) => r.code));
  for (let n = 1; ; n++) {
    const code = `${prefix}-${String(n).padStart(2, '0')}`;
    if (!used.has(code)) return code;
  }
}

/** Adds a rack in the first free, snapped spot inside the zone (scanning row by row). */
export function addRack(layout: Layout, zoneId: ZoneId, kind: RackKind, id: RackId): EditResult {
  const zone = layout.zones.find((z) => z.id === zoneId);
  if (!zone) return { ok: false, reason: 'האזור לא נמצא' };
  const base: Omit<Rack, 'x' | 'z'> = {
    id,
    code: nextCode(layout, zone),
    zoneId,
    kind,
    rot: 0,
    bays: kind === 'floor' ? 3 : 4,
    levels: kind === 'floor' ? 1 : 3,
  };
  const { w, d } = rackSize(base);
  for (let z = snap(zone.z + d / 2 + SNAP); z + d / 2 <= zone.z + zone.d; z += SNAP)
    for (let x = snap(zone.x + w / 2 + SNAP); x + w / 2 <= zone.x + zone.w; x += SNAP) {
      const rack = { ...base, x, z };
      if (!placementProblem(layout, rack)) return { ok: true, layout: { ...layout, racks: [...layout.racks, rack] } };
    }
  return { ok: false, reason: 'אין מקום פנוי באזור הזה' };
}

function hasSlot(layout: Layout, ref: SlotRef) {
  const r = findRack(layout, ref.rackId);
  return Boolean(r && ref.level >= 1 && ref.level <= r.levels && ref.bay >= 1 && ref.bay <= r.bays);
}

/** Puts an item in a slot, or clears the slot with `null`. */
export function assignSlot(layout: Layout, ref: SlotRef, itemId: string | null): EditResult {
  if (!hasSlot(layout, ref)) return { ok: false, reason: 'התא לא נמצא' };
  const assign = { ...layout.assign };
  if (itemId) assign[slotKey(ref)] = itemId;
  else delete assign[slotKey(ref)];
  return { ok: true, layout: { ...layout, assign } };
}

/**
 * Gives every item that holds stock but has no slot enough free slots for its quantity, walking
 * racks in layout order so one item stays together. Items that do not fit are left unplaced.
 */
export function autoPlace(layout: Layout, items: Item[]): { layout: Layout; placed: number; left: number } {
  const assign = { ...layout.assign };
  const free = layout.racks.flatMap(slotsOf).filter((s) => !assign[slotKey(s)]);
  const taken = new Set(Object.values(assign));
  let placed = 0;
  let left = 0;
  for (const it of [...items].sort((a, b) => a.sku.localeCompare(b.sku))) {
    if (it.onHand <= 0 || taken.has(it.id)) continue;
    const need = Math.max(1, Math.ceil(it.onHand / layout.slotCapacity));
    if (free.length < need) {
      left += 1;
      continue;
    }
    for (const s of free.splice(0, need)) assign[slotKey(s)] = it.id;
    placed += 1;
  }
  return { layout: { ...layout, assign }, placed, left };
}

/** Drops assignments that point at slots or items that no longer exist. */
export function prune(layout: Layout, itemIds: Set<string>): Layout {
  const entries = Object.entries(layout.assign).filter(([k, id]) => {
    const ref = parseSlotKey(k);
    return ref !== null && hasSlot(layout, ref) && itemIds.has(id);
  });
  return entries.length === Object.keys(layout.assign).length ? layout : { ...layout, assign: Object.fromEntries(entries) };
}

/* ── Persistence of the plan (per device until the API can hold it) ───── */

const STORE_KEY = 'pplus.warehouse.layout.v2';

export function loadLayout(): Layout | null {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    if (!raw) return null;
    const p = JSON.parse(raw) as Partial<Layout>;
    if (!Array.isArray(p.racks) || !Array.isArray(p.zones) || !Array.isArray(p.docks)) return null;
    if (typeof p.width !== 'number' || typeof p.depth !== 'number' || typeof p.assign !== 'object' || !p.assign) return null;
    return { ...(p as Layout), slotCapacity: Number(p.slotCapacity) > 0 ? Number(p.slotCapacity) : DEFAULT_CAPACITY };
  } catch {
    return null;
  }
}

export function saveLayout(layout: Layout): boolean {
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(layout));
    return true;
  } catch {
    return false;
  }
}
