/*
 * Several warehouses ("sites"), each with its own floor plan, and the combined read-only view of
 * all of them side by side. Pure functions plus per-device persistence (unit-tested in
 * e2e/unit/warehouse-sites.spec.ts).
 *
 * Stock: the API reports one on-hand figure per item, not per warehouse (docs/specs/backlog.md,
 * W8). So an item's on-hand is poured over its slots across *all* warehouses, in warehouse order,
 * each slot holding its own warehouse's slot capacity; whatever is left stays on the last slot.
 */
import { DEFAULT_CAPACITY, loadLayout, slotKey, slotsOf, type Item, type Layout, type StockMap } from './model';
import { defaultLayout } from './template';

export interface Site {
  id: string;
  name: string;
  layout: Layout;
}
export interface Sites {
  active: string;
  sites: Site[];
}

/** Joins a site id and a rack id in the combined layout: `s2~a-01`. */
export const SEP = '~';
/** Empty floor between two warehouses in the combined view, metres. */
export const SITE_GAP = 8;

const KEY = 'pplus.warehouse.sites.v1';

const validLayout = (l: unknown): l is Layout => {
  const p = l as Partial<Layout> | null;
  return Boolean(
    p &&
      typeof p.width === 'number' &&
      typeof p.depth === 'number' &&
      Array.isArray(p.racks) &&
      Array.isArray(p.zones) &&
      Array.isArray(p.docks) &&
      p.assign &&
      typeof p.assign === 'object',
  );
};

/** Parses stored sites; drops anything malformed. Null when nothing usable is there. */
export function parseSites(raw: string | null): Sites | null {
  if (!raw) return null;
  try {
    const p = JSON.parse(raw) as Partial<Sites>;
    if (!Array.isArray(p.sites)) return null;
    const sites = p.sites
      .filter((s): s is Site => Boolean(s && typeof s.id === 'string' && typeof s.name === 'string' && validLayout(s.layout)))
      .map((s) => ({ ...s, layout: { ...s.layout, slotCapacity: Number(s.layout.slotCapacity) > 0 ? Number(s.layout.slotCapacity) : DEFAULT_CAPACITY } }));
    if (!sites.length) return null;
    const active = sites.some((s) => s.id === p.active) ? p.active! : sites[0]!.id;
    return { active, sites };
  } catch {
    return null;
  }
}

/** Stored sites, or the single plan saved before warehouses existed (as the first site). */
export function loadSites(firstName = 'מחסן ראשי'): Sites | null {
  let raw: string | null = null;
  try {
    raw = localStorage.getItem(KEY);
  } catch {
    return null;
  }
  const parsed = parseSites(raw);
  if (parsed) return parsed;
  const legacy = loadLayout();
  return legacy ? { active: 's1', sites: [{ id: 's1', name: firstName, layout: legacy }] } : null;
}

export function saveSites(s: Sites): boolean {
  try {
    localStorage.setItem(KEY, JSON.stringify(s));
    return true;
  } catch {
    return false;
  }
}

export const activeSite = (s: Sites) => s.sites.find((x) => x.id === s.active) ?? s.sites[0]!;

/* ── Managing the list ─────────────────────────────────────────────────── */

export type NewSiteKind = 'template' | 'empty' | 'copy';

export function emptyLayout(): Layout {
  return {
    width: 30,
    depth: 20,
    slotCapacity: DEFAULT_CAPACITY,
    assign: {},
    zones: [{ id: 'a', name: 'אזור A', color: '#0F6E56', x: 1, z: 1, w: 28, d: 17 }],
    racks: [],
    docks: [{ id: 'd1', label: 'רמפה 1', x: 4 }],
  };
}

function nextId(s: Sites) {
  const used = new Set(s.sites.map((x) => x.id));
  let n = s.sites.length + 1;
  while (used.has(`s${n}`)) n += 1;
  return `s${n}`;
}

function nextName(s: Sites) {
  const used = new Set(s.sites.map((x) => x.name));
  let n = s.sites.length + 1;
  while (used.has(`מחסן ${n}`)) n += 1;
  return `מחסן ${n}`;
}

/**
 * Adds a warehouse and makes it active: from the sample template, an empty floor, or a copy of
 * another warehouse's racks and zones (without its products — a copy is a new building).
 */
export function addSite(s: Sites, kind: NewSiteKind, from?: Layout, name?: string): Sites {
  const id = nextId(s);
  const base = kind === 'template' ? defaultLayout() : kind === 'empty' || !from ? emptyLayout() : structuredClone(from);
  const layout: Layout = { ...base, assign: {}, sites: undefined };
  delete layout.sites;
  return { active: id, sites: [...s.sites, { id, name: name?.trim() || nextName(s), layout }] };
}

export type SitesResult = { ok: true; sites: Sites } | { ok: false; reason: string };

