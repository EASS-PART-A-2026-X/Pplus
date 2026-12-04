import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { api, ApiError, unwrap, type Doc } from '@/api/client';
import { qk, useDocument, useLocations, useVehicles } from '@/api/hooks';
import { useShipmentDraft, type ShipmentDraftApi } from '@/features/documents/use-shipment-draft';
import type { Layout, SlotRef, StockMap } from '@/features/warehouse/model';
import { findRack, slotCode, slotKey, slotsOfItem } from '@/features/warehouse/model';
import type { WarehouseScene } from '@/features/warehouse/scene';
import { NewShipmentPopover } from '@/features/warehouse/shipments-overlay';
import { useForkliftAnimation } from '@/lib/motion-prefs';
import { num } from '@/lib/format';
import { spotsOf } from './fleet-parts';
import { allocate, type Trip } from './forklift-plan';
import { createForkliftExt, type ForkliftExt } from './forklift-ext';
import { createLoadingExt, type DockTruck, type LoadingExt, type Point } from './loading-ext';
import { Breadcrumb, EdgeArrows, PalletCard } from './loading-parts';
import { LoadingPanel } from './loading-panel';
import type { VehicleSpec } from './load';
import { palletFactorInDisplay, summarize, useLineUnits, type Units } from './truck-summary';
import { useAssignDock, useUnassignDock, type DockRow } from './use-docks';
import { badgeText, overweightSpots, parseTruckKey, truckKey, truckSlots, truckSpec, useYardData, type PalletSlot, type YardData } from './yard-trucks';
import type { Item, ItemFull } from '@/api/client';
import type { Line } from '@/features/documents/lines';

/*
 * The loading flow on the warehouse map: the trucks at the ramps, the camera flying into one, the
 * loading panel beside it, and the forklifts that carry each added pallet from its shelf.
 * The page owns the URL (`?load=<document>&truck=<vehicle>`); this owns everything that follows
 * from it. The line, the meters and saving never wait for a forklift: a pallet that is still on
 * its way is only an outline in its spot.
 */

export interface LoadingViewProps {
  scene: WarehouseScene;
  /** The shipment being loaded, or null at the overview (the trucks are still drawn). */
  documentId: string | null;
  vehicleId: string | null;
  layout: Layout;
  locationId: string;
  stock: StockMap;
  /** `warehouse`: every open shipment is editable. `editor`: only the shipment being edited. */
  mode: 'warehouse' | 'editor';
  /** Phones: the panel is a bottom sheet. */
  compact?: boolean;
  /**
   * Editor mode: the shipment being edited, also while the camera is at the overview (`documentId`
   * is null there) so its truck stays editable, in the primary colour, and the others do not.
   */
  ownDocumentId?: string;
  /** Editor mode: the editor's own lines and posting, in place of the shipment hook the map uses. */
  draft?: ShipmentDraftApi;
  /** Editor mode on a phone: only the scene is shown (a preview card); the panel and the way back are not. */
  preview?: boolean;
  onLeave: () => void;
  /** Goes to a shipment's truck (the page sets the URL). */
  onOpen: (documentId: string, vehicleId: string) => void;
}

type Item_ = Item | ItemFull;

/* ── which trucks, and what is on them ─────────────────────────────────── */

interface BuildIn {
  rows: DockRow[];
  layout: Layout;
  status: (documentId: string) => string;
  linesOf: (documentId: string) => Line[];
  units: Units;
  vehicles: Map<string, VehicleSpec>;
  item: (id: string) => Item_ | undefined;
  hidden: ReadonlySet<string>;
  /** The shipment being worked on: its lines and `extra` trucks that hold no ramp row yet. */
  activeId: string | null;
  extra: string[];
  mine: (documentId: string) => boolean;
}

function buildTrucks(a: BuildIn) {
  const x = (id: string | null) => a.layout.docks.find((d) => d.id === id)?.x ?? Infinity;
  const rows = [...a.rows].sort((p, q) => Number(q.document_id === a.activeId) - Number(p.document_id === a.activeId) || x(p.dock_id) - x(q.dock_id));
  const trucks: DockTruck[] = [];
  const slots = new Map<string, PalletSlot[]>();
  const seen = new Set<string>();
  const add = (documentId: string, vehicleId: string, dockId: string | null) => {
    const v = a.vehicles.get(vehicleId);
    const tk = truckKey(documentId, vehicleId);
    if (!v || seen.has(tk)) return;
    seen.add(tk);
    const ps = truckSlots(v, a.linesOf(documentId), a.units);
    slots.set(tk, ps);
    const dock = a.layout.docks.find((d) => d.id === dockId);
    const spec = truckSpec(v, ps, documentId === a.activeId ? a.hidden : new Set(), (id) => a.item(id));
    trucks.push({ ...spec, id: tk, dockId: dock ? dock.id : null, documentId, editable: a.status(documentId) === 'draft', mine: a.mine(documentId), badge: badgeText(dock?.label ?? null, ps.length, spotsOf(v)), over: ps.length > spotsOf(v) });
  };
  for (const r of rows) add(r.document_id, r.vehicle_id, r.dock_id);
  if (a.activeId) for (const v of a.extra) add(a.activeId, v, null);
  return { trucks, slots };
}

