/*
 * Truck load arithmetic for the shipment screen (backlog F4). Pure: no React, no three.js.
 *
 * Mirrors the backend's `app/modules/fleet/loading.py` so the screen shows what posting will
 * check: a 1.2 × 0.8 m Euro pallet, one layer; a line takes `ceil(qty_base / pallet factor)`
 * spots (a part pallet still needs its own spot); weight is `qty_base × net_weight_g / 1000`,
 * and an item without a net weight adds nothing (it is reported as unknown).
 *
 * Numbers here are display numbers (JS floats are fine for a gauge); the server keeps Decimals.
 */

export const PALLET_LONG = 1.2;
export const PALLET_SHORT = 0.8;

export type VehicleKind = 'light' | 'medium' | 'heavy';

export interface VehicleSpec {
  id: string;
  name: string;
  plate: string;
  kind: VehicleKind;
  payloadKg: number;
  length: number;
  width: number;
  height: number;
  driver: string | null;
  active: boolean;
}

/** Floor spots for Euro pallets, in the better of the two orientations. */
export function palletSpots(length: number, width: number): number {
  const fl = (a: number, b: number) => Math.floor(a / b + 1e-9);
  return Math.max(fl(length, PALLET_LONG) * fl(width, PALLET_SHORT), fl(length, PALLET_SHORT) * fl(width, PALLET_LONG));
}

/** Which way the pallets stand in the box: 1.2 m along the truck, or across it. */
export function palletGrid(length: number, width: number): { cols: number; rows: number; along: boolean } {
  const fl = (a: number, b: number) => Math.floor(a / b + 1e-9);
  const along = { cols: fl(length, PALLET_LONG), rows: fl(width, PALLET_SHORT) };
  const across = { cols: fl(length, PALLET_SHORT), rows: fl(width, PALLET_LONG) };
  return along.cols * along.rows >= across.cols * across.rows ? { ...along, along: true } : { ...across, along: false };
}

/** Whole pallet spots a quantity needs; 0 without a pallet unit. */
export function palletsFor(qtyBase: number, palletFactor: number | null): number {
  if (!palletFactor || palletFactor <= 0 || qtyBase <= 0) return 0;
  return Math.ceil(qtyBase / palletFactor - 1e-9);
}

export interface LoadLine {
  itemId: string;
  qtyBase: number;
  netWeightG: number | null;
  palletFactor: number | null;
}

export interface TruckLoad {
  weightKg: number;
  pallets: number;
  unknownWeight: string[];
}

export function loadOf(lines: LoadLine[]): TruckLoad {
  const out: TruckLoad = { weightKg: 0, pallets: 0, unknownWeight: [] };
  for (const l of lines) {
    if (l.netWeightG == null) {
      if (!out.unknownWeight.includes(l.itemId)) out.unknownWeight.push(l.itemId);
    } else out.weightKg += (l.qtyBase * l.netWeightG) / 1000;
    out.pallets += palletsFor(l.qtyBase, l.palletFactor);
  }
  return out;
}

export type LoadState = 'ok' | 'near' | 'over';

/** The gauge colour: over the limit, within 10 % of it, or fine. */
export function loadState(used: number, limit: number): LoadState {
  if (limit <= 0) return used > 0 ? 'over' : 'ok';
  if (used > limit + 1e-9) return 'over';
  return used / limit >= 0.9 ? 'near' : 'ok';
}

/**
 * One pallet on the truck floor: which product, and how full (1 = a whole pallet).
 * Pallets fill the floor from the front of the box (the cab end) to the doors, row by row,
 * in line order — the order a loader would put them on. Spots beyond the floor are `null`.
 */
export interface PalletSlot {
  itemId: string;
  lineKey: string;
  fill: number;
  spot: number | null;
}

export function palletSlots(lines: { key: string; itemId: string; qtyBase: number; palletFactor: number | null }[], spots: number): PalletSlot[] {
  const out: PalletSlot[] = [];
  let next = 0;
  for (const l of lines) {
    const n = palletsFor(l.qtyBase, l.palletFactor);
    for (let i = 0; i < n; i++) {
      const left = l.qtyBase - i * (l.palletFactor ?? 1);
      const fill = Math.max(0.15, Math.min(1, left / (l.palletFactor ?? 1)));
      out.push({ itemId: l.itemId, lineKey: l.key, fill, spot: next < spots ? next : null });
      next++;
    }
  }
  return out;
}

/** Spreads lines over the trucks: heaviest per pallet first, each truck filled to its limits. */
export function autoSplit(
  lines: { itemId: string; qtyBase: number; netWeightG: number | null; palletFactor: number | null }[],
  trucks: { id: string; payloadKg: number; spots: number }[],
): { vehicleId: string; itemId: string; qtyBase: number }[] {
  const caps = trucks.map((t) => ({ ...t, kg: t.payloadKg, free: t.spots }));
  const out: { vehicleId: string; itemId: string; qtyBase: number }[] = [];
  const perPallet = (l: (typeof lines)[number]) => ((l.netWeightG ?? 0) * (l.palletFactor ?? 1)) / 1000;
  const sorted = [...lines].sort((a, b) => perPallet(b) - perPallet(a));
  for (const l of sorted) {
    let left = l.qtyBase;
    const unit = l.palletFactor ?? left; // without pallets the whole line moves as one
    for (const c of caps) {
      if (left <= 0) break;
      const byKg = l.netWeightG ? Math.floor((c.kg * 1000) / l.netWeightG / unit) : Infinity;
      const bySpots = l.palletFactor ? c.free : Infinity;
      const pallets = Math.min(Math.ceil(left / unit), byKg, bySpots);
      if (pallets <= 0) continue;
      const qty = Math.min(left, pallets * unit);
      out.push({ vehicleId: c.id, itemId: l.itemId, qtyBase: qty });
      c.kg -= ((l.netWeightG ?? 0) * qty) / 1000;
      if (l.palletFactor) c.free -= palletsFor(qty, l.palletFactor);
      left -= qty;
    }
    if (left > 0 && caps.length) out.push({ vehicleId: caps[caps.length - 1]!.id, itemId: l.itemId, qtyBase: left });
  }
  return out;
}

/** Israeli plates: 7 digits as 12-345-67, or 8 digits as 123-45-678 (the format the form's error message promises). */
const PLATE = /^(?:\d{2}-\d{3}-\d{2}|\d{3}-\d{2}-\d{3})$/;
export const plateOk = (p: string) => PLATE.test(p.trim());