export function renameSite(s: Sites, id: string, name: string): SitesResult {
  const n = name.trim();
  if (!n) return { ok: false, reason: 'למחסן צריך שם' };
  if (n.length > 40) return { ok: false, reason: 'השם ארוך מדי (עד 40 תווים)' };
  if (s.sites.some((x) => x.id !== id && x.name === n)) return { ok: false, reason: 'כבר יש מחסן בשם הזה' };
  return { ok: true, sites: { ...s, sites: s.sites.map((x) => (x.id === id ? { ...x, name: n } : x)) } };
}

export function removeSite(s: Sites, id: string): SitesResult {
  if (s.sites.length === 1) return { ok: false, reason: 'צריך לפחות מחסן אחד' };
  if (!s.sites.some((x) => x.id === id)) return { ok: false, reason: 'המחסן לא נמצא' };
  const sites = s.sites.filter((x) => x.id !== id);
  return { ok: true, sites: { active: s.active === id ? sites[0]!.id : s.active, sites } };
}

/** Replaces one warehouse's plan (after a save). */
export const withLayout = (s: Sites, id: string, layout: Layout): Sites => ({
  ...s,
  sites: s.sites.map((x) => (x.id === id ? { ...x, layout } : x)),
});

/* ── Stock across warehouses ───────────────────────────────────────────── */

/** Per-warehouse slot quantities, pouring each item over its slots in all warehouses in order. */
export function stockAcross(sites: Site[], items: Item[]): Map<string, StockMap> {
  const out = new Map<string, StockMap>(sites.map((s) => [s.id, {}]));
  const slots = new Map<string, { site: Site; key: string }[]>();
  for (const site of sites)
    for (const r of site.layout.racks)
      for (const ref of slotsOf(r)) {
        const key = slotKey(ref);
        const id = site.layout.assign[key];
        if (!id) continue;
        let list = slots.get(id);
        if (!list) slots.set(id, (list = []));
        list.push({ site, key });
      }
  for (const it of items) {
    const list = slots.get(it.id);
    if (!list || it.onHand <= 0) continue;
    let left = it.onHand;
    list.forEach(({ site, key }, i) => {
      if (left <= 0) return;
      const cap = site.layout.slotCapacity;
      const qty = i === list.length - 1 ? left : Math.min(cap, left);
      out.get(site.id)![key] = { itemId: it.id, qty, capacity: cap };
      left -= qty;
    });
  }
  return out;
}

/** Items that have a slot in any warehouse other than `exceptId`. */
export function placedElsewhere(sites: Site[], exceptId: string): Set<string> {
  return new Set(sites.filter((s) => s.id !== exceptId).flatMap((s) => Object.values(s.layout.assign)));
}

/** Warehouses that hold a slot for the item. */
export const sitesWithItem = (sites: Site[], itemId: string) => sites.filter((s) => Object.values(s.layout.assign).includes(itemId));

/* ── The combined view ─────────────────────────────────────────────────── */

/** Splits a combined rack id back into its warehouse and rack. */
export function splitRackId(id: string): { siteId: string; rackId: string } | null {
  const i = id.indexOf(SEP);
  return i < 0 ? null : { siteId: id.slice(0, i), rackId: id.slice(i + 1) };
}

/**
 * All warehouses side by side along x, SITE_GAP apart, as one read-only layout: ids prefixed with
 * the warehouse id, zone names prefixed with the warehouse name, `sites` describing each floor.
 */
export function combine(sites: Site[]): Layout {
  const out: Layout = { width: 0, depth: 0, zones: [], racks: [], docks: [], fixtures: [], assign: {}, slotCapacity: sites[0]?.layout.slotCapacity ?? DEFAULT_CAPACITY, sites: [] };
  let x0 = 0;
  for (const { id, name, layout: l } of sites) {
    const p = (k: string) => `${id}${SEP}${k}`;
    out.sites!.push({ id, name, x: x0, w: l.width, d: l.depth });
    out.zones.push(...l.zones.map((z) => ({ ...z, id: p(z.id), name: `${name} · ${z.name}`, x: z.x + x0 })));
    out.racks.push(...l.racks.map((r) => ({ ...r, id: p(r.id), zoneId: p(r.zoneId), x: r.x + x0 })));
    out.docks.push(...l.docks.map((d) => ({ ...d, id: p(d.id), x: d.x + x0 })));
    out.fixtures!.push(...(l.fixtures ?? []).map((f) => ({ ...f, id: p(f.id), x: f.x + x0 })));
    for (const [k, v] of Object.entries(l.assign)) out.assign[p(k)] = v;
    out.depth = Math.max(out.depth, l.depth);
    x0 += l.width + SITE_GAP;
  }
  out.width = Math.max(0, x0 - SITE_GAP);
  return out;
}

/** The combined view's stock: each warehouse's stock with its keys prefixed. */
export function combineStock(perSite: Map<string, StockMap>): StockMap {
  const out: StockMap = {};
  for (const [id, st] of perSite) for (const [k, v] of Object.entries(st)) out[`${id}${SEP}${k}`] = v;
  return out;
}