/** Pallets of each item over the given slots. */
function countByItem(lists: Iterable<PalletSlot[]>, skip?: (s: PalletSlot) => boolean) {
  const m = new Map<string, number>();
  for (const l of lists) for (const s of l) if (!skip?.(s)) m.set(s.itemId, (m.get(s.itemId) ?? 0) + 1);
  return m;
}

/* ── the scene's extensions ────────────────────────────────────────────── */

interface Hooks {
  onTruckTap: (vehicleId: string) => void;
  onEmptyDockTap: (dockId: string, at: Point) => void;
  onPalletTap: (vehicleId: string, itemId: string, at: Point) => void;
  onLanded: (trip: Trip) => void;
  animate: () => boolean;
  onQueue: (n: number) => void;
}

function useExts(scene: WarehouseScene, hooks: { current: Hooks }) {
  const [exts, setExts] = useState<{ loading: LoadingExt; forklift: ForkliftExt } | null>(null);
  useEffect(() => {
    const loading = createLoadingExt(scene, {
      onTruckTap: (id) => hooks.current.onTruckTap(id),
      onEmptyDockTap: (id, at) => hooks.current.onEmptyDockTap(id, at),
      onPalletTap: (v, i, at) => hooks.current.onPalletTap(v, i, at),
      onHoverPallet: () => {},
    });
    const offLoading = scene.use(loading);
    const forklift = createForkliftExt(scene, loading, {
      enabled: () => hooks.current.animate(),
      onLanded: (t) => hooks.current.onLanded(t),
      onQueue: (n) => hooks.current.onQueue(n),
    });
    const offForklift = scene.use(forklift);
    setExts({ loading, forklift });
    return () => {
      offForklift();
      offLoading();
      scene.setHomeYard(0);
      setExts(null);
    };
  }, [scene, hooks]);
  return exts;
}

/* ── opening a shipment ────────────────────────────────────────────────── */

/** How far in front of the building the overview looks: a truck backed onto a ramp. */
const YARD_DEPTH = 12;
/** The ramps in x order: what the server takes the first free one of. */
const candidatesOf = (layout: Layout) => [...layout.docks].sort((a, b) => a.x - b.x).map((d) => d.id);
const FIRST_FREE_MSG = 'אין רמפה פנויה. המשאית מחכה בשטח ההמתנה.';
export const TAKEN_MSG = 'הרמפה נתפסה זה עתה. בחרו רמפה אחרת.';

/**
 * Opens a shipment on the map. A shipment without a truck gets the fleet's first active one, and
 * every truck without a ramp takes the first free one (the server picks, so two devices never
 * share one). With no free ramp the truck waits in the staging lane.
 */
export function useOpenShipment(layout: Layout | null, locationId: string | undefined, go: (documentId: string, vehicleId: string) => void) {
  const qc = useQueryClient();
  const assign = useAssignDock();
  const vehicles = useVehicles().data;
  return useCallback(
    async (documentId: string, vehicleId?: string | null) => {
      if (!layout || !locationId) return;
      try {
        const doc = await qc.fetchQuery({
          queryKey: qk.doc(documentId),
          staleTime: 30_000,
          queryFn: () => unwrap(api.GET('/api/v1/documents/{document_id}', { params: { path: { document_id: documentId } } })) as Promise<Doc>,
        });
        const rows = (qc.getQueryData<DockRow[]>(qk.docks(locationId)) ?? []).filter((r) => r.document_id === documentId);
        const named = [...new Set(doc.lines.map((l) => l.vehicle_id).filter((v): v is string => Boolean(v)))];
        const need = named.filter((v) => !rows.some((r) => r.vehicle_id === v));
        if (!rows.length && !need.length) {
          const first = vehicles?.find((v) => v.is_active);
          if (!first) {
            toast.error('אין משאית פעילה בצי. הוסיפו משאית כדי להעמיס.');
            return;
          }
          need.push(first.id);
        }
        const candidates = candidatesOf(layout);
        let waiting = false;
        for (const v of need) {
          const r = await assign.mutateAsync({ documentId, vehicleId: v, locationId, dockId: null, candidates });
          if (r.dock_id === null) waiting = true;
        }
        if (waiting) toast.message(FIRST_FREE_MSG);
        const target = vehicleId ?? [...rows].sort((a, b) => (layout.docks.find((d) => d.id === a.dock_id)?.x ?? Infinity) - (layout.docks.find((d) => d.id === b.dock_id)?.x ?? Infinity))[0]?.vehicle_id ?? need[0];
        if (target) go(documentId, target);
      } catch (e) {
        toast.error(e instanceof ApiError ? e.userMessage : 'לא הצלחנו לפתוח את המשלוח.');
      }
    },
    [layout, locationId, qc, assign, vehicles, go],
  );
}

