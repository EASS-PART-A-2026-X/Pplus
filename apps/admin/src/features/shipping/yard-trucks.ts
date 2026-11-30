import { useMemo } from 'react';
import { useQueries } from '@tanstack/react-query';
import { api, unwrap, type Doc, type Item, type ItemFull } from '@/api/client';
import { qk, useAllItems, useDocuments, useVehicles } from '@/api/hooks';
import { newLine, type Line } from '@/features/documents/lines';
import { fmtNum, num } from '@/lib/format';
import { paintFor } from '@/lib/product-look';
import { spotsOf, toSpec } from './fleet-parts';
import { palletSlots, type VehicleSpec } from './load';
import { netWeight, palletFactor, qtyBaseOf, useLineUnits, type Units } from './truck-summary';
import type { TruckPallet, TruckSpec } from './truck-model';
import { useDocks } from './use-docks';

/*
 * What the warehouse map needs to draw trucks: the pallets of each truck worked out from a
 * shipment's lines, and the data of every open shipment of the warehouse (their docks, lines and
 * item units). Pure helpers first, the data hook last.
 */

/** One pallet on a truck. Its id is stable while the line lives: the line's key and the pallet's ordinal in it. */
export interface PalletSlot {
  id: string;
  vehicleId: string;
  lineKey: string;
  /** Position among the pallets of its line (the forklift's trip key). */
  ordinal: number;
  itemId: string;
  fill: number;
  /** The floor spot, or null when the truck has no spot left (an overflow pallet). */
  spot: number | null;
  weightKg: number;
}

/**
 * A truck in the scene is a vehicle on one shipment: the same vehicle can stand at two ramps on two
 * open drafts, so the scene keys trucks by both.
 */
export const truckKey = (documentId: string, vehicleId: string) => `${documentId}|${vehicleId}`;
export function parseTruckKey(key: string): { documentId: string; vehicleId: string } {
  const i = key.indexOf('|');
  return { documentId: key.slice(0, i), vehicleId: key.slice(i + 1) };
}

/** The pallets of a truck's lines, in line order: full pallets first, then a part-pallet stack per item without a pallet unit. */
export function truckSlots(vehicle: VehicleSpec, lines: Line[], units: Units): PalletSlot[] {
  const mine = lines.filter((l) => l.item_id && l.vehicle_id === vehicle.id && num(l.qty) > 0);
  const spots = spotsOf(vehicle);
  const withPallets = mine.map((l) => ({ key: l.key, itemId: l.item_id!, qtyBase: qtyBaseOf(l, units), palletFactor: palletFactor(units.get(l.item_id!)) }));
  const slots = palletSlots(withPallets, spots);
  const seen = new Map<string, number>();
  const out: PalletSlot[] = slots.map((s) => {
    const ordinal = seen.get(s.lineKey) ?? 0;
    seen.set(s.lineKey, ordinal + 1);
    const pf = withPallets.find((l) => l.key === s.lineKey)?.palletFactor ?? 1;
    const w = netWeight(units.get(s.itemId));
    return { id: `${s.lineKey}:${ordinal}`, vehicleId: vehicle.id, lineKey: s.lineKey, ordinal, itemId: s.itemId, fill: s.fill, spot: s.spot, weightKg: w == null ? 0 : (s.fill * pf * w) / 1000 };
  });
  let next = out.length;
  for (const l of withPallets) {
    if (l.palletFactor || l.qtyBase <= 0) continue;
    const w = netWeight(units.get(l.itemId));
    out.push({ id: `${l.key}:0`, vehicleId: vehicle.id, lineKey: l.key, ordinal: 0, itemId: l.itemId, fill: 0.4, spot: next < spots ? next++ : null, weightKg: w == null ? 0 : (l.qtyBase * w) / 1000 });
  }
  return out;
}

/** Spots of the pallets that push a truck past its payload: the one that crosses it and every one after. */
export function overweightSpots(vehicle: VehicleSpec, slots: PalletSlot[]): Set<number> {
  const over = new Set<number>();
  let kg = 0;
  for (const s of slots) {
    kg += s.weightKg;
    if (kg > vehicle.payloadKg + 1e-9 && s.spot != null) over.add(s.spot);
  }
  return over;
}

function colorOf(it: Item | ItemFull | undefined): string | null {
  if (!it) return null;
  const p = paintFor(it.spec as Parameters<typeof paintFor>[0]);
  return p.clear ? null : (p.hex ?? null);
}
function labelOf(it: Item | ItemFull | undefined): string {
  if (!it) return '';
  const s = it.spec as { size_w_cm?: string | number | null; size_h_cm?: string | number | null };
  if (s.size_w_cm && s.size_h_cm) return `${fmtNum(s.size_w_cm)}×${fmtNum(s.size_h_cm)}`;
  return it.sku.split('-')[0] ?? '';
}

