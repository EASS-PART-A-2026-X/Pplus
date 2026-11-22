import * as DM from '@radix-ui/react-dropdown-menu';
import {
  Box,
  ChevronDown,
  ChevronUp,
  Map as MapIcon,
  Maximize2,
  Minimize2,
  Minus,
  PanelLeftClose,
  PanelLeftOpen,
  Pencil,
  Plus,
  RotateCw,
  Save,
  Scan,
  Search,
  Sparkles,
  Trash2,
  TriangleAlert,
  Redo2,
  Undo2,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import { Link, useSearchParams } from 'react-router';
import { toast } from 'sonner';
import type { Item as ApiItem } from '@/api/client';
import { useAllItems, useLocations } from '@/api/hooks';
import { BidiText } from '@/components/bidi';
import { ItemPicker } from '@/components/item-picker';
import { ConfirmDialog } from '@/components/overlay';
import { Button, Chip, ErrorState, IconButton, Kbd, Skeleton } from '@/components/ui';
import { Qty } from '@/features/explain';
import {
  MAX_BAYS,
  SNAP,
  addRack,
  assignSlot,
  autoPlace,
  fillOf,
  matchItems,
  maxLevels,
  moveRack,
  placementProblem,
  placements,
  prune,
  removeRack,
  resizeRack,
  rotateRack,
  slotCode,
  slotKey,
  slotsOfItem,
  type EditResult,
  type Item,
  type Layout,
  type Placement,
  type Rack,
  type RackKind,
  type SlotRef,
  type StockMap,
} from '@/features/warehouse/model';
import { WarehouseScene, type ColorMode, type HoverInfo, type Selection, type ViewMode } from '@/features/warehouse/scene';
import { defaultLayout } from '@/features/warehouse/template';
import { LookEditor } from '@/features/warehouse/look-editor';
import { defaultPack, useLooks, type Looks } from '@/features/warehouse/looks';
import '@/features/warehouse/warehouse.css';
import { ReservePanel } from '@/features/warehouse/reserve-panel';
import { SiteBar } from '@/features/warehouse/site-bar';
import {
  activeSite,
  addSite,
  combine,
  combineStock,
  loadSites,
  placedElsewhere,
  removeSite,
  renameSite,
  saveSites,
  splitRackId,
  stockAcross,
  withLayout,
  type NewSiteKind,
  type Sites,
} from '@/features/warehouse/sites';
import { StructureEditor } from '@/features/warehouse/structure-editor';
import { useCopy } from '@/features/warehouse/labs/copy';
import { useLenses } from '@/features/warehouse/labs/lenses';
import { useLive } from '@/features/warehouse/labs/live';
import { useMultiselect } from '@/features/warehouse/labs/multiselect';
import { usePlacement } from '@/features/warehouse/labs/placement';
import { usePlan } from '@/features/warehouse/labs/plan';
import { useRadial } from '@/features/warehouse/labs/radial';
import { LabsPanel, useLabs, type LabCtx, type LabOutput } from '@/features/warehouse/labs/registry';
import { useRoute } from '@/features/warehouse/labs/route';
import { useXray } from '@/features/warehouse/labs/xray';
import { useBlueprint } from '@/features/warehouse/build/blueprint';
import { useBrush } from '@/features/warehouse/build/brush';
import { useBuildBar } from '@/features/warehouse/build/build-bar';
import { useFurniture } from '@/features/warehouse/build/furniture';
import { resetTool } from '@/features/warehouse/build/tool';
import { cx } from '@/lib/cx';
import { fmtNum, fmtQty, num } from '@/lib/format';
import { stockState } from '@/lib/stock';

/** The map's view of an item, with its on-device look (colour, packaging) merged in. */
const toModel = (it: ApiItem, looks: Looks): Item => ({
  id: it.id,
  sku: it.sku,
  name: it.name_he,
  unit: it.display_uom_code,
  onHand: num(it.stat.on_hand_display),
  low: stockState(it) !== 'ok',
  color: looks[it.id]?.color,
  pack: looks[it.id]?.pack ?? defaultPack(it.display_uom_code),
});

const pct = (r: number) => `${Math.round(r * 100)}%`;

/**
 * The warehouse map: a 3D model of the floor that answers "where is it?" for every item, and an
 * edit mode for shaping the floor and deciding which item lives in which slot.
 * Quantities are the ledger's; the floor plan and slot assignments are kept on this device
 * until the API can hold them (docs/specs/backlog.md, "Warehouse map").
 */
export function WarehousePage() {
  const itemsQ = useAllItems();
  const locations = useLocations().data;
  const [params, setParams] = useSearchParams();
  const highlightId = params.get('item');

  const apiItems = useMemo(() => (itemsQ.data ?? []).filter((i) => i.is_active), [itemsQ.data]);
  const apiById = useMemo(() => new Map(apiItems.map((i) => [i.id, i])), [apiItems]);
  const { looks } = useLooks();
  const items = useMemo(() => apiItems.map((it) => toModel(it, looks)), [apiItems, looks]);
  const itemById = useMemo(() => new Map(items.map((i) => [i.id, i])), [items]);

  /* ── The plan: saved warehouses, or a first proposal built from the catalog ── */
  const locationName = locations?.find((l) => l.is_default)?.name ?? 'מחסן ראשי';
  const [sites, setSites] = useState<Sites | null>(() => loadSites());
  // `base` is the working copy of the active warehouse's plan; saving writes it back into `sites`.
  const [base, setBase] = useState<Layout | null>(() => (sites ? activeSite(sites).layout : null));
  const [combined, setCombined] = useState(false);
  const [proposal, setProposal] = useState(false);
  const [undo, setUndo] = useState<Layout[]>([]);
  const [redo, setRedo] = useState<Layout[]>([]);
  const [editing, setEditing] = useState(false);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const editStart = useRef<Layout | null>(null);

  useEffect(() => {
    if (base !== null || !itemsQ.isSuccess) return;
    const first = autoPlace(defaultLayout(), items).layout;
    setBase(first);
    setSites({ active: 's1', sites: [{ id: 's1', name: locationName, layout: first }] });
    setProposal(true);
  }, [base, itemsQ.isSuccess, items, locationName]);

  const itemIds = useMemo(() => new Set(items.map((i) => i.id)), [items]);
  const workLayout = useMemo(() => (base && itemsQ.isSuccess ? prune(base, itemIds) : base), [base, itemIds, itemsQ.isSuccess]);
  const activeId = sites?.active ?? 's1';
  // Every warehouse as it stands now: the active one with its unsaved edits.
  const siteList = useMemo(
    () =>
      (sites?.sites ?? []).map((s) =>
        s.id === activeId && workLayout ? { ...s, layout: workLayout } : itemsQ.isSuccess ? { ...s, layout: prune(s.layout, itemIds) } : s,
      ),
    [sites, activeId, workLayout, itemIds, itemsQ.isSuccess],
  );
  const perSite = useMemo(() => stockAcross(siteList, items), [siteList, items]);
  const elsewhere = useMemo(() => placedElsewhere(siteList, activeId), [siteList, activeId]);
  // What the map and the side panel show: one warehouse, or all of them side by side (read-only).
  const showAll = combined && siteList.length > 1 && !editing;
  const layout = useMemo(() => (showAll ? combine(siteList) : workLayout), [showAll, siteList, workLayout]);
  const stock = useMemo<StockMap>(
    () => (showAll ? combineStock(perSite) : (perSite.get(activeId) ?? {})),
    [showAll, perSite, activeId],
  );
  const plc = useMemo(() => (layout ? placements(layout, items) : []), [layout, items]);
  const lowIds = useMemo(() => new Set(items.filter((i) => i.low).map((i) => i.id)), [items]);

  /* ── View state ──────────────────────────────────────────────────────── */
  const [selection, setSelection] = useState<Selection>(null);
  const [hover, setHover] = useState<HoverInfo | null>(null);
  const [colorMode, setColorMode] = useState<ColorMode>('real');
  const [view, setView] = useState<ViewMode>('3d');
  const [dragState, setDragState] = useState<{ code: string; problem: string | null } | null>(null);
  const [glError, setGlError] = useState(false);
  const [ready, setReady] = useState(false);
  // Full-window mode: the map fills the window, the toolbar and the side panel float over it.
  // On a phone the map opens full-window, like a map app: tools folded, details as a bottom sheet
  // that opens when something is chosen.
  const phone = usePhone();
  const [full, setFull] = useState(phone);
  const [panelOpen, setPanelOpen] = useState(!phone);
  const [toolsOpen, setToolsOpen] = useState(!phone);
  useEffect(() => {
    if (phone && selection) setPanelOpen(true);
  }, [phone, selection]);
  const topRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLElement>(null);
  const ovTopRef = useRef<HTMLDivElement>(null);
  // CSS offsets for the stage's own chrome (full-window only), and the camera's covered margins.
  const [inset, setInset] = useState({ top: 0, end: 0, bottom: 0, left: 0, right: 0, camTop: 0 });

  const hostRef = useRef<HTMLDivElement>(null);
  const sceneRef = useRef<WarehouseScene | null>(null);
  const [sceneObj, setSceneObj] = useState<WarehouseScene | null>(null);

  const apply = useCallback(
    (r: EditResult) => {
      if (!r.ok) {
        toast.error(r.reason);
        return false;
      }
      if (layout) setUndo((u) => [...u.slice(-49), layout]);
      setRedo([]); // a new edit forks history: nothing left to redo
      setBase(r.layout);
      return true;
    },
    [layout],
  );

  const labOut = useRef<LabOutput[]>([]);
  // The scene outlives renders; it always calls the latest handlers through this ref.
  const handlers = useRef({
    validate: (_id: string, _x: number, _z: number): string | null => null,
    dragEnd: (_id: string, _x: number, _z: number) => {},
  });
  handlers.current = {
    validate: (id, x, z) => {
      for (const o of labOut.current) {
        const v = o.dragValidate?.(id, x, z);
        if (v !== undefined) return v;
      }
      const r = layout?.racks.find((k) => k.id === id);
      return r && layout ? placementProblem(layout, { ...r, x, z }) : null;
    },
    dragEnd: (id, x, z) => {
      if (labOut.current.some((o) => o.dragEnd?.(id, x, z))) return;
      if (layout) apply(moveRack(layout, id, x, z));
    },
  };

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    try {
      sceneRef.current = new WarehouseScene(host, {
        onPick: setSelection,
        onHover: setHover,
        onDragState: setDragState,
        validate: (id, x, z) => handlers.current.validate(id, x, z),
        onDragEnd: (id, x, z) => handlers.current.dragEnd(id, x, z),
      });
      setSceneObj(sceneRef.current);
      setReady(true);
    } catch {
      setGlError(true); // no WebGL: the side panel and rack elevations still work
    }
    return () => {
      sceneRef.current?.dispose();
      sceneRef.current = null;
      setSceneObj(null);
    };
  }, []);

  // Switching warehouse (or to all of them) re-frames the camera once the new floor is in.
  const framed = useRef('');
  useEffect(() => {
    if (!ready || !layout) return;
    sceneRef.current?.setData(layout, stock, items, lowIds);
    const key = showAll ? 'all' : activeId;
    if (framed.current && framed.current !== key) sceneRef.current?.home();
    framed.current = key;
  }, [ready, layout, stock, items, lowIds, showAll, activeId]);
  useEffect(() => sceneRef.current?.setColorMode(colorMode), [ready, colorMode]);
  useEffect(() => sceneRef.current?.setView(view), [ready, view]);
  useEffect(() => sceneRef.current?.setEditing(editing), [ready, editing]);
  useEffect(() => sceneRef.current?.setSelection(selection), [ready, selection, layout]);

  // The page behind the full-window map must not scroll under it.
  useEffect(() => {
    if (!full) return;
    const root = document.documentElement;
    const prev = root.style.overflow;
    root.style.overflow = 'hidden';
    return () => {
      root.style.overflow = prev;
    };
  }, [full]);
  // The stage's own chrome (search, view switches, legend, zoom) steps aside for the widgets, and
  // the camera frames the floor in what is left uncovered (below the search and view switches too).
  const hasLayout = layout !== null;
  useLayoutEffect(() => {
    const measure = () => {
      const stage = hostRef.current?.parentElement?.getBoundingClientRect();
      const ov = ovTopRef.current?.getBoundingClientRect();
      const camTop = stage && ov ? Math.max(0, Math.round(ov.bottom - stage.top)) : 0;
      if (!full) {
        setInset({ top: 0, end: 0, bottom: 0, left: 0, right: 0, camTop });
        return;
      }
      const top = topRef.current?.getBoundingClientRect();
      const pan = panelRef.current?.getBoundingClientRect();
      const docked = pan ? pan.top > window.innerHeight / 2 : false; // a phone: panel at the bottom
      const side = pan && !docked ? Math.round(pan.width + 12) : 0;
      const onLeft = pan ? pan.left < window.innerWidth / 2 : true;
      setInset({
        top: top ? Math.round(top.bottom) : 0,
        end: side,
        bottom: pan && docked ? Math.round(window.innerHeight - pan.top) : 0,
        left: onLeft ? side : 0,
        right: onLeft ? 0 : side,
        camTop,
      });
    };
    measure();
    const obs = new ResizeObserver(measure);
    for (const el of [topRef.current, panelRef.current, ovTopRef.current, hostRef.current]) if (el) obs.observe(el);
    window.addEventListener('resize', measure);
    return () => {
      obs.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, [full, panelOpen, toolsOpen, hasLayout]);
  // The camera centres the floor in the part of the window the widgets leave uncovered.
  useEffect(() => {
    // From above, the back wall must clear the search and switches; in 3D only the floating toolbar
    // counts (what hides under the switches there is far floor, and a tight frame matters more).
    // A bottom sheet (phone) covers the map without moving it, as in map apps: re-centring the
    // camera whenever the sheet opens would slide the floor out from under the finger.
    const top = view === 'top' ? inset.camTop : inset.top;
    sceneRef.current?.setInsets({ left: inset.left, right: inset.right, top, bottom: 0 });
  }, [ready, inset, view]);
  const toggleFull = () => {
    setFull((f) => !f);
    // Keyboard focus stays on the map, so arrows, R and Esc keep working in the new mode.
    requestAnimationFrame(() => hostRef.current?.parentElement?.focus({ preventScroll: true }));
  };

  const matches = useMemo(
    () => (highlightId && layout ? slotsOfItem(layout, highlightId) : null),
    [highlightId, layout],
  );
  useEffect(() => sceneRef.current?.setMatches(matches), [ready, matches]);

  // Arriving with ?item=… (or picking a search result) flies to the item's first slot, once.
  const flownTo = useRef<string | null>(null);
  useEffect(() => {
    if (!ready || !highlightId || !matches?.length || flownTo.current === highlightId) return;
    flownTo.current = highlightId;
    sceneRef.current?.focusSlot(matches[0]!);
  }, [ready, highlightId, matches]);

  const setHighlight = (id: string | null) => {
    const next = new URLSearchParams(params);
    if (id) next.set('item', id);
    else next.delete('item');
    if (!id) flownTo.current = null;
    setParams(next, { replace: true });
  };

  const selectSlot = (ref: SlotRef, fly = true) => {
    setSelection({ kind: 'slot', ref });
    if (fly) sceneRef.current?.focusSlot(ref);
  };
  const selectRack = (id: string) => {
    setSelection({ kind: 'rack', id });
    sceneRef.current?.focusRack(id);
  };

  /* ── Editing ─────────────────────────────────────────────────────────── */
  /* ── Warehouses ──────────────────────────────────────────────────────── */
  const pendingEdit = useRef(false);
  const commitSites = (next: Sites) => {
    if (!saveSites(next)) {
      toast.error('השמירה נכשלה: לדפדפן אין גישה לאחסון המקומי.');
      return false;
    }
    setSites(next);
    setProposal(false);
    return true;
  };
  /** The list as it stands, with the active warehouse's current plan folded in. */
  const sitesNow = (): Sites | null => (sites && workLayout ? withLayout(sites, activeId, workLayout) : sites);
  const switchSite = (id: string, sel: Selection = null) => {
    const now = sitesNow();
    const target = now?.sites.find((s) => s.id === id);
    if (!now || !target) return;
    if (id !== activeId) {
      commitSites({ ...now, active: id });
      setBase(target.layout);
      flownTo.current = null;
    }
    setCombined(false);
    setSelection(sel);
  };
  const addWarehouse = (kind: NewSiteKind) => {
    const now = sitesNow();
    if (!now) return;
    const next = addSite(now, kind, workLayout ?? undefined);
    if (!commitSites(next)) return;
    setBase(activeSite(next).layout);
    setCombined(false);
    setSelection(null);
    toast.success(`נוסף "${activeSite(next).name}"`);
  };
  const renameWarehouse = (name: string) => {
    const now = sitesNow();
    if (!now) return false;
    const r = renameSite(now, activeId, name);
    if (!r.ok) {
      toast.error(r.reason);
      return false;
    }
    return commitSites(r.sites);
  };
  const removeWarehouse = () => {
    const now = sitesNow();
    if (!now) return;
    const r = removeSite(now, activeId);
    if (!r.ok) {
      toast.error(r.reason);
      return;
    }
    if (!commitSites(r.sites)) return;
    setBase(activeSite(r.sites).layout);
    setSelection(null);
  };
  /** From the combined view: open the warehouse that holds the selection, in edit mode. */
  const editFromAll = () => {
    // Combined ids are `<site>~<id>` for racks and furniture alike.
    const id = selection?.kind === 'slot' ? selection.ref.rackId : selection ? selection.id : null;
    const split = id ? splitRackId(id) : null;
    if (!split || !selection) return;
    pendingEdit.current = true;
    switchSite(
      split.siteId,
      selection.kind === 'slot'
        ? { kind: 'slot', ref: { ...selection.ref, rackId: split.rackId } }
        : { kind: selection.kind, id: split.rackId },
    );
  };

  const startEdit = () => {
    if (showAll) return editFromAll();
    editStart.current = layout;
    setUndo([]);
    setRedo([]);
    setEditing(true);
  };
  useEffect(() => {
    if (!pendingEdit.current || showAll || !workLayout) return;
    pendingEdit.current = false;
    editStart.current = workLayout;
    setUndo([]);
    setRedo([]);
    setEditing(true);
  }, [showAll, workLayout, activeId]);
  const save = () => {
    if (!workLayout || !sites) return;
    if (!commitSites(withLayout(sites, activeId, workLayout))) return;
    setProposal(false);
    setEditing(false);
    setUndo([]);
    setRedo([]);
    toast.success('הפריסה נשמרה במכשיר הזה');
  };
  const discard = () => {
    if (editStart.current) setBase(editStart.current);
    setUndo([]);
    setRedo([]);
    setEditing(false);
    setConfirmDiscard(false);
    setSelection(null);
  };
  const undoOne = () => {
    const prev = undo[undo.length - 1];
    if (!prev) return;
    if (workLayout) setRedo((r) => [...r, workLayout]);
    setBase(prev);
    setUndo((u) => u.slice(0, -1));
  };
  const redoOne = () => {
    const next = redo[redo.length - 1];
    if (!next) return;
    if (workLayout) setUndo((u) => [...u.slice(-49), workLayout]);
    setBase(next);
    setRedo((r) => r.slice(0, -1));
  };
  const runAutoPlace = () => {
    if (!layout) return;
    // Items that already have a place in another warehouse stay there.
    const r = autoPlace(
      layout,
      items.filter((i) => !elsewhere.has(i.id)),
    );
    if (!r.placed) {
      toast.message(r.left ? 'אין מספיק תאים פנויים. הוסיפו מדף או פנו תאים.' : 'כל המוצרים שבמלאי כבר משובצים.');
      return;
    }
    apply({ ok: true, layout: r.layout });
    toast.success(r.left ? `שובצו ${r.placed} מוצרים. ל-${r.left} לא נמצא מקום.` : `שובצו ${r.placed} מוצרים`);
  };
  const addNewRack = (zoneId: string, kind: RackKind) => {
    if (!layout) return;
    const id = `r-${crypto.randomUUID().slice(0, 8)}`;
    if (apply(addRack(layout, zoneId, kind, id))) setSelection({ kind: 'rack', id });
  };

  const selectedRack = selection?.kind === 'rack' ? layout?.racks.find((r) => r.id === selection.id) : undefined;

  /* ── Labs: optional features, each switchable in the "ניסיוני" panel ─── */
  const labs = useLabs();
  const ctx: LabCtx = {
    scene: sceneObj,
    layout,
    editStart: editing ? editStart.current : null,
    stock,
    items,
    itemById,
    selection,
    setSelection,
    editing,
    startEdit,
    apply,
    highlightId,
    setHighlight,
    colorMode,
    setColorMode,
    view,
    setView,
  };
  // Build mode (always on; not labs): furniture, build bar, drawing the building, product brush.
  useEffect(() => {
    if (!editing) resetTool();
  }, [editing]);
  const outs: LabOutput[] = [
    useFurniture(ctx),
    useBuildBar(ctx),
    useBlueprint(ctx),
    useBrush(ctx),
    useXray(ctx, labs.on('xray')), // lab: xray
    useLenses(ctx, labs.on('lenses')), // lab: lenses
    usePlacement(ctx, labs.on('placement')), // lab: placement (before multiselect: it adjusts the lead rack)
    usePlan(ctx, labs.on('plan')), // lab: plan
    useMultiselect(ctx), // multi-select: always on (mouse, keyboard and touch)
    useCopy(ctx, labs.on('copy')), // lab: copy
    useRadial(ctx, labs.on('radial')), // lab: radial
    useRoute(ctx, labs.on('route')), // lab: route
    useLive(ctx, labs.on('live')), // lab: live
  ];
  labOut.current = outs;
  const first = <K extends keyof LabOutput>(k: K): LabOutput[K] | undefined => outs.find((o) => o[k] != null)?.[k];
  const requestSave = () => {
    if (!outs.some((o) => o.interceptSave?.(save))) save();
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const tag = (e.target as HTMLElement).tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    // Keys typed inside a lab menu or dialog belong to it, not to the map.
    if ((e.target as HTMLElement).closest?.('[role=menu],[role=dialog]')) return;
    if (outs.some((o) => o.onKey?.(e))) return;
    if (e.key === 'Escape') {
      if (selection) setSelection(null);
      else if (highlightId) setHighlight(null);
      else if (full) setFull(false);
      return;
    }
    if (!editing || !layout) return;
    // Physical keys, so undo/redo also work on a Hebrew keyboard layout.
    if ((e.ctrlKey || e.metaKey) && (e.code === 'KeyY' || (e.code === 'KeyZ' && e.shiftKey))) {
      e.preventDefault();
      redoOne();
      return;
    }
    if ((e.ctrlKey || e.metaKey) && (e.code === 'KeyZ' || e.key.toLowerCase() === 'z')) {
      e.preventDefault();
      undoOne();
      return;
    }
    if (!selectedRack) return;
    // Keyboard alternative to dragging: arrows nudge one grid step.
    const step: Record<string, [number, number]> = {
      ArrowLeft: [-SNAP, 0],
      ArrowRight: [SNAP, 0],
      ArrowUp: [0, -SNAP],
      ArrowDown: [0, SNAP],
    };
    const d = step[e.key];
    if (d) {
      e.preventDefault();
      apply(moveRack(layout, selectedRack.id, selectedRack.x + d[0], selectedRack.z + d[1]));
    } else if (e.key.toLowerCase() === 'r') apply(rotateRack(layout, selectedRack.id));
    else if (e.key === 'Delete' && apply(removeRack(layout, selectedRack.id))) setSelection(null);
  };

  /* ── Derived figures ─────────────────────────────────────────────────── */
  const total = useMemo(() => (layout ? fillOf(layout, stock, layout.racks) : null), [layout, stock]);
  // "No place on the map" means no slot in any warehouse.
  const unplaced = plc.filter((p) => p.unplaced && (showAll || !elsewhere.has(p.item.id)));
  const lowPlaced = plc.filter((p) => p.low && p.slots.length > 0);
  const siteName = sites ? activeSite(sites).name : locationName;
  const highlighted = highlightId ? itemById.get(highlightId) : undefined;
  // The searched item lives only in another warehouse: offer to go there.
  const otherSite =
    !showAll && highlightId && !matches?.length ? siteList.find((s) => s.id !== activeId && Object.values(s.layout.assign).includes(highlightId)) : undefined;

  const panel =
    layout &&
    (selection?.kind === 'slot' ? (
      <SlotPanel
        key={slotKey(selection.ref)}
        layout={layout}
        stock={stock}
        slot={selection.ref}
        item={itemById.get(layout.assign[slotKey(selection.ref)] ?? '')}
        apiItem={apiById.get(layout.assign[slotKey(selection.ref)] ?? '')}
        highlightId={highlightId}
        editing={editing}
        onClose={() => setSelection(null)}
        onSelectSlot={selectSlot}
        onHighlight={setHighlight}
        onStartEdit={startEdit}
        onAssign={(id) => apply(assignSlot(layout, selection.ref, id))}
      />
    ) : selectedRack ? (
      <RackPanel
        key={selectedRack.id}
        layout={layout}
        stock={stock}
        rack={selectedRack}
        items={itemById}
        highlightId={highlightId}
        editing={editing}
        onClose={() => setSelection(null)}
        onSelectSlot={(ref) => selectSlot(ref, false)}
        onHighlight={setHighlight}
        onResize={(bays, levels) => apply(resizeRack(layout, selectedRack.id, bays, levels))}
        onRotate={() => apply(rotateRack(layout, selectedRack.id))}
        onRemove={() => apply(removeRack(layout, selectedRack.id)) && setSelection(null)}
        extra={
          editing ? (
            <>
              <ReservePanel layout={layout} rack={selectedRack} apply={apply} />
              {outs.map((o, i) => <div key={i}>{o.rackTools?.(selectedRack)}</div>)}
            </>
          ) : null
        }
      />
    ) : (
      <>
        {editing && (
          <div className="mb-4">
            <StructureEditor layout={layout} apply={apply} onFocusZone={(id) => sceneRef.current?.focusZone(id)} />
          </div>
        )}
        {outs.map((o, i) => o.overviewCard && <div key={i} className="mb-4">{o.overviewCard}</div>)}
        <Overview
        layout={layout}
        stock={stock}
        unplaced={unplaced}
        low={lowPlaced}
        editing={editing}
        onZone={(id) => sceneRef.current?.focusZone(id)}
        onRack={selectRack}
        onHighlight={setHighlight}
        onAutoPlace={runAutoPlace}
        onCapacity={(n) => apply({ ok: true, layout: { ...layout, slotCapacity: n } })}
        />
      </>
    ));

  const subtitle = (
    <>
      {showAll ? `כל המחסנים (${siteList.length})` : siteName}
      {total && (
        <>
          {' · '}
          <span className="tnum">
            {fmtNum(total.occupied)} מתוך {fmtNum(total.slots)} תאים תפוסים
          </span>
        </>
      )}
    </>
  );
  const actions = (
    <>
      <LabsPanel labs={labs} />
      {editing ? (
        <>
          <AddRackMenu layout={layout} onAdd={addNewRack} />
          {outs.map((o, i) => o.editToolbar && <span key={i} className="contents">{o.editToolbar}</span>)}
          <Button icon={<Sparkles className="size-4" />} onClick={runAutoPlace}>
            שבץ אוטומטית
          </Button>
          <Button variant="quiet" icon={<Undo2 className="size-4" />} onClick={undoOne} disabled={!undo.length}>
            בטל פעולה
          </Button>
          <IconButton label="בצע שוב (Ctrl+Shift+Z)" onClick={redoOne} disabled={!redo.length}>
            <Redo2 className="size-4" />
          </IconButton>
          <Button variant="quiet" onClick={() => (undo.length ? setConfirmDiscard(true) : discard())}>
            צא בלי לשמור
          </Button>
          <Button variant="primary" icon={<Save className="size-4" />} onClick={requestSave}>
            שמור פריסה
          </Button>
        </>
      ) : (
        <>
          {proposal && (
            <Button icon={<Save className="size-4" />} onClick={save}>
              שמור פריסה
            </Button>
          )}
          <Button
            variant="primary"
            icon={<Pencil className="size-4" />}
            onClick={startEdit}
            disabled={!layout || (showAll && !selection)}
            title={showAll && !selection ? 'בחרו מדף או תא כדי לערוך את המחסן שלו' : undefined}
            data-guide="wh-edit"
          >
            ערוך פריסה
          </Button>
        </>
      )}
    </>
  );
  const siteBar = sites && (
    <SiteBar
      sites={sites.sites.map((s) => ({ id: s.id, name: s.name }))}
      active={activeId}
      all={showAll}
      locked={editing}
      onSwitch={(id) => switchSite(id)}
      onAll={() => {
        setCombined(true);
        setSelection(null);
      }}
      onAdd={addWarehouse}
      onRename={renameWarehouse}
      onRemove={removeWarehouse}
    />
  );
  const asideContent = first('aside') ?? (panel || <Skeleton className="h-64" />);
  const stageVars = {
    '--wh-top': `${inset.top}px`,
    '--wh-end': `${inset.end}px`,
    '--wh-bottom': `${inset.bottom}px`,
  } as CSSProperties;

  // Sibling order below never changes between the two modes (absent parts leave a `false` in
  // their place), so the stage, and the WebGL scene inside it, survive entering and leaving.
  return (
    <div className="page wh-page">
      {!full && (
        <header className="mb-4 flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
          <div className="min-w-0">
            <h1 className="text-title-l font-semibold text-ink">מפת המחסן</h1>
            <p className="mt-1 text-[14px] text-ink-2">
              {subtitle}
              {' · '}
              <span title="השרת עדיין לא שומר את תוכנית המחסן. הכמויות מגיעות מהמלאי בזמן אמת; מיקום המדפים והשיבוץ נשמרים בדפדפן הזה.">
                הפריסה נשמרת במכשיר הזה
              </span>
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {actions}
            <Button variant="quiet" icon={<Maximize2 className="size-4" />} onClick={toggleFull}>
              מסך מלא
            </Button>
          </div>
        </header>
      )}

      {!full && siteBar}

      {!full && proposal && !editing && (
        <p className="mb-3 rounded-m bg-signal-tint px-4 py-2.5 text-[14px] text-ink">
          זו הצעה ראשונית: רצפה לדוגמה, והמוצרים שבמלאי שובצו בה אוטומטית. גררו את המדפים לצורת המחסן שלכם, תקנו
          את השיבוץ ושמרו.
        </p>
      )}
      {itemsQ.isError && <ErrorState error={itemsQ.error} onRetry={() => itemsQ.refetch()} />}

      <div
        className={full ? 'wh-full' : 'wh-main grid gap-4 lg:grid-cols-[minmax(0,1fr)_340px] lg:grid-rows-[minmax(0,1fr)]'}
        style={stageVars}
      >
        {full && (
          <div ref={topRef} className={cx('wh-widget-top', toolsOpen && 'is-open')}>
            <div className="wh-float flex max-w-full min-w-0 flex-wrap items-center gap-2 p-1.5">
              <div className="min-w-0 px-2">
                <h1 className="text-[15px] font-semibold text-ink">מפת המחסן</h1>
                <p className="truncate text-[12.5px] text-ink-2 max-md:hidden">{subtitle}</p>
              </div>
              {siteBar}
            </div>
            <div role="toolbar" aria-label="כלי המפה" className="wh-float flex max-w-full flex-wrap items-center gap-2 p-1.5">
              {toolsOpen && actions}
              <IconButton label={toolsOpen ? 'הסתר את הכלים' : 'הצג את הכלים'} onClick={() => setToolsOpen((o) => !o)}>
                {toolsOpen ? <ChevronUp className="size-[18px]" /> : <ChevronDown className="size-[18px]" />}
              </IconButton>
              <IconButton label="צא ממסך מלא (Esc)" onClick={toggleFull}>
                <Minimize2 className="size-[18px]" />
              </IconButton>
            </div>
          </div>
        )}
        <div
          className={cx('wh-stage', !full && 'h-[70dvh] min-h-[460px] lg:h-full lg:min-h-0')}
          role="application"
          aria-label="מפת המחסן בתלת־ממד. לבחירה במקלדת השתמשו בחיפוש וברשימות שבלוח הצד."
          tabIndex={0}
          onKeyDown={onKeyDown}
        >
          <div ref={hostRef} className="wh-host" />

          {!layout && !glError && <Skeleton className="absolute inset-0 !rounded-none" />}
          {glError && (
            <p className="absolute inset-0 z-10 flex items-center justify-center px-8 text-center text-[15px] text-ink-2">
              הדפדפן הזה לא מציג תלת־ממד (WebGL כבוי). אפשר לעבוד מלוח הצד: בחרו מדף כדי לראות את התאים שלו.
            </p>
          )}

          {layout && (
            <>
              <div ref={ovTopRef} className="wh-ov-top flex flex-wrap items-start justify-between gap-2">
                <MapSearch
                  items={items}
                  plc={plc}
                  highlighted={highlighted}
                  onPick={setHighlight}
                  elsewhere={otherSite && { name: otherSite.name, go: () => switchSite(otherSite.id) }}
                />
                <div className="wh-ov-controls flex flex-wrap gap-2">
                  {first('colorControl') ?? (
                    <Segmented
                      label="צביעה"
                      value={colorMode}
                      onChange={setColorMode}
                      options={[
                        ['real', 'מוצר'],
                        ['zone', 'אזור'],
                        ['fill', 'מילוי'],
                      ]}
                    />
                  )}
                  <Segmented
                    label="זווית מבט"
                    value={view}
                    onChange={setView}
                    options={[
                      ['3d', 'תלת־ממד', <Box key="i" className="size-4" aria-hidden />],
                      ['top', 'מבט־על', <MapIcon key="i" className="size-4" aria-hidden />],
                    ]}
                  />
                </div>
              </div>

              <div className="wh-ov-bottom pointer-events-none flex flex-wrap items-end justify-between gap-2">
                {(!dragState && first('legend')) || (
                  <Legend
                    mode={colorMode}
                    layout={layout}
                    editing={editing}
                    drag={dragState && { ...dragState, note: first('dragNote') ?? null }}
                  />
                )}
                <div className="wh-float pointer-events-auto flex flex-col p-1">
                  {/* Zoom buttons are for mouse and keyboard; on a phone fingers pinch and double tap. */}
                  <IconButton label="התקרב" className="max-md:hidden" onClick={() => sceneRef.current?.zoom(0.75)}>
                    <ZoomIn className="size-[18px]" />
                  </IconButton>
                  <IconButton label="התרחק" className="max-md:hidden" onClick={() => sceneRef.current?.zoom(1.33)}>
                    <ZoomOut className="size-[18px]" />
                  </IconButton>
                  <IconButton label="הצג את כל המחסן" onClick={() => sceneRef.current?.home()}>
                    <Scan className="size-[18px]" />
                  </IconButton>
                  {outs.map((o, i) => o.mapControl && <span key={i} className="contents">{o.mapControl}</span>)}
                  {/* In full-window mode the floating toolbar has the way out. */}
                  {!full && (
                    <IconButton label="הצג את המפה על כל החלון" onClick={toggleFull} data-guide="wh-full">
                      <Maximize2 className="size-[18px]" />
                    </IconButton>
                  )}
                </div>
              </div>

              {outs.map((o, i) => o.overlay && <div key={i} className="contents">{o.overlay}</div>)}

              {hover && !dragState && (
                <HoverCard hover={hover} layout={layout} stock={stock} items={itemById} editing={editing} />
              )}
            </>
          )}
        </div>

        {full ? (
          <aside
            ref={panelRef}
            aria-label="פרטים"
            className={cx('wh-widget-panel wh-float', !panelOpen && 'is-collapsed')}
          >
            <div className="flex shrink-0 items-center justify-between gap-2 py-1.5 ps-3 pe-1.5">
              <span className="text-[13px] font-semibold text-ink-2">פרטים</span>
              <IconButton
                size="s"
                label={panelOpen ? 'מזער את לוח הפרטים' : 'פתח את לוח הפרטים'}
                aria-expanded={panelOpen}
                onClick={() => setPanelOpen((o) => !o)}
              >
                {panelOpen ? <PanelLeftClose className="size-4" /> : <PanelLeftOpen className="size-4" />}
              </IconButton>
            </div>
            {panelOpen && <div className="wh-widget-body">{asideContent}</div>}
          </aside>
        ) : (
          <aside aria-label="פרטים" className="min-w-0 lg:min-h-0 lg:overflow-y-auto">
            {asideContent}
          </aside>
        )}
      </div>

      <ConfirmDialog
        open={confirmDiscard}
        onOpenChange={setConfirmDiscard}
        title="לצאת בלי לשמור?"
        body={`${undo.length === 1 ? 'שינוי אחד' : `${undo.length} שינויים`} בפריסה לא יישמרו.`}
        confirm="צא בלי לשמור"
        tone="danger"
        onConfirm={discard}
      />
    </div>
  );
}

/** True below the tablet breakpoint (the app's phone layout), following the window as it changes. */
function usePhone() {
  const query = '(max-width: 767px)';
  const [phone, setPhone] = useState(() => typeof window !== 'undefined' && window.matchMedia(query).matches);
  useEffect(() => {
    const mq = window.matchMedia(query);
    const on = () => setPhone(mq.matches);
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);
  return phone;
}

/* ── Floating controls ─────────────────────────────────────────────────── */

function Segmented<T extends string>({
  label,
  value,
  onChange,
  options,
}: {
  label: string;
  value: T;
  onChange: (v: T) => void;
  options: [T, string, ReactNode?][];
}) {
  return (
    <div role="radiogroup" aria-label={label} className="wh-float flex gap-0.5 p-1">
      {options.map(([v, text, icon]) => (
        <button
          key={v}
          type="button"
          role="radio"
          aria-checked={value === v}
          onClick={() => onChange(v)}
          className={cx(
            'inline-flex h-9 items-center gap-1.5 rounded-s px-3 text-[13px] font-medium transition-colors duration-150',
            value === v ? 'bg-ink text-white' : 'text-ink-2 hover:bg-mist hover:text-ink',
          )}
        >
          {icon}
          {/* With an icon, the word is spoken but not shown on a phone. */}
          <span className={cx(icon ? 'max-md:sr-only' : undefined)}>{text}</span>
        </button>
      ))}
    </div>
  );
}

function MapSearch({
  items,
  plc,
  highlighted,
  onPick,
  elsewhere,
}: {
  items: Item[];
  plc: Placement[];
  highlighted: Item | undefined;
  onPick: (id: string | null) => void;
  /** The item has slots only in another warehouse. */
  elsewhere?: { name: string; go: () => void };
}) {
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const hits = useMemo(() => matchItems(items, q).slice(0, 8), [items, q]);
  const slotCount = useMemo(() => new Map(plc.map((p) => [p.item.id, p.slots.length])), [plc]);

  if (highlighted)
    return (
      <div className="wh-float flex h-11 max-w-full min-w-0 items-center gap-2 ps-3 pe-1" role="status">
        <span className="size-2.5 shrink-0 rounded-[2px] bg-focus" aria-hidden />
        <span className="min-w-0 truncate text-[14px] font-medium">
          <BidiText text={highlighted.name} />
        </span>
        {elsewhere ? (
          <button
            type="button"
            onClick={elsewhere.go}
            className="shrink-0 rounded-s px-2 py-1 text-[13px] font-medium text-bag hover:bg-bag-tint"
          >
            נמצא ב{elsewhere.name} — עבור
          </button>
        ) : (
          <span className="tnum shrink-0 text-[13px] text-ink-2">
            {slotCount.get(highlighted.id) ? `${slotCount.get(highlighted.id)} תאים` : 'לא משובץ במפה'}
          </span>
        )}
        <IconButton label="נקה סימון" size="s" onClick={() => onPick(null)}>
          <X className="size-4" />
        </IconButton>
      </div>
    );

  const pick = (it: Item) => {
    onPick(it.id);
    setQ('');
    setOpen(false);
  };
  return (
    <div className="relative w-full max-w-[340px]">
      <div className="wh-float flex h-11 items-center gap-2 px-3 focus-within:border-ink-2">
        <Search className="size-4 shrink-0 text-ink-2" aria-hidden />
        <input
          role="combobox"
          aria-expanded={open && hits.length > 0}
          aria-controls="wh-search-list"
          aria-label="איפה המוצר? חיפוש לפי שם או מק״ט"
          placeholder="איפה נמצא… שם מוצר או מק״ט"
          className="h-full min-w-0 flex-1 bg-transparent text-[14px] outline-none placeholder:text-ink-3"
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setOpen(true);
            setActive(0);
          }}
          onFocus={() => setOpen(true)}
          onBlur={() => setOpen(false)}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') setActive((a) => Math.min(hits.length - 1, a + 1));
            else if (e.key === 'ArrowUp') setActive((a) => Math.max(0, a - 1));
            else if (e.key === 'Enter' && hits[active]) pick(hits[active]);
            else if (e.key === 'Escape') setOpen(false);
            else return;
            e.preventDefault();
            e.stopPropagation();
          }}
        />
      </div>
      {open && q.trim() && (
        <ul
          id="wh-search-list"
          role="listbox"
          className="wh-float anim-pop absolute inset-x-0 top-12 z-20 max-h-80 overflow-y-auto p-1"
        >
          {hits.length === 0 && <li className="px-3 py-2.5 text-[14px] text-ink-2">אין מוצר כזה בקטלוג.</li>}
          {hits.map((it, i) => (
            <li
              key={it.id}
              role="option"
              aria-selected={i === active}
              // mousedown, not click: the input's blur would close the list first.
              onMouseDown={(e) => {
                e.preventDefault();
                pick(it);
              }}
              onMouseEnter={() => setActive(i)}
              className={cx('flex cursor-pointer items-center gap-3 rounded-s px-3 py-2', i === active && 'bg-mist')}
            >
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[14px] text-ink">
                  <BidiText text={it.name} />
                </span>
                <span className="ltr block text-start text-[12.5px] text-ink-2">{it.sku}</span>
              </span>
              <span className="tnum shrink-0 text-[13px] text-ink-2">
                {slotCount.get(it.id) ? `${slotCount.get(it.id)} תאים` : 'לא משובץ'}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

const FILL_STEPS = ['#E3F1EC', '#A9D8C6', '#5FB597', '#24876A', '#0F6E56'];

function Legend({
  mode,
  layout,
  editing,
  drag,
}: {
  mode: ColorMode;
  layout: Layout;
  editing: boolean;
  drag: { code: string; problem: string | null; note?: string | null } | null;
}) {
  if (drag)
    return (
      <div
        role="status"
        className={cx(
          'wh-float px-3 py-2 text-[13px] font-medium',
          drag.problem ? 'text-danger' : drag.note ? 'text-signal' : 'text-bag',
        )}
      >
        <span className="ltr">{drag.code}</span> · {drag.problem ?? drag.note ?? 'שחררו כדי להניח כאן'}
      </div>
    );
  if (editing)
    return (
      <div className="wh-float flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-[13px] text-ink-2">
        <span>גררו מדף כדי להזיז אותו</span>
        <span className="hidden items-center gap-1 md:inline-flex">
          <Kbd>←</Kbd>
          <Kbd>→</Kbd> הזזה
        </span>
        <span className="hidden items-center gap-1 md:inline-flex">
          <Kbd>R</Kbd> סיבוב
        </span>
        <span className="hidden items-center gap-1 md:inline-flex">
          <Kbd>Del</Kbd> הסרה
        </span>
      </div>
    );
  return (
    <div className="wh-float flex flex-wrap items-center gap-x-4 gap-y-1 px-3 py-2 text-[13px] text-ink-2 max-md:hidden">
      {mode === 'fill' && (
        <span className="inline-flex items-center gap-2">
          ריק
          <span className="flex overflow-hidden rounded-[2px]" aria-hidden>
            {FILL_STEPS.map((c) => (
              <span key={c} className="h-3 w-5" style={{ background: c }} />
            ))}
          </span>
          מלא
        </span>
      )}
      {mode === 'zone' &&
        layout.zones.map((z) => (
          <span key={z.id} className="inline-flex items-center gap-1.5">
            <span className="size-3 rounded-[2px]" style={{ background: z.color }} aria-hidden />
            {z.name}
          </span>
        ))}
      {mode === 'real' && <span>כל משטח הוא תא; הגובה לפי הכמות שבו</span>}
      {mode === 'fill' && (
        <span className="inline-flex items-center gap-1.5">
          <TriangleAlert className="size-3.5 text-signal" aria-hidden />
          <span className="size-3 rounded-[2px] bg-signal" aria-hidden />
          מתחת לנקודת הזמנה
        </span>
      )}
      <span className="inline-flex items-center gap-1.5">
        <span className="size-3 rounded-[2px] border border-ink-2 bg-ink-2/15" aria-hidden />
        שמור למוצר, אין במלאי
      </span>
    </div>
  );
}

function HoverCard({
  hover,
  layout,
  stock,
  items,
  editing,
}: {
  hover: HoverInfo;
  layout: Layout;
  stock: StockMap;
  items: Map<string, Item>;
  editing: boolean;
}) {
  const rack = layout.racks.find((r) => r.id === hover.rackId);
  if (!rack) return null;
  const ref = hover.ref;
  const key = ref ? slotKey(ref) : '';
  const item = items.get(layout.assign[key] ?? '');
  const st = stock[key];
  return (
    <div
      className="wh-float pointer-events-none absolute z-20 max-w-64 px-3 py-2"
      style={{ left: Math.max(8, hover.x - 272), top: hover.y + 16 }}
      aria-hidden
    >
      <div className="ltr tnum text-end text-[13px] font-semibold text-ink">
        {ref ? slotCode(rack, ref.level, ref.bay) : rack.code}
      </div>
      {ref ? (
        item ? (
          <>
            <div className="truncate text-[13px] text-ink">
              <BidiText text={item.name} />
            </div>
            <div className="tnum text-[13px] text-ink-2">{st ? `≈ ${fmtQty(st.qty, item.unit, true)}` : 'אזל מהמלאי'}</div>
          </>
        ) : (
          <div className="text-[13px] text-ink-2">תא פנוי</div>
        )
      ) : (
        <div className="text-[13px] text-ink-2">{editing ? 'גררו להזזה, לחצו לעריכה' : 'לחצו לפרטי המדף'}</div>
      )}
    </div>
  );
}

function AddRackMenu({ layout, onAdd }: { layout: Layout | null; onAdd: (zoneId: string, kind: RackKind) => void }) {
  const row =
    'flex h-10 cursor-pointer items-center gap-2 rounded-s px-3 text-[14px] text-ink outline-none data-[highlighted]:bg-mist';
  return (
    <DM.Root dir="rtl">
      <DM.Trigger asChild>
        <Button icon={<Plus className="size-4" />}>הוסף מדף</Button>
      </DM.Trigger>
      <DM.Portal>
        <DM.Content align="end" sideOffset={6} className="anim-pop z-50 min-w-60 rounded-m border border-line bg-paper p-1 shadow-float">
          {(
            [
              ['rack', 'מדף משטחים באזור'],
              ['floor', 'אחסון רצפה באזור'],
            ] as const
          ).map(([kind, title]) => (
            <DM.Group key={kind}>
              <DM.Label className="px-3 pt-2 pb-1 text-[13px] font-medium text-ink-2">{title}</DM.Label>
              {layout?.zones.map((z) => (
                <DM.Item key={z.id} className={row} onSelect={() => onAdd(z.id, kind)}>
                  <span className="size-2.5 rounded-[2px]" style={{ background: z.color }} aria-hidden />
                  {z.name}
                </DM.Item>
              ))}
            </DM.Group>
          ))}
        </DM.Content>
      </DM.Portal>
    </DM.Root>
  );
}

/* ── Side panel ────────────────────────────────────────────────────────── */

function Card({ children, className }: { children: ReactNode; className?: string }) {
  return <section className={cx('rounded-m border border-line bg-paper', className)}>{children}</section>;
}

function PanelHead({ code, sub, onClose }: { code: string; sub: ReactNode; onClose: () => void }) {
  return (
    <div className="flex items-start justify-between gap-3 border-b border-line px-4 py-3">
      <div className="min-w-0">
        <h2 className="ltr tnum text-end text-title-m font-semibold text-ink">{code}</h2>
        <p className="text-[13px] text-ink-2">{sub}</p>
      </div>
      <IconButton label="סגור וחזור לסקירה" size="s" onClick={onClose}>
        <X className="size-4" />
      </IconButton>
    </div>
  );
}

function Bar({ ratio, color }: { ratio: number; color?: string }) {
  return (
    <span className="block h-1.5 overflow-hidden rounded-full bg-mist" aria-hidden>
      <span
        className="block h-full origin-[inline-start] rounded-full bg-bag transition-transform duration-300"
        style={{ width: `${Math.round(Math.min(1, ratio) * 100)}%`, background: color }}
      />
    </span>
  );
}

function Overview({
  layout,
  stock,
  unplaced,
  low,
  editing,
  onZone,
  onRack,
  onHighlight,
  onAutoPlace,
  onCapacity,
}: {
  layout: Layout;
  stock: StockMap;
  unplaced: Placement[];
  low: Placement[];
  editing: boolean;
  onZone: (id: string) => void;
  onRack: (id: string) => void;
  onHighlight: (id: string) => void;
  onAutoPlace: () => void;
  onCapacity: (n: number) => void;
}) {
  const all = fillOf(layout, stock, layout.racks);
  return (
    <div className="flex flex-col gap-4">
      <Card className="grid grid-cols-3 divide-x divide-line rtl:divide-x-reverse">
        {(
          [
            ['תפוסה', pct(all.ratio), null],
            ['לא משובצים', fmtNum(unplaced.length), unplaced.length ? 'signal' : null],
            ['מלאי נמוך', fmtNum(low.length), low.length ? 'signal' : null],
          ] as const
        ).map(([label, value, tone]) => (
          <div key={label} className="px-4 py-3">
            <div className="text-[13px] text-ink-2">{label}</div>
            <div className={cx('tnum text-title-l font-semibold', tone === 'signal' ? 'text-signal' : 'text-ink')}>
              {value}
            </div>
          </div>
        ))}
      </Card>

      <Card>
        <h2 className="px-4 pt-3 pb-1 text-title-s font-semibold">אזורים ומדפים</h2>
        <ul>
          {layout.zones.map((z) => {
            const racks = layout.racks.filter((r) => r.zoneId === z.id);
            const f = fillOf(layout, stock, racks);
            return (
              <li key={z.id} className="border-t border-line px-4 py-3 first:border-t-0">
                <button
                  type="button"
                  onClick={() => onZone(z.id)}
                  className="-mx-2 flex w-[calc(100%+1rem)] items-center gap-2 rounded-s px-2 py-1 text-start hover:bg-mist"
                >
                  <span className="size-2.5 shrink-0 rounded-[2px]" style={{ background: z.color }} aria-hidden />
                  <span className="min-w-0 flex-1 truncate text-[14px] font-medium">{z.name}</span>
                  <span className="tnum text-[13px] text-ink-2">
                    {fmtNum(f.occupied)}/{fmtNum(f.slots)} תאים
                  </span>
                </button>
                <div className="mt-1.5">
                  <Bar ratio={f.ratio} color={z.color} />
                </div>
                {racks.length > 0 && (
                  <div className="mt-2.5 flex flex-wrap gap-1.5">
                    {racks.map((r) => (
                      <button
                        key={r.id}
                        type="button"
                        onClick={() => onRack(r.id)}
                        className="ltr tnum h-8 rounded-s border border-control px-2.5 text-[13px] font-medium text-ink hover:bg-mist"
                      >
                        {r.code}
                      </button>
                    ))}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      </Card>

      {/* In edit mode the build module's "מוצרים לשיבוץ" card (drag to a slot, brush) takes this place. */}
      {unplaced.length > 0 && !editing && (
        <Card>
          <div className="flex items-center justify-between gap-3 px-4 pt-3 pb-1">
            <h2 className="text-title-s font-semibold">במלאי, בלי מקום במפה</h2>
            {editing && (
              <Button size="s" icon={<Sparkles className="size-3.5" />} onClick={onAutoPlace}>
                שבץ
              </Button>
            )}
          </div>
          <ItemRows rows={unplaced} />
          <p className="border-t border-line px-4 py-2.5 text-[13px] text-ink-2">
            {editing
              ? 'בחרו מדף, לחצו על תא פנוי ובחרו לו מוצר. או שבצו את כולם אוטומטית.'
              : 'כדי לקבוע להם מקום, עברו לעריכת הפריסה.'}
          </p>
        </Card>
      )}

      {low.length > 0 && (
        <Card>
          <h2 className="px-4 pt-3 pb-1 text-title-s font-semibold">מתחת לנקודת הזמנה</h2>
          <ItemRows rows={low} onPick={onHighlight} />
        </Card>
      )}

      {editing && <CapacityField value={layout.slotCapacity} onChange={onCapacity} />}
    </div>
  );
}

function ItemRows({ rows, onPick }: { rows: Placement[]; onPick?: (id: string) => void }) {
  return (
    <ul>
      {rows.slice(0, 12).map(({ item, slots }) => {
        const body = (
          <>
            <span className="min-w-0 flex-1 truncate text-[14px]">
              <BidiText text={item.name} />
            </span>
            <span className="tnum shrink-0 text-[13px] text-ink-2">
              {fmtQty(item.onHand, item.unit, true)}
              {slots.length > 0 && ` · ${slots.length} תאים`}
            </span>
          </>
        );
        return (
          <li key={item.id} className="border-t border-line first:border-t-0">
            {onPick ? (
              <button
                type="button"
                onClick={() => onPick(item.id)}
                title="הצג במפה"
                className="flex min-h-11 w-full items-center gap-3 px-4 text-start hover:bg-mist"
              >
                {body}
              </button>
            ) : (
              <Link to={`/items/${item.id}`} className="flex min-h-11 items-center gap-3 px-4 hover:bg-mist">
                {body}
              </Link>
            )}
          </li>
        );
      })}
      {rows.length > 12 && (
        <li className="border-t border-line px-4 py-2.5 text-[13px] text-ink-2">ועוד {rows.length - 12} מוצרים</li>
      )}
    </ul>
  );
}

function CapacityField({ value, onChange }: { value: number; onChange: (n: number) => void }) {
  const [text, setText] = useState(String(value));
  useEffect(() => setText(String(value)), [value]);
  const n = Number(text);
  const invalid = !Number.isFinite(n) || n < 1 || n > 10_000;
  return (
    <Card className="px-4 py-3">
      <label htmlFor="wh-cap" className="text-[13px] font-medium text-ink-2">
        כמה נכנס בתא אחד (ביחידת התצוגה של המוצר)
      </label>
      <input
        id="wh-cap"
        inputMode="numeric"
        className={cx(
          'tnum mt-1.5 h-10 w-28 rounded-s border bg-paper px-3 text-[14px]',
          invalid ? 'border-danger' : 'border-control',
        )}
        value={text}
        aria-invalid={invalid}
        aria-describedby="wh-cap-hint"
        onChange={(e) => setText(e.target.value)}
        onBlur={() => (invalid ? setText(String(value)) : n !== value && onChange(Math.round(n)))}
      />
      <p id="wh-cap-hint" className={cx('mt-1.5 text-[13px]', invalid ? 'text-danger' : 'text-ink-3')}>
        {invalid ? 'מספר שלם בין 1 ל-10,000.' : 'לפי זה המפה מחלקת את כמות המוצר בין התאים שלו.'}
      </p>
    </Card>
  );
}

/** Front view of a rack: levels top to bottom, bays left to right, as you face it from the aisle. */
function Elevation({
  layout,
  stock,
  rack,
  selected,
  highlightId,
  onSelect,
}: {
  layout: Layout;
  stock: StockMap;
  rack: Rack;
  selected?: SlotRef;
  highlightId: string | null;
  onSelect: (ref: SlotRef) => void;
}) {
  const levels = Array.from({ length: rack.levels }, (_, i) => rack.levels - i);
  const bays = Array.from({ length: rack.bays }, (_, i) => i + 1);
  return (
    <div className="overflow-x-auto" dir="ltr">
      <table className="border-separate border-spacing-1" aria-label={`תאי המדף ${rack.code}`}>
        <tbody>
          {levels.map((level) => (
            <tr key={level}>
              <th scope="row" className="tnum pe-1 text-[12px] font-medium text-ink-2">
                {level}
              </th>
              {bays.map((bay) => {
                const ref = { rackId: rack.id, level, bay };
                const key = slotKey(ref);
                const itemId = layout.assign[key];
                const st = stock[key];
                const isSel = selected && slotKey(selected) === key;
                const ratio = st ? Math.min(1, st.qty / st.capacity) : 0;
                const state = st ? `≈ ${fmtNum(st.qty)}` : itemId ? 'שמור למוצר, אין במלאי' : 'פנוי';
                return (
                  <td key={bay} className="p-0">
                    <button
                      type="button"
                      onClick={() => onSelect(ref)}
                      aria-label={`תא ${slotCode(rack, level, bay)}: ${state}`}
                      aria-pressed={Boolean(isSel)}
                      className={cx(
                        'tnum relative flex h-9 w-9 items-end justify-center overflow-hidden rounded-s border text-[11px] font-medium transition-colors',
                        isSel ? 'border-focus ring-2 ring-focus' : 'border-line-strong hover:border-ink',
                        !itemId && 'border-dashed bg-paper',
                        itemId && !st && 'border-signal bg-signal-tint',
                        highlightId && itemId !== highlightId && 'opacity-40',
                      )}
                    >
                      {st && (
                        <span
                          className="absolute inset-x-0 bottom-0 bg-bag"
                          style={{ height: `${Math.max(12, ratio * 100)}%`, opacity: 0.25 + ratio * 0.6 }}
                          aria-hidden
                        />
                      )}
                      {st && <span className={cx('relative pb-0.5', ratio > 0.55 ? 'text-white' : 'text-ink')}>{fmtNum(st.qty)}</span>}
                    </button>
                  </td>
                );
              })}
            </tr>
          ))}
          <tr>
            <td />
            {bays.map((bay) => (
              <th key={bay} scope="col" className="tnum text-[12px] font-medium text-ink-2">
                {bay}
              </th>
            ))}
          </tr>
        </tbody>
      </table>
    </div>
  );
}

function SlotPanel({
  layout,
  stock,
  slot,
  item,
  apiItem,
  highlightId,
  editing,
  onClose,
  onSelectSlot,
  onHighlight,
  onStartEdit,
  onAssign,
}: {
  layout: Layout;
  stock: StockMap;
  slot: SlotRef;
  item: Item | undefined;
  apiItem: ApiItem | undefined;
  highlightId: string | null;
  editing: boolean;
  onClose: () => void;
  onSelectSlot: (ref: SlotRef) => void;
  onHighlight: (id: string | null) => void;
  onStartEdit: () => void;
  onAssign: (itemId: string | null) => void;
}) {
  const { looks, setLook } = useLooks();
  const rack = layout.racks.find((r) => r.id === slot.rackId);
  if (!rack) return null;
  const zone = layout.zones.find((z) => z.id === rack.zoneId);
  const st = stock[slotKey(slot)];
  const others = item ? slotsOfItem(layout, item.id).filter((s) => slotKey(s) !== slotKey(slot)) : [];
  const rackOf = (s: SlotRef) => layout.racks.find((r) => r.id === s.rackId);
  return (
    <Card>
      <PanelHead
        code={slotCode(rack, slot.level, slot.bay)}
        sub={`${zone?.name ?? ''} · קומה ${slot.level} · תא ${slot.bay}`}
        onClose={onClose}
      />
      <div className="flex flex-col gap-4 px-4 py-4">
        {item ? (
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="min-w-0 text-title-s font-semibold">
                <BidiText text={item.name} />
              </h3>
              {item.low && (
                <Chip tone="signal" icon={<TriangleAlert className="size-3.5" aria-hidden />}>
                  מלאי נמוך
                </Chip>
              )}
            </div>
            <p className="ltr text-end text-[13px] text-ink-2">{item.sku}</p>
            <dl className="mt-3 grid grid-cols-3 gap-3">
              <div>
                <dt className="text-[13px] text-ink-2">בתא הזה</dt>
                <dd className="tnum text-[15px] font-semibold">{st ? `≈ ${fmtQty(st.qty, item.unit, true)}` : 'אזל'}</dd>
              </div>
              <div>
                <dt className="text-[13px] text-ink-2">במלאי</dt>
                <dd className="text-[15px]">{apiItem && <Qty item={apiItem} figure="on_hand" emphasize />}</dd>
              </div>
              <div>
                <dt className="text-[13px] text-ink-2">זמין</dt>
                <dd className="text-[15px]">{apiItem && <Qty item={apiItem} figure="available" emphasize />}</dd>
              </div>
            </dl>
            {st && st.qty > st.capacity && (
              <p className="mt-2 text-[13px] text-signal">
                יותר ממה שנכנס בתא ({fmtNum(st.capacity)}). כדאי לשבץ למוצר תא נוסף.
              </p>
            )}
            <p className="mt-2 text-[13px] text-ink-3">
              הכמות בתא היא חלוקה משוערת: המלאי נספר לכל המחסן, לא לכל תא.
            </p>
            {others.length > 0 && (
              <div className="mt-3">
                <div className="mb-1.5 text-[13px] text-ink-2">נמצא גם ב־</div>
                <div className="flex flex-wrap gap-1.5">
                  {others.slice(0, 14).map((s) => (
                    <button
                      key={slotKey(s)}
                      type="button"
                      onClick={() => onSelectSlot(s)}
                      className="ltr tnum h-8 rounded-s border border-control px-2 text-[13px] hover:bg-mist"
                    >
                      {slotCode(rackOf(s)!, s.level, s.bay)}
                    </button>
                  ))}
                  {others.length > 14 && <span className="self-center text-[13px] text-ink-2">ועוד {others.length - 14}</span>}
                </div>
              </div>
            )}
            <div className="mt-4 flex flex-wrap gap-2">
              <Button
                size="s"
                onClick={() => onHighlight(highlightId === item.id ? null : item.id)}
                aria-pressed={highlightId === item.id}
              >
                {highlightId === item.id ? 'בטל סימון במפה' : 'סמן את כל התאים במפה'}
              </Button>
              <Link
                to={`/items/${item.id}`}
                className="inline-flex h-8 items-center rounded-s px-3 text-[13px] font-medium text-bag hover:bg-bag-tint"
              >
                לדף המוצר
              </Link>
            </div>
          </div>
        ) : (
          <p className="text-[14px] text-ink-2">התא פנוי. {editing ? 'בחרו מוצר כדי לשבץ אותו כאן.' : ''}</p>
        )}

        {item && <LookEditor item={item} look={looks[item.id]} onChange={(patch) => setLook(item.id, patch)} />}

        {editing ? (
          <div className="flex flex-col gap-2 border-t border-line pt-4">
            <span className="text-[13px] font-medium text-ink-2">המוצר שמקומו בתא הזה</span>
            <ItemPicker value={item?.id ?? null} onChange={(it) => onAssign(it.id)} label="מוצר לתא" />
            {item && (
              <Button size="s" variant="quiet" className="self-start" onClick={() => onAssign(null)}>
                פנה את התא
              </Button>
            )}
          </div>
        ) : (
          <Button size="s" variant="quiet" className="self-start" icon={<Pencil className="size-3.5" />} onClick={onStartEdit}>
            שנה את השיבוץ
          </Button>
        )}

        <div className="border-t border-line pt-4">
          <div className="mb-2 text-[13px] font-medium text-ink-2">
            המדף <span className="ltr">{rack.code}</span> מהחזית
          </div>
          <Elevation layout={layout} stock={stock} rack={rack} selected={slot} highlightId={highlightId} onSelect={onSelectSlot} />
        </div>
      </div>
    </Card>
  );
}

function Stepper({
  label,
  value,
  min,
  max,
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  onChange: (n: number) => void;
}) {
  return (
    <div role="group" aria-label={label} className="flex items-center justify-between gap-3">
      <span className="text-[14px]">{label}</span>
      <span className="flex items-center gap-1">
        <IconButton label={`פחות ${label}`} className="border border-control" disabled={value <= min} onClick={() => onChange(value - 1)}>
          <Minus className="size-4" />
        </IconButton>
        <span className="tnum w-9 text-center text-[15px] font-semibold" aria-live="polite">
          {value}
        </span>
        <IconButton label={`עוד ${label}`} className="border border-control" disabled={value >= max} onClick={() => onChange(value + 1)}>
          <Plus className="size-4" />
        </IconButton>
      </span>
    </div>
  );
}

function RackPanel({
  layout,
  stock,
  rack,
  items,
  highlightId,
  editing,
  onClose,
  onSelectSlot,
  onHighlight,
  onResize,
  onRotate,
  onRemove,
  extra,
}: {
  extra?: ReactNode;
  layout: Layout;
  stock: StockMap;
  rack: Rack;
  items: Map<string, Item>;
  highlightId: string | null;
  editing: boolean;
  onClose: () => void;
  onSelectSlot: (ref: SlotRef) => void;
  onHighlight: (id: string | null) => void;
  onResize: (bays: number, levels: number) => void;
  onRotate: () => void;
  onRemove: () => void;
}) {
  const zone = layout.zones.find((z) => z.id === rack.zoneId);
  const f = fillOf(layout, stock, [rack]);
  const inRack = useMemo(() => {
    const count = new Map<string, number>();
    for (const [k, id] of Object.entries(layout.assign)) if (k.startsWith(`${rack.id}/`)) count.set(id, (count.get(id) ?? 0) + 1);
    return [...count].map(([id, n]) => ({ item: items.get(id), n })).filter((r) => r.item);
  }, [layout.assign, rack.id, items]);
  return (
    <Card>
      <PanelHead
        code={rack.code}
        sub={`${zone?.name ?? ''} · ${rack.kind === 'floor' ? 'אחסון רצפה' : 'מדף משטחים'}`}
        onClose={onClose}
      />
      <div className="flex flex-col gap-4 px-4 py-4">
        <div>
          <div className="mb-1.5 flex items-baseline justify-between text-[13px] text-ink-2">
            <span>תאים תפוסים</span>
            <span className="tnum">
              {fmtNum(f.occupied)} מתוך {fmtNum(f.slots)}
            </span>
          </div>
          <Bar ratio={f.ratio} />
        </div>

        <div>
          <div className="mb-2 text-[13px] font-medium text-ink-2">מבט מהחזית. לחצו על תא לפרטים</div>
          <Elevation layout={layout} stock={stock} rack={rack} highlightId={highlightId} onSelect={onSelectSlot} />
        </div>

        {editing && (
          <div className="flex flex-col gap-3 border-t border-line pt-4">
            <Stepper label="תאים לרוחב" value={rack.bays} min={1} max={MAX_BAYS} onChange={(n) => onResize(n, rack.levels)} />
            <Stepper label="קומות" value={rack.levels} min={1} max={maxLevels(rack.kind)} onChange={(n) => onResize(rack.bays, n)} />
            <div className="flex flex-wrap gap-2 pt-1">
              <Button size="s" icon={<RotateCw className="size-3.5" />} onClick={onRotate}>
                סובב ב-90°
              </Button>
              <Button size="s" variant="danger" icon={<Trash2 className="size-3.5" />} onClick={onRemove}>
                הסר מדף
              </Button>
            </div>
            {extra}
          </div>
        )}

        {inRack.length > 0 && (
          <div className="border-t border-line pt-3">
            <div className="mb-1 text-[13px] font-medium text-ink-2">מוצרים במדף</div>
            <ul className="-mx-2">
              {inRack.map(({ item, n }) => (
                <li key={item!.id}>
                  <button
                    type="button"
                    onClick={() => onHighlight(highlightId === item!.id ? null : item!.id)}
                    aria-pressed={highlightId === item!.id}
                    className={cx(
                      'flex min-h-10 w-full items-center gap-3 rounded-s px-2 text-start hover:bg-mist',
                      highlightId === item!.id && 'bg-bag-tint',
                    )}
                  >
                    <span className="min-w-0 flex-1 truncate text-[14px]">
                      <BidiText text={item!.name} />
                    </span>
                    <span className="tnum shrink-0 text-[13px] text-ink-2">{n} תאים</span>
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </Card>
  );
}