/* ── the view ──────────────────────────────────────────────────────────── */

export function LoadingView(props: LoadingViewProps) {
  const { scene, documentId, vehicleId, layout, locationId, mode, compact, onLeave, onOpen } = props;
  const yard = useYardData(locationId);
  const qc = useQueryClient();
  const assign = useAssignDock();
  const [animate] = useForkliftAnimation();
  const [queued, setQueued] = useState(0);
  const [newAt, setNewAt] = useState<{ dockId: string; at: Point } | null>(null);
  const [newError, setNewError] = useState<string | null>(null);
  const [stageSize, setStageSize] = useState({ width: 0, height: 0 });

  const boot = useRef(documentId !== null);
  const landed = useRef<(t: Trip) => void>(() => {});
  const select = useRef<(vehicleId: string, itemId: string, at: Point) => void>(() => {});
  const layoutRef = useRef(layout);
  layoutRef.current = layout;
  const modeRef = useRef(mode);
  modeRef.current = mode;
  const animRef = useRef(animate);
  animRef.current = animate;
  const rowsRef = useRef(yard.rows);
  rowsRef.current = yard.rows;
  const hooks = useRef<Hooks>(null as never);
  hooks.current = {
    onTruckTap: (tk) => {
      const { documentId: d, vehicleId: vid } = parseTruckKey(tk);
      if (rowsRef.current.some((r) => r.document_id === d && r.vehicle_id === vid)) onOpen(d, vid);
    },
    onEmptyDockTap: (dockId, at) => {
      if (modeRef.current === 'editor') return; // a new shipment is made on the map, not from inside one
      if (rowsRef.current.some((r) => r.dock_id === dockId)) {
        void yard.refetchDocks(); // somebody holds it: the drawing was behind
        return;
      }
      setNewError(null);
      setNewAt({ dockId, at });
    },
    onPalletTap: (tk, i, at) => select.current(tk, i, at),
    onLanded: (t) => landed.current(t),
    animate: () => animRef.current && layoutRef.current.docks.length > 0,
    onQueue: setQueued,
  };
  const exts = useExts(scene, hooks);
  // The overview keeps the ramps and the trucks at them in frame, not just the building.
  useEffect(() => {
    if (exts) scene.setHomeYard(layout.docks.length ? YARD_DEPTH : 0);
  }, [exts, scene, layout.docks.length]);

  useEffect(() => {
    const el = scene.three.host;
    const measure = () => setStageSize({ width: el.clientWidth, height: el.clientHeight });
    measure();
    const obs = new ResizeObserver(measure);
    obs.observe(el);
    return () => obs.disconnect();
  }, [scene]);

  const vehicles = useMemo(() => new Map(yard.vehicles.map((v) => [v.id, v] as const)), [yard.vehicles]);
  const own = props.ownDocumentId ?? documentId;
  const mineOf = useCallback((id: string) => mode === 'warehouse' || id === own, [mode, own]);
  const ownDraft = props.draft;

  // The overview: every truck of every open shipment. With a shipment open, `ActiveLoading` draws them.
  useEffect(() => {
    if (!exts || documentId || !yard.ready) return;
    const { trucks } = buildTrucks({
      rows: yard.rows,
      layout,
      status: (id) => (ownDraft && id === own ? (ownDraft.doc?.status ?? 'draft') : (yard.docs.get(id)?.status ?? 'draft')),
      linesOf: (id) => (ownDraft && id === own ? ownDraft.lines : (yard.lines.get(id) ?? [])),
      units: yard.units,
      vehicles,
      item: (id) => yard.itemsById.get(id),
      hidden: new Set(),
      activeId: null,
      extra: [],
      mine: mineOf,
    });
    exts.loading.setTrucks(trucks);
  }, [exts, documentId, yard.ready, yard.rows, yard.docs, yard.lines, yard.units, yard.itemsById, layout, vehicles, mineOf, ownDraft, own]);

  const dock = newAt ? layout.docks.find((d) => d.id === newAt.dockId) : undefined;
  const busyVehicles = useMemo(() => new Set(yard.rows.map((r) => r.vehicle_id)), [yard.rows]);

  const create = useMutation({
    mutationFn: async (v: { customerId: string; vehicleId: string; dockId: string }) => {
      const doc = (await unwrap(api.POST('/api/v1/shipments', { body: { customer_id: v.customerId, lines: [] } as never }))) as Doc;
      try {
        await assign.mutateAsync({ documentId: doc.id, vehicleId: v.vehicleId, locationId, dockId: v.dockId, candidates: [] });
      } catch (e) {
        // Cancel leaves nothing behind: the draft made for this ramp goes with it.
        try {
          await api.DELETE('/api/v1/documents/{document_id}', { params: { path: { document_id: doc.id }, header: { 'Idempotency-Key': crypto.randomUUID() } } as never });
        } catch {
          /* the draft stays; it shows in the list of open shipments */
        }
        throw e;
      }
      return { doc, vehicleId: v.vehicleId };
    },
    onSuccess: ({ doc, vehicleId: vid }) => {
      void qc.invalidateQueries({ queryKey: qk.docs });
      setNewAt(null);
      onOpen(doc.id, vid);
    },
    onError: (e) => {
      if (e instanceof ApiError && e.code === 'dock.taken') {
        setNewError(TAKEN_MSG);
        void yard.refetchDocks();
        void qc.invalidateQueries({ queryKey: qk.docs });
      } else setNewError(e instanceof ApiError ? e.userMessage : 'לא הצלחנו לפתוח את המשלוח.');
    },
  });

  return (
    <>
      {exts && documentId && vehicleId && (
        <DraftedLoading
          key={documentId}
          {...props}
          documentId={documentId}
          vehicleId={vehicleId}
          exts={exts}
          yard={yard}
          vehicles={vehicles}
          mineOf={mineOf}
          queued={queued}
          landed={landed}
          select={select}
          stageSize={stageSize}
          compact={!!compact}
          instant={boot.current}
          onEntered={() => (boot.current = false)}
          onLeave={onLeave}
        />
      )}
      {newAt && dock && !documentId && mode === 'warehouse' && (
        <NewShipmentPopover
          dockLabel={dock.label}
          at={newAt.at}
          stage={stageSize}
          avoid={scene.covered}
          vehicles={yard.vehicles}
          busyVehicles={busyVehicles}
          busy={create.isPending}
          error={newError}
          onClose={() => setNewAt(null)}
          onConfirm={(v) => {
            setNewError(null);
            create.mutate({ ...v, dockId: newAt.dockId });
          }}
        />
      )}
    </>
  );
}