/** The truck as the 3D model draws it; pallets still on their way (`hidden`) are left out. */
export function truckSpec(vehicle: VehicleSpec, slots: PalletSlot[], hidden: ReadonlySet<string>, item: (id: string) => Item | ItemFull | undefined): TruckSpec {
  const kg = slots.reduce((s, p) => s + p.weightKg, 0);
  return {
    id: vehicle.id,
    name: vehicle.name,
    plate: vehicle.plate,
    kind: vehicle.kind,
    length: vehicle.length,
    width: vehicle.width,
    height: vehicle.height,
    loadRatio: vehicle.payloadKg > 0 ? kg / vehicle.payloadKg : 0,
    pallets: slots
      .filter((s) => !hidden.has(s.id))
      .map((s): TruckPallet => ({ itemId: s.itemId, color: colorOf(item(s.itemId)), label: labelOf(item(s.itemId)), fill: s.fill, spot: s.spot })),
  };
}

/** A fetched document's lines as the planner holds them (fresh keys, which only matter for documents not being edited). */
export const docLines = (doc: Doc): Line[] =>
  doc.lines.map((l) => newLine({ item_id: l.item_id, qty: l.qty, uom_code: l.uom_code, sign: 1, note: l.note ?? '', vehicle_id: l.vehicle_id ?? null }));

/** `D2 · 7/10 משטחים`. */
export const badgeText = (dockLabel: string | null, used: number, spots: number) => `${dockLabel ?? 'ממתינה לרמפה'} · ${fmtNum(used)}/${fmtNum(spots)} משטחים`;

/* ── data ─────────────────────────────────────────────────────────────── */

const EMPTY: never[] = [];

/**
 * The open shipments of a warehouse: which truck stands at which ramp, their lines, and the
 * units of every item on them. Documents shared with the shipment editor's cache.
 */
export function useYardData(locationId: string | undefined) {
  const docks = useDocks(locationId);
  const drafts = useDocuments({ kind: 'shipment', status: 'draft' });
  const approved = useDocuments({ kind: 'shipment', status: 'approved' });
  const vehiclesQ = useVehicles();
  const itemsQ = useAllItems();
  const rows = docks.data ?? EMPTY;
  const open = useMemo(
    () => [...(drafts.data?.pages.flatMap((p) => p.items) ?? []), ...(approved.data?.pages.flatMap((p) => p.items) ?? [])],
    [drafts.data, approved.data],
  );
  const docIds = useMemo(() => [...new Set(rows.map((r) => r.document_id))], [rows]);
  const detail = useQueries({
    queries: docIds.map((id) => ({
      queryKey: qk.doc(id),
      staleTime: 60_000,
      queryFn: () => unwrap(api.GET('/api/v1/documents/{document_id}', { params: { path: { document_id: id } } })) as Promise<Doc>,
    })),
  });
  const docs = useMemo(() => new Map(detail.filter((q) => q.data).map((q) => [q.data!.id, q.data!] as const)), [detail]);
  const lines = useMemo(() => new Map([...docs].map(([id, d]) => [id, docLines(d)] as const)), [docs]);
  const units = useLineUnits(useMemo(() => [...lines.values()].flat(), [lines]));
  const vehicles = useMemo(() => (vehiclesQ.data ?? []).map(toSpec), [vehiclesQ.data]);
  const itemsById = useMemo(() => new Map((itemsQ.data ?? []).map((i) => [i.id, i] as const)), [itemsQ.data]);
  return {
    rows,
    open,
    docs,
    lines,
    units,
    vehicles,
    itemsById,
    /** Every dock row's truck and the documents are in. */
    ready: docks.isSuccess && !detail.some((q) => q.isPending) && vehiclesQ.isSuccess,
    loading: docks.isPending || drafts.isPending || approved.isPending,
    refetchDocks: docks.refetch,
  };
}

export type YardData = ReturnType<typeof useYardData>;

/** Pallets on a shipment's trucks and the spots they have, or null while its lines are not in. */
export function yardFill(yard: Pick<YardData, 'rows' | 'lines' | 'units' | 'vehicles'>, documentId: string): { pallets: number; spots: number } | null {
  const lines = yard.lines.get(documentId);
  if (!lines) return null;
  let pallets = 0;
  let spots = 0;
  for (const r of yard.rows) {
    const v = r.document_id === documentId ? yard.vehicles.find((x) => x.id === r.vehicle_id) : undefined;
    if (!v) continue;
    pallets += truckSlots(v, lines, yard.units).length;
    spots += spotsOf(v);
  }
  return { pallets, spots };
}
