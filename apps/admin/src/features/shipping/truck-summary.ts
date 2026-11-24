import { useQueries } from '@tanstack/react-query';
import { useMemo } from 'react';
import { api, unwrap, type Item, type ItemFull } from '@/api/client';
import { qk } from '@/api/hooks';
import { num } from '@/lib/format';
import type { Line, PlannerLineInput } from '@/features/documents/lines';
import { spotsOf } from './fleet-parts';
import { autoSplit, loadOf, loadState, palletsFor, type VehicleSpec } from './load';

/* ── derived numbers per truck (shared by the load planner and the loading panel) ── */

export type Units = Map<string, ItemFull>;
const factorOf = (it: ItemFull | undefined, code: string) => num(it?.units.find((u) => u.uom_code === code)?.factor_to_base ?? 0);
export const palletFactor = (it: ItemFull | undefined) => factorOf(it, 'pallet') || null;
/**
 * Display units in one pallet: what the shelves' stock (counted in the item's display unit) is
 * divided by to get pallets. Null when the item has no pallet unit. `palletFactor` alone is in base units.
 */
export function palletFactorInDisplay(it: ItemFull | undefined): number | null {
  const pf = palletFactor(it);
  if (!pf) return null;
  const display = it?.display_uom_code ? factorOf(it, it.display_uom_code) : 0;
  return display > 0 ? pf / display : pf;
}
export const netWeight = (it: Item | ItemFull | undefined) => {
  const w = (it?.spec as { net_weight_g?: string | number | null } | undefined)?.net_weight_g;
  return w == null || w === '' ? null : num(w);
};
export const qtyBaseOf = (l: Line, units: Units) => num(l.qty) * factorOf(units.get(l.item_id ?? ''), l.uom_code);

export interface TruckSummary {
  vehicle: VehicleSpec;
  lines: Line[];
  weightKg: number;
  pallets: number;
  spots: number;
  unknownWeight: string[];
  overKg: boolean;
  overSpots: boolean;
}

export function summarize(vehicles: VehicleSpec[], ids: string[], lines: Line[], units: Units): TruckSummary[] {
  return ids
    .map((id) => vehicles.find((v) => v.id === id))
    .filter((v): v is VehicleSpec => Boolean(v))
    .map((v) => {
      const mine = lines.filter((l) => l.item_id && l.vehicle_id === v.id && num(l.qty) > 0);
      const load = loadOf(
        mine.map((l) => {
          const it = units.get(l.item_id!);
          return { itemId: l.item_id!, qtyBase: qtyBaseOf(l, units), netWeightG: netWeight(it), palletFactor: palletFactor(it) };
        }),
      );
      const spots = spotsOf(v);
      return { vehicle: v, lines: mine, ...load, spots, overKg: loadState(load.weightKg, v.payloadKg) === 'over', overSpots: load.pallets > spots };
    });
}

/** Pallets an item needs on its truck (for the lines table's hint). */
export function palletHint(qtyBase: number, it: ItemFull | undefined) {
  const pf = palletFactor(it);
  return pf ? palletsFor(qtyBase, pf) : null;
}

/** The unit trees of every item on a line: pallet factors and base quantities. */
export function useLineUnits(lines: Line[]): Units {
  const ids = useMemo(() => [...new Set(lines.map((l) => l.item_id).filter((x): x is string => Boolean(x)))], [lines]);
  const full = useQueries({
    queries: ids.map((id) => ({
      queryKey: qk.item(id),
      queryFn: () => unwrap(api.GET('/api/v1/items/{item_id}', { params: { path: { item_id: id } } })) as Promise<ItemFull>,
    })),
  });
  return useMemo(() => new Map(full.filter((q) => q.data).map((q) => [q.data!.id, q.data!] as const)), [full]);
}

/** The lines re-divided over the trucks so that none is over its weight or spots. */
export function splitLines(lines: Line[], trucks: TruckSummary[], units: Units): PlannerLineInput[] {
  const input = lines
    .filter((l) => l.item_id && num(l.qty) > 0)
    .map((l) => {
      const it = units.get(l.item_id!);
      return { itemId: l.item_id!, qtyBase: qtyBaseOf(l, units), netWeightG: netWeight(it), palletFactor: palletFactor(it) };
    });
  const merged = new Map<string, (typeof input)[number]>();
  for (const l of input) {
    const m = merged.get(l.itemId);
    if (m) m.qtyBase += l.qtyBase;
    else merged.set(l.itemId, { ...l });
  }
  const out = autoSplit(
    [...merged.values()],
    trucks.map((t) => ({ id: t.vehicle.id, payloadKg: t.vehicle.payloadKg, spots: t.spots })),
  );
  return out.map((o) => {
    const it = units.get(o.itemId);
    const pf = palletFactor(it);
    // Whole pallets stay in pallets; anything else in the item's base unit (exact).
    const inPallets = pf && Math.abs(o.qtyBase / pf - Math.round(o.qtyBase / pf)) < 1e-9;
    return {
      item_id: o.itemId,
      qty: String(inPallets ? Math.round(o.qtyBase / pf!) : o.qtyBase),
      uom_code: inPallets ? 'pallet' : (it?.base_uom_code ?? 'unit'),
      vehicle_id: o.vehicleId,
    };
  });
}