/* ── inside a truck ────────────────────────────────────────────────────── */

interface ActiveProps extends Omit<LoadingViewProps, 'documentId' | 'vehicleId' | 'compact' | 'draft'> {
  draft: ShipmentDraftApi;
  documentId: string;
  vehicleId: string;
  exts: { loading: LoadingExt; forklift: ForkliftExt };
  yard: YardData;
  vehicles: Map<string, VehicleSpec>;
  mineOf: (documentId: string) => boolean;
  queued: number;
  landed: { current: (t: Trip) => void };
  select: { current: (vehicleId: string, itemId: string, at: Point) => void };
  stageSize: { width: number; height: number };
  compact: boolean;
  /** The page was opened on this truck: the camera is simply there, no flight. */
  instant: boolean;
  onEntered: () => void;
}

const PANEL_W = 372;

/** The map keeps the shipment's draft here; the shipment editor passes its own state in. */
function DraftedLoading(p: Omit<ActiveProps, 'draft'> & { draft?: ShipmentDraftApi }) {
  return p.draft ? <ActiveLoading {...p} draft={p.draft} /> : <HookedLoading {...p} />;
}
function HookedLoading(p: Omit<ActiveProps, 'draft'>) {
  const draft = useShipmentDraft(p.documentId);
  return <ActiveLoading {...p} draft={draft} />;
}

