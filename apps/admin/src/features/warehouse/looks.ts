import { useCallback, useSyncExternalStore } from 'react';

/*
 * How a product looks on the warehouse map: its colour and how its pallet is packed.
 *
 * Like the floor plan, this is kept on this device until the API can hold it (docs/specs/backlog.md,
 * "Warehouse map"). Only the user's overrides are stored; anything left out falls back to the
 * defaults (kraft colour from the scene, packaging from the item's display unit — `defaultPack`).
 *
 * The parsing and the defaults are pure and unit-tested (e2e/unit/warehouse-looks.spec.ts); the
 * store is a tiny module-level external store so every component that calls `useLooks()` sees the
 * same state, and other tabs pick changes up through the `storage` event.
 */

/** What sits on the pallet: cartons, loose sacks, or small bags shrink-wrapped into one bundle. */
export type Pack = 'carton' | 'bag' | 'wrapped';
export const PACKS: readonly Pack[] = ['carton', 'bag', 'wrapped'];

export interface Look {
  /** `#rrggbb`; unset means the scene's default kraft shade. */
  color?: string;
  pack?: Pack;
}
export type Looks = Record<string, Look>;

export const LOOKS_KEY = 'pplus.warehouse.looks.v1';

/** The map's own kraft, the default carton colour. */
export const KRAFT = '#C9A47C';

/**
 * Colours that read well under the map's lighting and next to its slate steel and amber warnings:
 * muted, mid-to-light values, no pure primaries. Amber is left out on purpose (it means "low stock").
 */
export const PALETTE: readonly { hex: string; name: string }[] = [
  { hex: KRAFT, name: 'קרטון חום' },
  { hex: '#9C7A54', name: 'חום כהה' },
  { hex: '#E6E1D6', name: 'לבן שק' },
  { hex: '#9DAAA4', name: 'אפור' },
  { hex: '#3A4148', name: 'שחור פחם' },
  { hex: '#4F9A7F', name: 'ירוק' },
  { hex: '#5B7FA3', name: 'כחול פלדה' },
  { hex: '#93BCD2', name: 'תכלת' },
  { hex: '#B5584C', name: 'אדום לבנה' },
  { hex: '#8574A8', name: 'סגול' },
];

const HEX = /^#[0-9a-f]{6}$/i;
export const isHex = (v: unknown): v is string => typeof v === 'string' && HEX.test(v);
export const isPack = (v: unknown): v is Pack => typeof v === 'string' && (PACKS as readonly string[]).includes(v);

/** Packaging a product most likely has, from its display unit code (seed units: unit, roll, carton, pallet, kg). */
export function defaultPack(unitCode: string): Pack {
  const u = unitCode.trim().toLowerCase();
  if (/carton|box|קרטון|ארגז/.test(u)) return 'carton';
  if (/bag|sack|שק/.test(u)) return 'bag';
  if (/roll|pack|bundle|גליל|חבילה/.test(u)) return 'wrapped';
  return 'carton';
}

/** Reads a stored value, keeping only well-formed entries (anything else is dropped, never thrown). */
export function parseLooks(raw: string | null): Looks {
  if (!raw) return {};
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return {};
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return {};
  const out: Looks = {};
  for (const [id, v] of Object.entries(data as Record<string, unknown>)) {
    if (!id || !v || typeof v !== 'object') continue;
    const { color, pack } = v as Record<string, unknown>;
    const look: Look = {};
    if (isHex(color)) look.color = color.toUpperCase();
    if (isPack(pack)) look.pack = pack;
    if (look.color || look.pack) out[id] = look;
  }
  return out;
}

/** Applies a change to one item; `null` (or a patch that leaves nothing set) resets it to the defaults. */
export function patchLooks(looks: Looks, itemId: string, patch: Partial<Look> | null): Looks {
  const next = { ...looks };
  const merged: Look = patch === null ? {} : { ...looks[itemId], ...patch };
  const clean: Look = {};
  if (isHex(merged.color)) clean.color = merged.color.toUpperCase();
  if (isPack(merged.pack)) clean.pack = merged.pack;
  if (clean.color || clean.pack) next[itemId] = clean;
  else delete next[itemId];
  return next;
}

/* ── The per-device store ──────────────────────────────────────────────── */

let state: Looks | null = null;
const listeners = new Set<() => void>();

function read(): Looks {
  if (state === null) {
    try {
      state = parseLooks(localStorage.getItem(LOOKS_KEY));
    } catch {
      state = {};
    }
  }
  return state;
}

function write(next: Looks) {
  state = next;
  try {
    if (Object.keys(next).length) localStorage.setItem(LOOKS_KEY, JSON.stringify(next));
    else localStorage.removeItem(LOOKS_KEY);
  } catch {
    /* storage full or blocked: keep the change for this session */
  }
  listeners.forEach((l) => l());
}

function subscribe(l: () => void) {
  listeners.add(l);
  const onStorage = (e: StorageEvent) => {
    if (e.key !== LOOKS_KEY) return;
    state = null;
    l();
  };
  window.addEventListener('storage', onStorage);
  return () => {
    listeners.delete(l);
    window.removeEventListener('storage', onStorage);
  };
}

const EMPTY: Looks = {};

export function useLooks() {
  const looks = useSyncExternalStore(subscribe, read, () => EMPTY);
  const setLook = useCallback((itemId: string, patch: Partial<Look> | null) => write(patchLooks(read(), itemId, patch)), []);
  return { looks, setLook };
}
