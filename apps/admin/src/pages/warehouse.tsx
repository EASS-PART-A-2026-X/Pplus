import { Box, ChevronDown, LayoutDashboard, Pentagon, Rows3, Ruler, Truck, ChevronUp, Map as MapIcon, Maximize2, Menu as MenuIcon, Minimize2, MoreHorizontal, Eye, EyeOff, PanelLeftClose, PanelLeftOpen, Pencil, Save, Scan, Sparkles, Redo2, Undo2, X, ZoomIn, ZoomOut } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react';
import { useSearchParams } from 'react-router';
import { toast } from 'sonner';
import { useAllItems, useLocations } from '@/api/hooks';
import { ConfirmDialog } from '@/components/overlay';
import { Button, ErrorState, IconButton, Skeleton } from '@/components/ui';
import { SNAP, addRack, assignSlot, autoPlace, fillOf, moveRack, placementProblem, placements, prune, removeRack, resizeRack, rotateRack, slotCode, slotKey, slotsOfItem, type EditResult, type Layout, type RackKind, type SlotRef, type StockMap } from '@/features/warehouse/model';
import { useHostedScene } from '@/features/warehouse/scene-host';
import { LoadingView, useOpenShipment } from '@/features/shipping/loading-view';
import { useYardData, yardFill } from '@/features/shipping/yard-trucks';
import { ShipmentsList } from '@/features/warehouse/shipments-overlay';
import type { WarehouseScene, ColorMode, HoverInfo, Selection, ViewMode } from '@/features/warehouse/scene';
import { defaultLayout } from '@/features/warehouse/template';
import { useLooks } from '@/features/warehouse/looks';
import { toModel } from '@/features/warehouse/use-world';
import '@/features/warehouse/warehouse.css';
import { ReservePanel } from '@/features/warehouse/reserve-panel';
import { SiteBar } from '@/features/warehouse/site-bar';
import { activeSite, addSite, combine, combineStock, emptyLayout, loadSites, placedElsewhere, removeSite, renameSite, saveSites, splitRackId, stockAcross, withLayout, type NewSiteKind, type Sites } from '@/features/warehouse/sites';
import { DocksEditor, FloorEditor, ZonesEditor } from '@/features/warehouse/structure-editor';
import { Alerts, CapacityField, InspectorTabs, KpiTiles, ZonesRacks, useStoredTab, type PanelTab } from '@/features/warehouse/inspector';
import { LensMenu } from '@/features/warehouse/lens-menu';
import { ChipRadios, MapSheet, useMapGestures, useViewportCover, type SheetGeometry, type SheetSnap } from '@/features/warehouse/mobile-map';
import { conflictOf, createWarehouse, errorText, fetchServerSites, loadActive, patchWarehouse, putLayout, saveActive, useStorageMode, type ServerSite } from '@/features/warehouse/server';
import { makeCellsExt, type CellsLive } from '@/features/warehouse/labs/cells';
import { useCopy } from '@/features/warehouse/labs/copy';
import { useLenses } from '@/features/warehouse/labs/lenses';
import { useLive } from '@/features/warehouse/labs/live';
import { useMinimap } from '@/features/warehouse/labs/minimap';
import { useMultiselect } from '@/features/warehouse/labs/multiselect';
import { usePlacement } from '@/features/warehouse/labs/placement';
import { usePlan } from '@/features/warehouse/labs/plan';
import { useRadial } from '@/features/warehouse/labs/radial';
import { LabsPanel, useLabs, type LabCtx, type LabOutput } from '@/features/warehouse/labs/registry';
import { useRoute } from '@/features/warehouse/labs/route';
import { useSceneExt } from '@/features/warehouse/labs/use-scene-ext';
import { useXray } from '@/features/warehouse/labs/xray';
import { useBlueprint } from '@/features/warehouse/build/blueprint';
import { useBrush } from '@/features/warehouse/build/brush';
import { useBuildBar } from '@/features/warehouse/build/build-bar';
import { useFurniture } from '@/features/warehouse/build/furniture';
import { resetTool } from '@/features/warehouse/build/tool';
import { cx } from '@/lib/cx';
import { OverflowAlert } from '@/features/warehouse/overflow-alert';
import { fmtNum } from '@/lib/format';
import { FAB_HINT_KEY, PHONE_TOP_PAD, useCompact } from '@/features/warehouse/page/mobile';
import { ONBOARD_KEY, Segmented, VIEW_KEY, loadView, onboardingDismissed } from '@/features/warehouse/page/common';
import { FoundCard, HoverCard, Legend, MapSearch, Onboarding, foundSummary } from '@/features/warehouse/page/view-parts';
import { AddRackMenu, RackPanel, SlotPanel } from '@/features/warehouse/page/build-parts';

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
  // Loading a truck: `?load=<shipment>&truck=<vehicle>`. Where you are is in the URL, so back, refresh and share land in the truck.
  const loadId = params.get('load');
  const loadTruck = params.get('truck');

  const apiItems = useMemo(() => (itemsQ.data ?? []).filter((i) => i.is_active), [itemsQ.data]);
  const apiById = useMemo(() => new Map(apiItems.map((i) => [i.id, i])), [apiItems]);
  const { looks } = useLooks();
  const items = useMemo(() => apiItems.map((it) => toModel(it, looks)), [apiItems, looks]);
  const itemById = useMemo(() => new Map(items.map((i) => [i.id, i])), [items]);

  /* ── The plan: saved warehouses, or a first proposal built from the catalog ── */
  const locationName = locations?.find((l) => l.is_default)?.name ?? 'מחסן ראשי';
  // Where plans live: the server once the tenant has `locations` (shared by every owner), this
  // device until then (roadmap WH-3, docs/specs/warehouse-map-api.md).
  const mode = useStorageMode();
  const server = mode === 'server';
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
  /** Server mode: the plan version last read per warehouse (0 = none saved yet). */
  const versions = useRef<Record<string, number>>({});
  const [loadError, setLoadError] = useState<unknown>(null);
  const [saving, setSaving] = useState(false);
  const [serverReady, setServerReady] = useState(false);

  const firstProposal = useCallback(() => autoPlace(defaultLayout(), items).layout, [items]);
  const itemIdsNow = useMemo(() => new Set(items.map((i) => i.id)), [items]);

  // Local mode: the device's plan, or a first proposal built from the catalog.
  useEffect(() => {
    if (mode !== 'local' || base !== null || !itemsQ.isSuccess) return;
    const first = firstProposal();
    setBase(first);
    setSites({ active: 's1', sites: [{ id: 's1', name: locationName, layout: first }] });
    setProposal(true);
  }, [mode, base, itemsQ.isSuccess, firstProposal, locationName]);

  // Server mode: the warehouses and their plans; on the very first visit the device's plan moves up.
  const serverLoad = useRef<'idle' | 'busy' | 'done'>('idle');
  const loadServer = useCallback(async () => {
    serverLoad.current = 'busy';
    setLoadError(null);
    let list: ServerSite[];
    try {
      list = await fetchServerSites();
    } catch (e) {
      serverLoad.current = 'idle';
      setLoadError(e);
      return;
    }
    serverLoad.current = 'done';
    if (!list.length) return; // no warehouse at all: nothing to show (the API always has the default one)
    versions.current = Object.fromEntries(list.map((w) => [w.id, w.version]));
    const remembered = loadActive();
    const pick = (s: Sites) => setBaseAndSites(s);
    const setBaseAndSites = (s: Sites) => {
      setServerReady(true);
      setSites(s);
      setBase(activeSite(s).layout);
      setUndo([]);
      setRedo([]);
    };
    if (list.some((w) => w.layout)) {
      const s: Sites = {
        active: list.some((w) => w.id === remembered) ? remembered! : (list.find((w) => w.layout) ?? list[0]!).id,
        sites: list.map((w) => ({ id: w.id, name: w.name, layout: w.layout ?? emptyLayout() })),
      };
      setProposal(false);
      pick(s);
      return;
    }
    // Nothing on the server yet. A plan this device kept before goes up as it is.
    const local = loadSites(list[0]!.name);
    if (!local) {
      const first = firstProposal();
      setProposal(true);
      pick({ active: list[0]!.id, sites: list.map((w, i) => ({ id: w.id, name: w.name, layout: i === 0 ? first : emptyLayout() })) });
      return;
    }
    // The device's first warehouse is the default one; the others match by name, or are created.
    const free = list.slice(1);
    const mapped: Sites['sites'] = [];
    const localActive = local.active;
    let active = list[0]!.id;
    try {
      for (const [i, ls] of local.sites.entries()) {
        let target: { id: string; name: string } | undefined = i === 0 ? list[0] : free.find((w) => w.name === ls.name);
        if (target && i > 0) free.splice(free.indexOf(target as ServerSite), 1);
        if (!target) {
          target = await createWarehouse(ls.name);
          versions.current[target.id] = 0;
        }
        if (ls.id === localActive) active = target.id;
        mapped.push({ id: target.id, name: target.name, layout: prune(ls.layout, itemIdsNow) });
      }
      const all = [...mapped, ...free.map((w) => ({ id: w.id, name: w.name, layout: emptyLayout() }))];
      pick({ active, sites: all });
      for (const s of mapped) versions.current[s.id] = await putLayout(s.id, versions.current[s.id] ?? 0, s.layout);
      setProposal(false);
      toast.success('הפריסה שנשמרה בדפדפן הזה הועברה לשרת. מעכשיו היא משותפת לכל המשתמשים.');
    } catch (e) {
      // What did not go up stays on screen as unsaved; the next save tries again.
      if (!mapped.length) pick({ active: list[0]!.id, sites: list.map((w, i) => ({ id: w.id, name: w.name, layout: i === 0 ? prune(local.sites[0]!.layout, itemIdsNow) : emptyLayout() })) });
      setProposal(true);
      toast.error(`העברת הפריסה לשרת נכשלה: ${errorText(e)}`);
    }
  }, [firstProposal, itemIdsNow]);
  useEffect(() => {
    if (mode !== 'server' || !itemsQ.isSuccess || serverLoad.current !== 'idle' || loadError) return;
    void loadServer();
  }, [mode, itemsQ.isSuccess, loadServer, loadError]);
  // Until the server answers, nothing from this device is shown as if it were the record.
  const planReady = mode === 'local' || (server && serverReady);

  const itemIds = useMemo(() => new Set(items.map((i) => i.id)), [items]);
  const workLayout = useMemo(
    () => (!planReady ? null : base && itemsQ.isSuccess ? prune(base, itemIds) : base),
    [planReady, base, itemIds, itemsQ.isSuccess],
  );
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
  // Which warehouse the trucks load at: the plan on screen (server mode), else the tenant's default.
  const loadLocation = server ? activeId : (locations?.find((l) => l.is_default)?.id ?? '');
  // Without server-side plans every warehouse here shares the tenant's one default location, so its trucks belong to the first one only.
  const ownsLocation = server || activeId === siteList[0]?.id;
  const canLoad = planReady && !!layout && !!loadLocation && ownsLocation && !showAll && !editing;
  const inTruck = canLoad && !!loadId && !!loadTruck;
  const plc = useMemo(() => (layout ? placements(layout, items) : []), [layout, items]);
  const lowIds = useMemo(() => new Set(items.filter((i) => i.low).map((i) => i.id)), [items]);

  /* ── View state ──────────────────────────────────────────────────────── */
  const [selection, setSelection] = useState<Selection>(null);
  // The cells chosen together (slot keys): ticked in the panel's front view or Ctrl+clicked on the map.
  const [picked, setPicked] = useState<Set<string>>(() => new Set());
  const [hover, setHover] = useState<HoverInfo | null>(null);
  const [colorMode, setColorMode] = useState<ColorMode>('real');
  // From above by default: readable, fast, labels never hide each other (WH-4). The choice is kept.
  const [view, setViewState] = useState<ViewMode>(loadView);
  const setView = useCallback((v: ViewMode) => {
    setViewState(v);
    try {
      localStorage.setItem(VIEW_KEY, v);
    } catch {
      /* private window: the choice lasts for this visit */
    }
  }, []);
  const [dragState, setDragState] = useState<{ code: string; problem: string | null } | null>(null);
  const [glError, setGlError] = useState(false);
  const [ready, setReady] = useState(false);
  // Full-window mode: the map fills the window, the toolbar and the side panel float over it.
  // On a phone the map opens full-window, like a map app: tools folded, details as a bottom sheet
  // that opens when something is chosen.
  const phone = useCompact();
  const [full, setFull] = useState(phone);
  const [panelOpen, setPanelOpen] = useState(!phone);
  const [toolsOpen, setToolsOpen] = useState(!phone);
  // Turning the device (a phone to landscape, a tablet to portrait) or resizing across the breakpoint
  // switches layout; the first render already chose.
  const wasPhone = useRef(phone);
  useEffect(() => {
    if (wasPhone.current === phone) return;
    wasPhone.current = phone;
    setFull(phone);
    setPanelOpen(!phone);
    setToolsOpen(!phone);
  }, [phone]);
  // Phone + full window: the map fills the screen; a slim bar, chips, round buttons and a bottom
  // sheet float over it (src/features/warehouse/mobile-map.tsx).
  const phoneFull = phone && full;
  const [snap, setSnap] = useState<SheetSnap>('peek');
  const [sheetGeo, setSheetGeo] = useState<SheetGeometry | null>(null);
  /** The top bar steps away while the map is being panned. */
  const [away, setAway] = useState(false);
  /** Every overlay hidden: only the map and the button that brings them back. */
  const [bare, setBare] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  useEffect(() => {
    if (phone && selection) {
      setPanelOpen(true);
      setSnap('half');
    }
  }, [phone, selection]);
  const topRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLElement>(null);
  const ovTopRef = useRef<HTMLDivElement>(null);
  const fullRef = useRef<HTMLDivElement>(null);
  // CSS offsets for the stage's own chrome (full-window only), and the camera's covered margins.
  const [inset, setInset] = useState({ top: 0, end: 0, bottom: 0, left: 0, right: 0, camTop: 0, camBottom: 0 });
  /** Phone: how far above the middle of the view a chosen thing should sit so the half sheet leaves it clear. */
  const liftRef = useRef(0);
  liftRef.current = phoneFull && sheetGeo ? Math.max(0, Math.round((sheetGeo.half - sheetGeo.peek) / 2)) : 0;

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
    pick: (_sel: Selection) => {},
    validate: (_id: string, _x: number, _z: number): string | null => null,
    dragEnd: (_id: string, _x: number, _z: number) => {},
  });
  handlers.current = {
    pick: (sel) => {
      setSelection(sel);
      setPicked((p) => (p.size ? new Set() : p)); // a plain click starts over

      if (!phoneFull) return;
      // A tap on the map: the sheet opens half way and the thing slides into the part it leaves clear.
      if (sel) sceneRef.current?.centerOn(sel, liftRef.current);
      else setSnap('peek');
    },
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

  const hosted = useHostedScene(
    hostRef,
    {
      onPick: (sel) => handlers.current.pick(sel),
      onHover: setHover,
      onDragState: setDragState,
      validate: (id, x, z) => handlers.current.validate(id, x, z),
      onDragEnd: (id, x, z) => handlers.current.dragEnd(id, x, z),
    },
    () => setGlError(true), // no WebGL: the side panel and rack elevations still work
  );
  useEffect(() => {
    sceneRef.current = hosted;
    setSceneObj(hosted);
    setReady(!!hosted);
  }, [hosted]);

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
  useEffect(() => sceneRef.current?.setTurn(phoneFull), [ready, phoneFull]);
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
      if (phoneFull) {
        // Layout offsets, not rects: the bar sliding away (a transform) must not move the camera.
        const t = topRef.current;
        const peek = sheetGeo?.peek ?? 0;
        // Padding above the floor: the bar and chips, and never less than ~104 px.
        const camTop = Math.max(PHONE_TOP_PAD, t ? Math.round(t.offsetTop + t.offsetHeight) : 0);
        setInset({ top: 0, end: 0, bottom: peek, left: 0, right: 0, camTop, camBottom: peek });
        return;
      }
      const stage = hostRef.current?.parentElement?.getBoundingClientRect();
      const ov = ovTopRef.current?.getBoundingClientRect();
      const camTop = stage && ov ? Math.max(0, Math.round(ov.bottom - stage.top)) : 0;
      if (!full) {
        setInset({ top: 0, end: 0, bottom: 0, left: 0, right: 0, camTop, camBottom: 0 });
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
        camBottom: 0,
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
  }, [full, phoneFull, sheetGeo, panelOpen, toolsOpen, hasLayout, inTruck]);
  // The camera centres the floor in the part of the window the widgets leave uncovered.
  useEffect(() => {
    // From above, the back wall must clear the search and switches; in 3D only the floating toolbar
    // counts (what hides under the switches there is far floor, and a tight frame matters more).
    // A bottom sheet (phone) covers the map without moving it, as in map apps: re-centring the
    // camera whenever the sheet opens would slide the floor out from under the finger. Only its
    // peek height, which is always there, is kept clear (and the bar and chips at the top).
    if (inTruck) return; // the loading view clears room for its panel
    const top = phoneFull || view === 'top' ? inset.camTop : inset.top;
    sceneRef.current?.setInsets({ left: inset.left, right: inset.right, top, bottom: inset.camBottom });
  }, [ready, inset, view, phoneFull, inTruck]);

  // Phone: panning or zooming the map folds the sheet to peek and slides the bar away; it comes
  // back on a tap, or a moment after the map is let go.
  const backT = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(backT.current), []);
  useMapGestures(hostRef, phoneFull, {
    start: () => {
      clearTimeout(backT.current);
      setAway(true);
      setSnap('peek');
      setMenuOpen(false);
      setMoreOpen(false);
    },
    end: () => {
      clearTimeout(backT.current);
      backT.current = setTimeout(() => setAway(false), 1500);
    },
    tap: () => {
      clearTimeout(backT.current);
      setAway(false);
      setMenuOpen(false);
      setMoreOpen(false);
    },
  });
  useViewportCover(phoneFull);
  /** The round buttons and the select-mode chip ride up with the sheet (transform only), and step aside when it is full. */
  const onSheetTravel = useCallback(
    (v: number, animate: boolean) => {
      const root = fullRef.current;
      if (!root || !sheetGeo) return;
      const lift = Math.min(sheetGeo.half, Math.max(0, v)) - sheetGeo.peek;
      root.style.setProperty('--wh-lift', `${Math.round(lift)}px`);
      root.classList.toggle('is-sheet-dragging', !animate);
      root.classList.toggle('is-sheet-full', v > sheetGeo.half + 24);
    },
    [sheetGeo],
  );
  const toggleFull = () => {
    setMenuOpen(false);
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
    sceneRef.current?.focusSlot(matches[0]!, liftRef.current);
  }, [ready, highlightId, matches]);

  const setHighlight = (id: string | null) => {
    const next = new URLSearchParams(params);
    if (id) next.set('item', id);
    else next.delete('item');
    if (!id) flownTo.current = null;
    // Searching for another product leaves no panel open about a different one.
    if (id && selection?.kind === 'slot' && layout?.assign[slotKey(selection.ref)] !== id) setSelection(null);
    // On a phone the found cells are a list in the bottom sheet (WH-6).
    if (id && phone) {
      setPanelOpen(true);
      setSnap('half');
    }
    setParams(next, { replace: true });
  };

  const goLoad = useCallback(
    (documentId: string | null, vehicleId?: string | null) => {
      const next = new URLSearchParams(params);
      if (documentId && vehicleId) {
        next.set('load', documentId);
        next.set('truck', vehicleId);
      } else {
        next.delete('load');
        next.delete('truck');
      }
      setParams(next);
    },
    [params, setParams],
  );

  const yard = useYardData(canLoad ? loadLocation : undefined);
  const openShipment = useOpenShipment(layout, loadLocation, goLoad);
  const shipments = canLoad && (
    <ShipmentsList
      open={yard.open}
      rows={yard.rows}
      vehicles={yard.vehicles}
      fillOf={(id) => yardFill(yard, id)}
      loading={yard.loading}
      iconOnly={phone}
      onPick={(id) => void openShipment(id)}
    />
  );

  const selectSlot = (ref: SlotRef, fly = true) => {
    setSelection({ kind: 'slot', ref });
    if (fly) sceneRef.current?.focusSlot(ref, liftRef.current);
  };
  const selectRack = (id: string) => {
    setSelection({ kind: 'rack', id });
    sceneRef.current?.focusRack(id, liftRef.current);
  };

  /* ── Editing ─────────────────────────────────────────────────────────── */
  /* ── Warehouses ──────────────────────────────────────────────────────── */
  const pendingEdit = useRef(false);
  /** Local mode: writes the list to this device. Server mode: the list is only the screen's copy. */
  const commitSites = (next: Sites) => {
    if (server) {
      setSites(next);
      saveActive(next.active);
      return true;
    }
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
  const addWarehouse = async (kind: NewSiteKind) => {
    const now = sitesNow();
    if (!now) return;
    let next = addSite(now, kind, workLayout ?? undefined);
    if (server) {
      // A warehouse is a location on the server; its first plan is saved right away.
      const draft = activeSite(next);
      try {
        const w = await createWarehouse(draft.name);
        versions.current[w.id] = await putLayout(w.id, 0, draft.layout);
        next = { active: w.id, sites: next.sites.map((s) => (s.id === draft.id ? { ...s, id: w.id, name: w.name } : s)) };
      } catch (e) {
        toast.error(`המחסן לא נוסף: ${errorText(e)}`);
        return;
      }
    }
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
    if (server) {
      const id = activeId;
      const before = now;
      patchWarehouse(id, { name: name.trim() }).catch((e: unknown) => {
        setSites((cur) => (cur ? { ...cur, sites: cur.sites.map((s) => (s.id === id ? { ...s, name: before.sites.find((b) => b.id === id)!.name } : s)) } : cur));
        toast.error(`השם לא נשמר: ${errorText(e)}`);
      });
    }
    return commitSites(r.sites);
  };
  const removeWarehouse = async () => {
    const now = sitesNow();
    if (!now) return;
    const r = removeSite(now, activeId);
    if (!r.ok) {
      toast.error(r.reason);
      return;
    }
    if (server) {
      try {
        // Retired, not deleted: moves still point at it. Refused while it holds stock.
        await patchWarehouse(activeId, { is_active: false });
      } catch (e) {
        toast.error(errorText(e));
        return;
      }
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

  // Every size can build, a phone too: the tools wait in the map menu, and an edit strip under the
  // search keeps save, undo and redo within reach.
  const canEdit = true;
  const startEdit = () => {
    if (!canEdit) return;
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
  const finishSave = (msg: string) => {
    setProposal(false);
    setEditing(false);
    setUndo([]);
    setRedo([]);
    toast.success(msg);
  };
  const reloadFromServer = () => {
    serverLoad.current = 'idle';
    setEditing(false);
    setSelection(null);
    void loadServer();
  };
  const save = async () => {
    if (!workLayout || !sites || saving) return;
    if (!server) {
      if (!commitSites(withLayout(sites, activeId, workLayout))) return;
      finishSave('הפריסה נשמרה במכשיר הזה');
      return;
    }
    const id = activeId;
    const plan = workLayout;
    setSaving(true);
    try {
      versions.current[id] = await putLayout(id, versions.current[id] ?? 0, plan);
      setSites((cur) => (cur ? withLayout(cur, id, plan) : cur));
      finishSave('הפריסה נשמרה');
    } catch (e) {
      const c = conflictOf(e);
      if (c)
        toast.error('מישהו אחר שמר את פריסת המחסן בינתיים. טענו את הגרסה העדכנית ובצעו את השינוי שוב.', {
          duration: 12_000,
          action: { label: 'טען מחדש', onClick: reloadFromServer },
        });
      else toast.error(`הפריסה לא נשמרה: ${errorText(e)}`);
    } finally {
      setSaving(false);
    }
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

  /** Ctrl+click on a cell of the map: adds or removes it; the cell open in the panel joins as the first. */
  const toggleCell = (ref: SlotRef) => {
    const key = slotKey(ref);
    const open = selection?.kind === 'slot' ? slotKey(selection.ref) : null;
    setPicked((p) => {
      const n = new Set(p);
      if (!n.size && open && open !== key) n.add(open);
      if (n.has(key)) n.delete(key);
      else n.add(key);
      return n;
    });
    setSelection({ kind: 'slot', ref });
  };
  useSceneExt<CellsLive>(sceneObj, true, { picked, layout, editing, toggle: toggleCell }, makeCellsExt);
  // Nothing open any more, or a cell of a rack that is gone (undo, delete): drop it from the chosen cells.
  useEffect(() => {
    if (!picked.size) return;
    if (!selection || selection.kind === 'fixture') return setPicked(new Set());
    if (!layout) return;
    const live = [...picked].filter((k) => layout.racks.some((r) => k.startsWith(`${r.id}/`)));
    if (live.length !== picked.size) setPicked(new Set(live));
  }, [selection, layout, picked]);

  /** Gives every chosen cell one product (or clears them), as a single undoable edit. */
  const fillCells = (refs: SlotRef[], itemId: string | null) => {
    if (!layout || !refs.length) return false;
    let next: Layout = layout;
    for (const ref of refs) {
      const r = assignSlot(next, ref, itemId);
      if (!r.ok) {
        toast.error(r.reason);
        return false;
      }
      next = r.layout;
    }
    if (!apply({ ok: true, layout: next })) return false;
    const n = refs.length;
    toast.success(itemId ? (n === 1 ? 'שובץ בתא אחד' : `שובץ ב-${n} תאים`) : n === 1 ? 'התא פונה' : `${n} תאים פונו`);
    return true;
  };

  const [viewTab, setViewTab] = useStoredTab('pplus.warehouse.tab.view', 'overview');
  const [editTab, setEditTab] = useStoredTab('pplus.warehouse.tab.edit', 'racks');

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
    useMinimap(ctx, labs.on('minimap')), // lab: minimap
    useMultiselect(ctx), // multi-select: always on (mouse, keyboard and touch)
    useCopy(ctx, labs.on('copy')), // lab: copy
    useRadial(ctx, labs.on('radial')), // lab: radial
    useRoute(ctx, labs.on('route')), // lab: route
    useLive(ctx, labs.on('live')), // lab: live
  ];
  labOut.current = outs;
  const first = <K extends keyof LabOutput>(k: K): LabOutput[K] | undefined => outs.find((o) => o[k] != null)?.[k];
  const requestSave = () => {
    if (!outs.some((o) => o.interceptSave?.(save))) void save();
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const tag = (e.target as HTMLElement).tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    // Keys typed inside a lab menu or dialog belong to it, not to the map.
    if ((e.target as HTMLElement).closest?.('[role=menu],[role=dialog]')) return;
    if (outs.some((o) => o.onKey?.(e))) return;
    if (e.key === 'Escape') {
      if (inTruck) return; // the loading view takes Esc: back to the overview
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

  /* ── First visit: "build your warehouse in 3 steps" (WH-3) ─────────────── */
  // Remembered per warehouse (the old single flag still counts as "hidden everywhere").
  const [dismissed, setDismissed] = useState<string[]>([]);
  const onboardHidden = dismissed.includes(activeId) || onboardingDismissed(activeId);
  const hideOnboarding = () => {
    setDismissed((d) => [...d, activeId]);
    try {
      localStorage.setItem(`${ONBOARD_KEY}:${activeId}`, 'hidden');
    } catch {
      /* private window */
    }
  };
  /** Opens the editor on step 1 (the building's size), from the proposal or from an empty floor. */
  const startBuilding = (empty: boolean) => {
    if (!workLayout || !canEdit) return;
    // Leaving without saving goes back to the proposal, even from an empty floor.
    editStart.current = workLayout;
    if (empty) setBase(emptyLayout());
    setUndo([]);
    setRedo([]);
    setCombined(false);
    setSelection(null);
    setEditTab('floor');
    setEditing(true);
  };

  /* ── Derived figures ─────────────────────────────────────────────────── */
  const total = useMemo(() => (layout ? fillOf(layout, stock, layout.racks) : null), [layout, stock]);
  // "No place on the map" means no slot in any warehouse.
  const unplaced = plc.filter((p) => p.unplaced && (showAll || !elsewhere.has(p.item.id)));
  const lowPlaced = plc.filter((p) => p.low && p.slots.length > 0);
  const overflowing = plc.filter((p) => p.overflow > 0 && p.slots.length > 0);
  const siteName = sites ? activeSite(sites).name : locationName;
  const highlighted = highlightId ? itemById.get(highlightId) : undefined;
  // The searched item lives only in another warehouse: offer to go there.
  const otherSite =
    !showAll && highlightId && !matches?.length ? siteList.find((s) => s.id !== activeId && Object.values(s.layout.assign).includes(highlightId)) : undefined;
  // What the search found: its cells and how much is in them ("3 תאים · 120 יח'", WH-5).
  const found = useMemo(
    () =>
      layout && highlighted && matches
        ? {
            item: highlighted,
            cells: matches.map((ref) => ({ ref, rack: layout.racks.find((r) => r.id === ref.rackId)!, st: stock[slotKey(ref)] })).filter((c) => c.rack),
          }
        : null,
    [layout, highlighted, matches, stock],
  );
  const foundQty = found ? found.cells.reduce((sum, c) => sum + (c.st?.qty ?? 0), 0) : 0;
  // Unsaved: nothing of this warehouse is on the server yet (or on this device, in local mode).
  const isProposal = !!workLayout && (server ? (versions.current[activeId] ?? 0) === 0 : proposal);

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
        canEdit={canEdit}
        onClose={() => setSelection(null)}
        onSelectSlot={selectSlot}
        onHighlight={setHighlight}
        onStartEdit={startEdit}
        onAssign={(id) => apply(assignSlot(layout, selection.ref, id))}
        onFill={fillCells}
        picked={picked}
        setPicked={setPicked}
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
        canEdit={canEdit}
        onClose={() => setSelection(null)}
        onSelectSlot={(ref) => selectSlot(ref, false)}
        onHighlight={setHighlight}
        onResize={(bays, levels) => apply(resizeRack(layout, selectedRack.id, bays, levels))}
        onRotate={() => apply(rotateRack(layout, selectedRack.id))}
        onRemove={() => apply(removeRack(layout, selectedRack.id)) && setSelection(null)}
        onFill={fillCells}
        picked={picked}
        setPicked={setPicked}
        onStartEdit={startEdit}
        extra={
          editing ? (
            <>
              <ReservePanel layout={layout} rack={selectedRack} apply={apply} />
              {outs.map((o, i) => <div key={i}>{o.rackTools?.(selectedRack)}</div>)}
            </>
          ) : null
        }
      />
    ) : null);

  /* ── Inspector tabs: one topic per icon ──────────────────────────────── */
  const focusZone = (id: string) => sceneRef.current?.focusZone(id);
  const goPlace = () => {
    if (!editing) startEdit();
    setEditTab('place');
    setSelection(null);
  };
  const labTabs = outs.map((o) => o.panelTab).filter((t): t is PanelTab => !!t);
  const forMode = (t: PanelTab) => !t.modes || t.modes.includes(editing ? 'edit' : 'view');
  const zonesRacks = layout && <ZonesRacks layout={layout} stock={stock} onZone={focusZone} onRack={selectRack} />;
  const cards = outs.map((o, i) => o.overviewCard && <div key={i}>{o.overviewCard}</div>);
  const tabs: PanelTab[] = !layout
    ? []
    : editing
      ? [
          {
            id: 'racks',
            label: 'מדפים',
            icon: Rows3,
            content: (
              <div className="flex flex-col gap-3">
                {zonesRacks}
                <CapacityField value={layout.slotCapacity} onChange={(n) => apply({ ok: true, layout: { ...layout, slotCapacity: n } })} />
              </div>
            ),
          },
          ...labTabs.filter((t) => t.id === 'place' && forMode(t)),
          { id: 'zones', label: 'אזורים', icon: Pentagon, content: <ZonesEditor layout={layout} apply={apply} onFocusZone={focusZone} /> },
          { id: 'docks', label: 'רמפות', icon: Truck, content: <DocksEditor layout={layout} apply={apply} /> },
          { id: 'floor', label: 'מבנה', icon: Ruler, content: <FloorEditor layout={layout} apply={apply} onFocusZone={focusZone} /> },
          ...labTabs.filter((t) => t.id !== 'place' && forMode(t)),
        ]
      : [
          {
            id: 'overview',
            label: 'סקירה',
            icon: LayoutDashboard,
            badge: unplaced.length + lowPlaced.length + overflowing.length,
            tone: 'signal',
            // Looking, not building (WH-1): the figures, then what needs a person, then the floor.
            content: (
              <div className="flex flex-col gap-3">
                <KpiTiles
                  layout={layout}
                  stock={stock}
                  unplaced={unplaced.length}
                  low={lowPlaced.length}
                  onAlerts={() => document.getElementById('wh-alerts')?.scrollIntoView({ behavior: 'smooth', block: 'start' })}
                />
                {cards}
                {(unplaced.length > 0 || lowPlaced.length > 0) && (
                  <div id="wh-alerts" className="scroll-mt-2">
                    <Alerts unplaced={unplaced} low={lowPlaced} editing={editing} onHighlight={setHighlight} onPlace={goPlace} canPlace={canEdit} />
                  </div>
                )}
                <OverflowAlert rows={overflowing} capacity={layout.slotCapacity} onHighlight={setHighlight} />
                {zonesRacks}
              </div>
            ),
          },
          ...labTabs.filter(forMode),
        ];
  const tabId = editing ? editTab : viewTab;
  const current = tabs.find((t) => t.id === tabId) ?? tabs[0];
  const chooseTab = (id: string) => {
    (editing ? setEditTab : setViewTab)(id);
    setSelection(null);
  };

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
  const addTools = (
    <>
      <AddRackMenu layout={layout} onAdd={addNewRack} />
      {outs.map((o, i) => o.editToolbar && <span key={i} className="contents">{o.editToolbar}</span>)}
      <Button icon={<Sparkles className="size-4" />} onClick={runAutoPlace}>
        שבץ אוטומטית
      </Button>
    </>
  );
  const undoRedo = (
    <>
      <Button variant="quiet" icon={<Undo2 className="size-4" />} onClick={undoOne} disabled={!undo.length} title="בטל פעולה (Ctrl+Z)" aria-keyshortcuts="Control+Z">
        בטל פעולה
      </Button>
      <IconButton label="בצע שוב (Ctrl+Shift+Z)" onClick={redoOne} disabled={!redo.length}>
        <Redo2 className="size-4" />
      </IconButton>
    </>
  );
  const leaveSave = (
    <>
      <Button variant="quiet" onClick={() => (undo.length ? setConfirmDiscard(true) : discard())}>
        צא בלי לשמור
      </Button>
      <Button variant="primary" icon={<Save className="size-4" />} onClick={requestSave} disabled={saving}>
        {saving ? 'שומר…' : 'שמור פריסה'}
      </Button>
    </>
  );
  const startButton = canEdit && (
    <Button
      variant="primary"
      icon={<Pencil className="size-4" />}
      onClick={() => {
        setMenuOpen(false); // on a phone the menu steps aside for the edit strip
        startEdit();
      }}
      disabled={!layout || (showAll && !selection)}
      title={showAll && !selection ? 'בחרו מדף או תא כדי לערוך את המחסן שלו' : undefined}
      data-guide="wh-edit"
    >
      ערוך פריסה
    </Button>
  );
  const actions = (
    <>
      {shipments}
      <LabsPanel labs={labs} />
      {editing ? (
        <>
          {addTools}
          {undoRedo}
          {leaveSave}
        </>
      ) : (
        startButton
      )}
    </>
  );
  /** The map-app layout: the build tools wait in the menu, the four things used all the time are chips. */
  const phoneMenuActions = (
    <>
      <LabsPanel labs={labs} />
      {editing ? addTools : startButton}
    </>
  );
  const renderSiteBar = (flush: boolean) =>
    planReady &&
    sites && (
    <SiteBar
      flush={flush}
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
  const siteBar = renderSiteBar(false);
  // The tabs stay on top; under them, what was chosen on the map, or the current tab's topic.
  const asideContent = layout ? (
    <>
      {tabs.length > 1 && (
        <InspectorTabs tabs={tabs} active={current?.id ?? ''} onChange={chooseTab} label={editing ? 'כלי עריכה' : 'נושאים'} />
      )}
      <div
        id="wh-tabpanel"
        role={tabs.length > 1 ? 'tabpanel' : undefined}
        aria-labelledby={tabs.length > 1 && current ? `wh-tab-${current.id}` : undefined}
      >
        {first('aside') ??
          panel ??
          (found && !editing && current?.id === 'overview' ? (
            <FoundCard
              found={found}
              qty={foundQty}
              onCell={(ref) => selectSlot(ref)}
              onClear={() => setHighlight(null)}
            />
          ) : (
            current?.content
          ))}
      </div>
    </>
  ) : (
    <Skeleton className="h-64" />
  );
  /* ── Phone, full window: the pieces of the map-app layout ─────────────── */
  const selCode =
    selection?.kind === 'slot'
      ? (() => {
          const r = layout?.racks.find((k) => k.id === selection.ref.rackId);
          return r ? slotCode(r, selection.ref.level, selection.ref.bay) : null;
        })()
      : (selectedRack?.code ?? null);
  const whereName = showAll ? `כל המחסנים (${siteList.length})` : siteName;
  const sheetTitle = selCode ? <span className="ltr tnum">{selCode}</span> : whereName;
  const sheetCount = selCode
    ? whereName
    : found && found.cells.length > 0
      ? `${found.item.name} · ${foundSummary(found.cells.length, foundQty, found.item.unit)}`
      : total
        ? `תפוסה ${Math.round(total.ratio * 100)}% · ${fmtNum(total.occupied)} מתוך ${fmtNum(total.slots)} תאים`
        : null;
  const mapControls = outs.map((o) => o.mapControl).filter((c): c is NonNullable<typeof c> => !!c);
  const legend = layout
    ? (!dragState && first('legend')) || (
        <Legend mode={colorMode} layout={layout} placed={plc} editing={editing} drag={dragState && { ...dragState, note: first('dragNote') ?? null }} />
      )
    : null;
  // First run on a phone: the round buttons say their names for a few seconds, then never again.
  const [fabHint, setFabHint] = useState(() => {
    try {
      return localStorage.getItem(FAB_HINT_KEY) !== 'seen';
    } catch {
      return false;
    }
  });
  const hintShown = fabHint && phoneFull && !!layout && !bare;
  const endFabHint = () => {
    setFabHint(false);
    try {
      localStorage.setItem(FAB_HINT_KEY, 'seen');
    } catch {
      /* private window */
    }
  };
  useEffect(() => {
    if (!hintShown) return;
    const t = setTimeout(endFabHint, 6000);
    return () => clearTimeout(t);
  }, [hintShown]);
  const toggleBare = () => {
    setBare((b) => !b);
    setMenuOpen(false);
    setMoreOpen(false);
  };
  const search = layout && (
    <MapSearch
      items={items}
      plc={plc}
      highlighted={highlighted}
      onPick={setHighlight}
      elsewhere={otherSite && { name: otherSite.name, go: () => switchSite(otherSite.id) }}
      summary={found && found.cells.length > 0 ? foundSummary(found.cells.length, foundQty, found.item.unit) : undefined}
    />
  );
  const phoneTop = (
    <div ref={topRef} className="wh-m-top">
      <div className="wh-m-bar">
        <IconButton
          label="תפריט המפה"
          aria-expanded={menuOpen}
          aria-controls="wh-m-menu"
          className="wh-m-btn"
          onClick={() => setMenuOpen((o) => !o)}
        >
          {menuOpen ? <X className="size-5" /> : <MenuIcon className="size-5" />}
        </IconButton>
        <div className="min-w-0 flex-1">{search}</div>
        <IconButton label="הסתר את הפקדים" className="wh-m-btn wh-m-btn-text" onClick={toggleBare}>
          <EyeOff className="size-5" aria-hidden />
          <span aria-hidden>הסתר</span>
        </IconButton>
      </div>
      {/* Kept mounted while closed: the rename and delete dialogs it opens live inside it. */}
      <div id="wh-m-menu" className="wh-m-menu wh-float" hidden={!menuOpen}>
        <div className="px-2 pb-2">
          <h1 className="text-[15px] font-semibold text-ink">מפת המחסן</h1>
          <p className="text-[12.5px] text-ink-2">{subtitle}</p>
        </div>
        {siteBar}
        <div className="flex flex-wrap items-center gap-2">
          {phoneMenuActions}
          <Button variant="quiet" icon={<Minimize2 className="size-4" />} onClick={toggleFull}>
            צא ממסך מלא
          </Button>
        </div>
      </div>
      {layout && editing && (
        <div className="wh-m-chips wh-m-edit" aria-label="עריכת הפריסה" role="group">
          <button type="button" className="wh-chip is-primary" onClick={requestSave} disabled={saving}>
            {saving ? 'שומר…' : 'שמור פריסה'}
          </button>
          <button type="button" className="wh-chip" onClick={undoOne} disabled={!undo.length}>
            בטל פעולה
          </button>
          <button type="button" className="wh-chip" onClick={redoOne} disabled={!redo.length} aria-label="בצע שוב">
            בצע שוב
          </button>
          <button type="button" className="wh-chip" onClick={() => (undo.length ? setConfirmDiscard(true) : discard())}>
            צא בלי לשמור
          </button>
        </div>
      )}
      {/* In a truck the view and colour switches do nothing: the loading view owns the camera. */}
      {layout && !inTruck && (
        <div className="wh-m-chips" aria-label="תצוגה וצביעה" role="group">
          <ChipRadios
            label="זווית מבט"
            value={view}
            onChange={setView}
            options={[
              { id: 'top', label: 'מבט־על', icon: <MapIcon className="size-[18px]" aria-hidden /> },
              { id: '3d', label: 'תלת־ממד', icon: <Box className="size-[18px]" aria-hidden /> },
            ]}
          />
          {first('colorControl') ?? (
            <ChipRadios
              label="צביעה"
              value={colorMode}
              onChange={setColorMode}
              options={[
                { id: 'real', label: 'מוצר' },
                { id: 'zone', label: 'אזור' },
                { id: 'fill', label: 'מילוי' },
              ]}
            />
          )}
        </div>
      )}
    </div>
  );
  // At most four round buttons; more map controls (labs) fold under "⋯".
  const phoneBottom = (
    <div className="wh-m-bottom">
      <div className={cx('wh-fab', hintShown && 'is-hint')} role="toolbar" aria-label="כלי המפה" onPointerDown={hintShown ? endFabHint : undefined}>
        {/* With every overlay hidden, this is the one button left: it brings them back. */}
        {bare && (
          <IconButton label="הצג את הפקדים" className="is-keep" onClick={toggleBare}>
            <Eye className="size-5" />
          </IconButton>
        )}
        <IconButton label="הצג את כל המחסן" onClick={() => sceneRef.current?.home()}>
          <Scan className="size-5" />
        </IconButton>
        {shipments}
        {mapControls[0] && <span className="contents">{mapControls[0]}</span>}
        {mapControls.length > 1 && (
          <IconButton label="עוד פעולות במפה" aria-expanded={moreOpen} onClick={() => setMoreOpen((o) => !o)}>
            <MoreHorizontal className="size-5" />
          </IconButton>
        )}
        {moreOpen && mapControls.length > 1 && (
          <div className="wh-fab-more wh-float">
            {mapControls.slice(1).map((c, i) => (
              <span key={i} className="contents">
                {c}
              </span>
            ))}
          </div>
        )}
      </div>
      <div className="wh-m-legend">{legend}</div>
    </div>
  );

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
        <header className="mb-3 flex flex-wrap items-center justify-between gap-x-6 gap-y-2">
          <div className="flex min-w-0 flex-wrap items-center gap-x-6 gap-y-2">
            <div className="min-w-0">
              <h1 className="text-title-l font-semibold text-ink">מפת המחסן</h1>
              <p className="mt-0.5 text-[14px] text-ink-2">
                {subtitle}
                {/* Saved on the server is the normal case and goes unsaid; device-only is a risk the owner must know about. */}
                {!server && (
                  <>
                    {' · '}
                    <span title="יכולת 'מיקומים' כבויה, ולכן מיקום המדפים והשיבוץ נשמרים בדפדפן הזה. הפעלתה בהגדרות תשמור את הפריסה בשרת, לכל המשתמשים.">
                      הפריסה נשמרת במכשיר הזה
                    </span>
                  </>
                )}
              </p>
            </div>
            {renderSiteBar(true)}
          </div>
          <div className="flex flex-wrap items-center gap-2">{actions}</div>
        </header>
      )}

      {!full && isProposal && !editing && canEdit && !onboardHidden && (
        <Onboarding
          server={server}
          saving={saving}
          onTemplate={() => startBuilding(false)}
          onEmpty={() => startBuilding(true)}
          onSaveAsIs={() => void save()}
          onHide={hideOnboarding}
        />
      )}
      {itemsQ.isError && <ErrorState error={itemsQ.error} onRetry={() => itemsQ.refetch()} />}
      {loadError != null && <ErrorState error={loadError} onRetry={() => setLoadError(null)} />}

      <div
        ref={fullRef}
        className={
          full
            ? cx('wh-full', phoneFull && 'is-phone', phoneFull && bare && 'is-bare', phoneFull && away && 'is-away')
            : 'wh-main grid gap-4 lg:grid-cols-[minmax(0,1fr)_340px] lg:grid-rows-[minmax(0,1fr)]'
        }
        style={stageVars}
      >
        {full && phoneFull && phoneTop}
        {/* In a truck the loading view owns the stage: the map's own floating chrome steps aside, as the phone sheet does. */}
        {full && !phoneFull && !inTruck && (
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
          className={cx('wh-stage', inTruck && 'wh-loading', !full && 'h-[70dvh] min-h-[460px] lg:h-full lg:min-h-0')}
          role="application"
          aria-label="מפת המחסן בתלת־ממד. לבחירה במקלדת השתמשו בחיפוש וברשימות שבלוח הצד."
          tabIndex={0}
          onKeyDown={onKeyDown}
        >
          {/* The loading panel drops a dragged product on whatever carries this mark. */}
          <div ref={hostRef} className="wh-host" data-loading-stage={inTruck ? '' : undefined} />

          {!layout && !glError && <Skeleton className="absolute inset-0 !rounded-none" />}
          {glError && (
            <p className="absolute inset-0 z-10 flex items-center justify-center px-8 text-center text-[15px] text-ink-2">
              הדפדפן הזה לא מציג תלת־ממד (WebGL כבוי). אפשר לעבוד מלוח הצד: בחרו מדף כדי לראות את התאים שלו.
            </p>
          )}

          {layout && (
            <>
              {/* On a phone the search and these switches live in the top bar and its chips. */}
              {!phoneFull && (
              <div ref={ovTopRef} className="wh-ov-top flex flex-wrap items-start justify-between gap-2">
                {search}
                <div className="wh-ov-controls flex flex-wrap gap-2">
                  {first('colorControl') ?? (
                    <LensMenu
                      label="צביעה"
                      value={colorMode}
                      onChange={setColorMode}
                      options={[
                        { id: 'real', label: 'מוצר' },
                        { id: 'zone', label: 'אזור' },
                        { id: 'fill', label: 'מילוי' },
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
              )}

              {phoneFull ? phoneBottom : (
              <div className="wh-ov-bottom pointer-events-none flex flex-wrap items-end justify-between gap-2">
                {legend}
                <div role="toolbar" aria-label={full ? 'ניווט במפה' : 'כלי המפה'} className="wh-float pointer-events-auto flex flex-col p-1">
                  {/* Zoom buttons are for mouse and keyboard; on a phone fingers pinch and double tap. */}
                  {/* Looking needs only "show all" (wheel and pinch zoom); the steps are for building. */}
                  {editing && (
                    <>
                      <IconButton label="התקרב" className="max-md:hidden" onClick={() => sceneRef.current?.zoom(0.75)}>
                        <ZoomIn className="size-[18px]" />
                      </IconButton>
                      <IconButton label="התרחק" className="max-md:hidden" onClick={() => sceneRef.current?.zoom(1.33)}>
                        <ZoomOut className="size-[18px]" />
                      </IconButton>
                    </>
                  )}
                  <IconButton label="הצג את כל המחסן" onClick={() => sceneRef.current?.home()}>
                    <Scan className="size-[18px]" />
                  </IconButton>
                  {outs.map((o, i) => o.mapControl && <span key={i} className="contents">{o.mapControl}</span>)}
                  {/* In full-window mode the floating toolbar has the way out. */}
                  {!full && (
                    <IconButton label="מסך מלא" onClick={toggleFull} data-guide="wh-full">
                      <Maximize2 className="size-[18px]" />
                    </IconButton>
                  )}
                </div>
              </div>
              )}

              {outs.map((o, i) => o.overlay && <div key={i} className="contents">{o.overlay}</div>)}

              {canLoad && sceneObj && (
                <LoadingView
                  scene={sceneObj}
                  documentId={inTruck ? loadId : null}
                  vehicleId={inTruck ? loadTruck : null}
                  layout={layout}
                  locationId={loadLocation}
                  stock={stock}
                  mode="warehouse"
                  compact={phone}
                  onLeave={() => goLoad(null)}
                  onOpen={(d, v) => goLoad(d, v)}
                />
              )}

              {hover && !dragState && (
                <HoverCard hover={hover} layout={layout} stock={stock} items={itemById} editing={editing} />
              )}
            </>
          )}
        </div>

        {phoneFull ? (
          <MapSheet
            snap={snap}
            onSnap={setSnap}
            hidden={bare || inTruck}
            label="פרטים"
            title={sheetTitle}
            count={sheetCount}
            onGeometry={setSheetGeo}
            onTravel={onSheetTravel}
          >
            {asideContent}
          </MapSheet>
        ) : full ? (
          !inTruck && (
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
          )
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