function ActiveLoading(p: ActiveProps) {
  const { draft, preview, scene, documentId, vehicleId, layout, locationId, stock, exts, yard, vehicles, mineOf, queued, compact, stageSize, onLeave, onOpen } = p;
  const { loading, forklift } = exts;
  const qc = useQueryClient();
  const assign = useAssignDock();
  const unassign = useUnassignDock();
  const locations = useLocations().data;
  const own = useLineUnits(draft.lines);
  const units = useMemo(() => new Map([...yard.units, ...own]), [yard.units, own]);
  const item = useCallback((id: string) => yard.itemsById.get(id) ?? units.get(id), [yard.itemsById, units]);

  /* the trucks of this shipment: ramp rows, then trucks only its lines name (they wait in staging) */
  const myRows = useMemo(() => yard.rows.filter((r) => r.document_id === documentId), [yard.rows, documentId]);
  const named = useMemo(() => [...new Set([...draft.lines.map((l) => l.vehicle_id).filter((v): v is string => Boolean(v)), ...draft.trucks])], [draft.lines, draft.trucks]);
  const truckIds = useMemo(() => {
    const x = (r: DockRow) => layout.docks.find((d) => d.id === r.dock_id)?.x ?? Infinity;
    const ids = [...myRows].sort((a, b) => x(a) - x(b)).map((r) => r.vehicle_id);
    for (const v of named) if (!ids.includes(v)) ids.push(v);
    return ids;
  }, [myRows, named, layout]);
  const status = draft.doc?.status ?? 'draft';
  // A link to a shipment that is gone, or to a truck it does not have, lands on the overview or its first truck.
  const gone = useDocument(documentId).isError;
  useEffect(() => {
    if (gone) {
      toast.error('המשלוח לא נמצא.');
      onLeave();
      return;
    }
    if (!yard.ready || !draft.doc || truckIds.includes(vehicleId)) return;
    if (truckIds[0]) onOpen(documentId, truckIds[0]);
    else {
      toast.message('למשלוח הזה אין עדיין משאית.');
      onLeave();
    }
  }, [gone, yard.ready, draft.doc, truckIds, vehicleId]);
  const row = myRows.find((r) => r.vehicle_id === vehicleId);
  const docked = row?.dock_id ? layout.docks.find((d) => d.id === row.dock_id) : undefined;
  const editable = status === 'draft';

  /* pallets still on their way: kept out of the truck, shown as an outline in their spot */
  const pending = useRef(new Set<string>());
  const [, bump] = useState(0);
  const unitsReady = useMemo(() => draft.lines.every((l) => !l.item_id || units.has(l.item_id)) && Boolean(draft.doc), [draft.lines, units, draft.doc]);
  const slotsByTruck = useMemo(() => {
    const m = new Map<string, PalletSlot[]>();
    for (const id of truckIds) {
      const v = vehicles.get(id);
      if (v) m.set(id, truckSlots(v, draft.lines, units));
    }
    return m;
  }, [truckIds, vehicles, draft.lines, units]);

  const others = useMemo(() => {
    const m = new Map<string, PalletSlot[]>();
    for (const r of yard.rows) {
      if (r.document_id === documentId) continue;
      const v = vehicles.get(r.vehicle_id);
      if (v) m.set(truckKey(r.document_id, r.vehicle_id), truckSlots(v, yard.lines.get(r.document_id) ?? [], units));
    }
    return m;
  }, [yard.rows, yard.lines, vehicles, units, documentId]);

  /* ── trips: what changed in the lines becomes a forklift, never the other way round ── */
  const prev = useRef<Map<string, PalletSlot> | null>(null);
  const trip = useRef(0);
  const dockOf = useCallback(
    (vid: string) => {
      const id = myRows.find((r) => r.vehicle_id === vid)?.dock_id;
      return id && layout.docks.some((d) => d.id === id) ? id : null;
    },
    [myRows, layout],
  );
  // The shelves count in the item's display unit: a pallet is that many of it (not of the base unit).
  const factorOf = useCallback((id: string) => palletFactorInDisplay(units.get(id) as ItemFull | undefined), [units]);

  p.landed.current = (t) => {
    if (pending.current.delete(`${t.lineKey}:${t.spot}`)) bump((n) => n + 1);
  };

  useEffect(() => {
    if (!unitsReady) return;
    const cur = new Map([...slotsByTruck.values()].flat().map((s) => [s.id, s] as const));
    const before = prev.current;
    if (!before) {
      // The draft's first copy is what is already in the trucks: nothing to carry.
      if (draft.lines.length === (draft.doc?.lines.length ?? 0)) prev.current = cur;
      return;
    }
    prev.current = cur;
    let changed = false;
    const loaded = countByItem(others.values());
    for (const [id, s] of before) if (cur.get(id)?.vehicleId === s.vehicleId) loaded.set(s.itemId, (loaded.get(s.itemId) ?? 0) + 1);
    const mk = (s: PalletSlot, kind: Trip['kind'], from: Trip['from'], to: Trip['to']): Trip => ({ id: `${s.id}#${++trip.current}`, kind, itemId: s.itemId, lineKey: s.lineKey, vehicleId: s.vehicleId, spot: s.ordinal, truckSpot: s.spot, truckId: documentId ? truckKey(documentId, s.vehicleId) : undefined, from, to });

    // Gone, or moved before it ever arrived: the forklift gives up, or carries the pallet back.
    const fromShelf = new Set<string>();
    for (const [id, s] of before) {
      const now = cur.get(id);
      if (now && now.vehicleId === s.vehicleId) continue;
      if (!now || pending.current.has(id)) {
        forklift.cancel(s.lineKey, s.ordinal);
        if (pending.current.delete(id)) changed = true;
        if (now) fromShelf.add(id);
      }
    }
    for (const s of [...cur.values()].sort((a, b) => (a.spot ?? 1e9) - (b.spot ?? 1e9))) {
      const was = before.get(s.id);
      if (was && was.vehicleId === s.vehicleId) continue;
      const to = dockOf(s.vehicleId);
      if (!to) continue; // a truck in the staging lane: the pallet is simply there
      pending.current.add(s.id);
      changed = true;
      const fromDock = was && !fromShelf.has(s.id) ? dockOf(was.vehicleId) : null;
      if (fromDock) forklift.load(mk(s, 'transfer', { dockId: fromDock }, { dockId: to }));
      else {
        const from = allocate(layout, stock, factorOf, loaded, s.itemId);
        loaded.set(s.itemId, (loaded.get(s.itemId) ?? 0) + 1);
        forklift.load(mk(s, 'load', from, { dockId: to }));
      }
    }
    if (changed) bump((n) => n + 1);
  }, [slotsByTruck, unitsReady, others, forklift, dockOf, layout, stock, factorOf, draft.lines.length, draft.doc, documentId]);

  /* ── the trucks on the map ── */
  const departing = useRef(false);
  const hidden = pending.current;
  useEffect(() => {
    if (departing.current) return;
    const { trucks } = buildTrucks({
      rows: yard.rows,
      layout,
      status: (id) => (id === documentId ? status : (yard.docs.get(id)?.status ?? 'draft')),
      linesOf: (id) => (id === documentId ? draft.lines : (yard.lines.get(id) ?? [])),
      units,
      vehicles,
      item,
      hidden,
      activeId: documentId,
      extra: named,
      mine: mineOf,
    });
    loading.setTrucks(trucks);
    for (const [vid, ps] of slotsByTruck) {
      const v = vehicles.get(vid);
      const wait = ps.filter((s) => pending.current.has(s.id) && s.spot != null);
      const over = v ? overweightSpots(v, ps) : new Set<number>();
      loading.truckAt(truckKey(documentId, vid))?.setReserved(
        wait.map((s) => s.spot!),
        wait.filter((s) => over.has(s.spot!)).map((s) => s.spot!),
      );
    }
  }, [loading, yard.rows, yard.docs, yard.lines, layout, status, draft.lines, units, vehicles, item, named, mineOf, documentId, slotsByTruck, bumpKey(pending.current)]);

  /* ── the way in and out ── */
  const entered = useRef('');
  const rtl = typeof document !== 'undefined' && getComputedStyle(document.documentElement).direction === 'rtl';
  const panelRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    // Room for the panel before the camera flies, so the truck lands in what it leaves free.
    if (preview) scene.setInsets({ left: 0, right: 0, top: 0, bottom: 0 });
    else if (compact) scene.setInsets({ left: 0, right: 0, top: 0, bottom: Math.round(Math.min(stageSize.height * 0.5, 340)) });
    else scene.setInsets({ left: rtl ? 0 : PANEL_W, right: rtl ? PANEL_W : 0, top: 0, bottom: 0 });
  }, [compact, preview, rtl, scene, Math.round(stageSize.height / 40)]);

  const key = `${vehicleId}@${row?.dock_id ?? ''}`;
  useEffect(() => {
    if (!loading.truckAt(truckKey(documentId, vehicleId)) || entered.current === key) return;
    entered.current = key;
    loading.enter(truckKey(documentId, vehicleId), { instant: p.instant });
    p.onEntered();
  });
  useEffect(
    () => () => {
      forklift.finishAll();
      loading.leave();
      // Mounted again (a development double-run): the camera has to go back into the truck.
      entered.current = '';
    },
    [forklift, loading],
  );

  // This shipment's racks stay in colour; the rest of the floor steps back.
  const focusRacks = useMemo(() => {
    const ids = new Set<string>();
    for (const l of draft.lines) if (l.item_id) for (const r of slotsOfItem(layout, l.item_id)) ids.add(r.rackId);
    return ids;
  }, [draft.lines, layout]);
  useEffect(() => {
    loading.setFocusRacks(focusRacks.size ? focusRacks : null);
  }, [loading, focusRacks]);

  const leave = useCallback(() => {
    forklift.finishAll();
    onLeave();
  }, [forklift, onLeave]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || preview) return;
      if ((e.target as HTMLElement | null)?.closest?.('input,textarea,select,[role=menu],[role=dialog],[role=listbox]')) return;
      leave();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [leave, preview]);

  /* ── products: slots to pulse, arrows to the ones off-screen, glance ── */
  const [arrows, setArrows] = useState<{ ref: SlotRef; angle: number }[]>([]);
  const hover = useCallback(
    (itemId: string | null) => {
      if (!itemId) {
        loading.pulseSlots([]);
        setArrows([]);
        return;
      }
      const all = slotsOfItem(layout, itemId);
      const stocked = all.filter((r) => (stock[slotKey(r)]?.qty ?? 0) > 0);
      setArrows(loading.pulseSlots(stocked.length ? stocked : all).offscreen);
    },
    [loading, layout, stock],
  );
  useEffect(() => () => loading.glance(null), [loading]);
  const codeOf = useCallback((ref: SlotRef) => {
    const r = findRack(layout, ref.rackId);
    return r ? slotCode(r, ref.level, ref.bay) : '';
  }, [layout]);

  /* ── a tapped pallet ── */
  const [picked, setPicked] = useState<{ vehicleId: string; itemId: string; at: Point } | null>(null);
  p.select.current = (tk, i, at) => {
    const t = parseTruckKey(tk);
    if (t.documentId === documentId) setPicked({ vehicleId: t.vehicleId, itemId: i, at });
  };
  useEffect(() => setPicked(null), [vehicleId]);
  const sums = useMemo(() => summarize([...vehicles.values()], truckIds, draft.lines, units), [vehicles, truckIds, draft.lines, units]);
  const pickedLine = picked ? draft.lines.find((l) => l.item_id === picked.itemId && l.vehicle_id === picked.vehicleId && num(l.qty) > 0) : undefined;
  useEffect(() => {
    if (picked && !pickedLine) setPicked(null);
  }, [picked, pickedLine]);

  /* ── ramps ── */
  const freeDocks = useMemo(() => layout.docks.filter((d) => !yard.rows.some((r) => r.dock_id === d.id)), [layout, yard.rows]);
  const move = async (dockId: string) => {
    try {
      await assign.mutateAsync({ documentId, vehicleId, locationId, dockId, candidates: [] });
    } catch (e) {
      if (e instanceof ApiError && e.code === 'dock.taken') {
        toast.error(TAKEN_MSG);
        void yard.refetchDocks();
      } else toast.error(e instanceof ApiError ? e.userMessage : 'לא הצלחנו להעביר את המשאית.');
    }
  };

  /* ── trucks joining and leaving this shipment ── */
  const toastFail = (e: unknown, msg: string) => toast.error(e instanceof ApiError ? e.userMessage : msg);
  const addTruck = async (vid: string) => {
    draft.addTruck(vid);
    try {
      const r = await assign.mutateAsync({ documentId, vehicleId: vid, locationId, dockId: null, candidates: candidatesOf(layout) });
      if (r.dock_id === null) toast.message(FIRST_FREE_MSG);
      onOpen(documentId, vid);
    } catch (e) {
      draft.removeTruck(vid);
      toastFail(e, 'לא הצלחנו להוסיף את המשאית.');
    }
  };
  /** The truck leaves: its lines (if any) go to `to`, and its ramp is freed. */
  const leaving = useRef(new Set<string>());
  useEffect(() => {
    for (const id of [...leaving.current]) if (!truckIds.includes(id)) leaving.current.delete(id);
  }, [truckIds]);
  const dropTruck = (vid: string, to?: string) => {
    if (leaving.current.has(vid)) return;
    leaving.current.add(vid);
    draft.removeTruck(vid, to);
    if (myRows.some((r) => r.vehicle_id === vid))
      unassign.mutate(
        { documentId, vehicleId: vid },
        {
          onError: (e) => {
            leaving.current.delete(vid);
            toastFail(e, 'לא הצלחנו לפנות את הרמפה.');
          },
        },
      );
    const next = to ?? truckIds.find((t) => t !== vid);
    if (vid === vehicleId && next) onOpen(documentId, next);
  };
  const removeTruck = (vid: string) => {
    const to = truckIds.find((t) => t !== vid);
    if (to) dropTruck(vid, to);
  };
  // Every line of a truck moved to another (a pallet's "move", the editor's truck select, auto-split): the truck is no longer on this shipment.
  const prevLines = useRef<Line[] | null>(null);
  useEffect(() => {
    const before = prevLines.current;
    prevLines.current = draft.lines;
    if (!before || !editable || draft.lines.length === 0) return;
    const live = (l: Line) => Boolean(l.item_id) && num(l.qty) > 0;
    const replaced = before.every((l) => !draft.lines.some((n) => n.key === l.key));
    const gone = truckIds.filter((id) => {
      const had = before.filter((l) => l.vehicle_id === id && live(l));
      if (!had.length || draft.lines.some((l) => l.vehicle_id === id && live(l))) return false;
      return replaced || had.every((l) => draft.lines.some((n) => n.key === l.key && n.vehicle_id !== id && live(n)));
    });
    if (gone.length && gone.length < truckIds.length) for (const id of gone) dropTruck(id);
    // Safe: this compares the previous and current lines, so it must run only when `draft.lines` changes;
    // `truckIds`, `editable` and `dropTruck` are read fresh from this render and re-running on them would
    // drop trucks the user just added (they have no lines yet).
  }, [draft.lines]);

  /* ── dispatch: posted already; curtains close and the trucks drive out ── */
  const dispatch = () => {
    departing.current = true;
    forklift.finishAll();
    const mine = truckIds.map((id) => truckKey(documentId, id)).filter((id) => loading.truckAt(id));
    let left = mine.length;
    const done = () => {
      void Promise.all([qc.invalidateQueries({ queryKey: ['docks'] }), qc.invalidateQueries({ queryKey: qk.docs })]).then(onLeave, onLeave);
    };
    if (!left) return done();
    mine.forEach((id, i) =>
      loading.truckAt(id)!.driveOff(() => {
        if (--left === 0) done();
      }, i * 250),
    );
  };

  const overflow = (slotsByTruck.get(vehicleId) ?? []).filter((s) => s.spot == null).length;
  const wait = useMemo(() => {
    const out = new Set<string>();
    const loadedAll = countByItem([...others.values(), ...slotsByTruck.values()]);
    const slotted = new Set(Object.values(layout.assign));
    for (const id of slotted) if (allocate(layout, stock, factorOf, loadedAll, id) === 'staging') out.add(id);
    return out;
  }, [others, slotsByTruck, layout, stock, factorOf]);

  const here = slotsByTruck.get(vehicleId) ?? [];
  const site = locations?.find((l) => l.id === locationId)?.name ?? 'מחסן';
  const doc = draft.doc;
  const number = doc?.display_number ?? (doc?.number != null ? String(doc.number) : null);

  if (preview) return <span className="sr-only" data-testid="truck-pallets" data-total={here.length} data-landed={here.filter((s) => !pending.current.has(s.id)).length} />;
  return (
    <div className="pointer-events-none absolute inset-0 z-20">
      <div className={compact ? 'absolute start-3 top-16 flex max-w-[calc(100%-24px)]' : 'absolute start-3 top-3 flex max-w-[calc(100%-24px)]'}>
        <Breadcrumb site={site} dock={docked?.label ?? null} shipment={number ? `משלוח #${number}` : 'משלוח חדש'} onBack={leave} freeDocks={freeDocks} onMove={(d) => void move(d)} canMove={editable} />
      </div>
      <div
        ref={panelRef}
        className={compact ? 'pointer-events-auto absolute inset-x-0 bottom-0 [&>aside]:!max-h-[46dvh]' : 'pointer-events-auto absolute start-3 top-16 bottom-3 flex'}
        style={compact ? undefined : { width: PANEL_W - 12 }}
      >
        <LoadingPanel
          draft={draft}
          truckId={vehicleId}
          trucks={truckIds}
          mode={compact ? 'sheet' : 'side'}
          queued={queued}
          overflow={overflow}
          selectedPallet={picked ? { vehicleId: picked.vehicleId, itemId: picked.itemId } : null}
          shortOnShelves={wait}
          onSelectTruck={(v) => onOpen(documentId, v)}
          onAddTruck={(v) => void addTruck(v)}
          onRemoveTruck={removeTruck}
          onHoverItem={hover}
          onFinishTrips={() => forklift.finishAll()}
          onBack={leave}
          onDispatch={dispatch}
          onClearPallet={() => setPicked(null)}
        />
      </div>
      {/* What the 3D truck holds, for people who cannot see it (and for the tests): all pallets, and those already set down. */}
      <span className="sr-only" data-testid="truck-pallets" data-total={here.length} data-landed={here.filter((s) => !pending.current.has(s.id)).length} />
      <EdgeArrows arrows={arrows} size={stageSize} onGlance={(r) => loading.glance(r)} codeOf={codeOf} />
      {picked && pickedLine && !compact && (
        <PalletCard
          line={pickedLine}
          units={units}
          summaries={sums}
          editable={editable}
          at={picked.at}
          stage={stageSize}
          onQty={draft.setQty}
          onRemove={draft.remove}
          onMove={draft.move}
          onClose={() => setPicked(null)}
        />
      )}
    </div>
  );
}

/** A number that changes whenever the set of pending pallets does, so an effect can depend on it. */
function bumpKey(s: Set<string>) {
  return [...s].sort().join(',');
}
