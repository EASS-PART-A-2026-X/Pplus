import { useQueries } from '@tanstack/react-query';
import { Box, Eye, Maximize2, Minus, MoveHorizontal, Plus, Search, Settings2, Split, Trash2, TriangleAlert, Warehouse } from 'lucide-react';
import { forwardRef, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { api, unwrap, type Item, type ItemFull } from '@/api/client';
import { qk, useAllItems, useVehicles } from '@/api/hooks';
import { shortName } from '@/features/explain';
import { ProductThumb } from '@/features/product-icon';
import { cx } from '@/lib/cx';
import { fmtNum, num, unitName } from '@/lib/format';
import { paintFor } from '@/lib/product-look';
import { useTheme } from '@/lib/theme';
import type { Line } from '@/features/documents/lines';
import { FleetDrawer } from './fleet-drawer';
import { kgText, Meter, Plate, spotsOf, toSpec, TruckGlyph } from './fleet-parts';
import { autoSplit, loadOf, loadState, palletSlots, palletsFor, type VehicleSpec } from './load';
import { useYardLayout } from './use-layout';
import './shipping.css';
import type { YardHit, YardScene, YardTruck, YardView } from './yard-scene';

/* ── derived numbers per truck ─────────────────────────────────────────── */

type Units = Map<string, ItemFull>;
const factorOf = (it: ItemFull | undefined, code: string) => num(it?.units.find((u) => u.uom_code === code)?.factor_to_base ?? 0);
const palletFactor = (it: ItemFull | undefined) => factorOf(it, 'pallet') || null;
const netWeight = (it: Item | ItemFull | undefined) => {
  const w = (it?.spec as { net_weight_g?: string | number | null } | undefined)?.net_weight_g;
  return w == null || w === '' ? null : num(w);
};
const qtyBaseOf = (l: Line, units: Units) => num(l.qty) * factorOf(units.get(l.item_id ?? ''), l.uom_code);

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

/* ── the planner ───────────────────────────────────────────────────────── */

export interface PlannerHandle {
  /** Closes the curtains and drives the trucks out; resolves when they are gone. */
  driveOff: () => Promise<void>;
}

interface Props {
  lines: Line[];
  editable: boolean;
  /** The trucks in this shipment, in dock order (vehicle ids). */
  trucks: string[];
  active: string | null;
  onTrucks: (ids: string[]) => void;
  onActive: (id: string) => void;
  /** One more pallet (or display unit, for an item without pallets) of the item on the truck. */
  onAdd: (itemId: string, vehicleId: string) => void;
  onQty: (lineKey: string, qty: string) => void;
  onRemove: (lineKey: string) => void;
  onMove: (lineKey: string, vehicleId: string) => void;
  onReplaceLines: (lines: { item_id: string; qty: string; uom_code: string; vehicle_id: string }[]) => void;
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

export const LoadPlanner = forwardRef<PlannerHandle, Props>(function LoadPlanner(props, ref) {
  const { lines, editable, trucks, active, onTrucks, onActive, onAdd, onQty, onRemove, onMove, onReplaceLines } = props;
  const vehiclesQ = useVehicles();
  const vehicles = useMemo(() => (vehiclesQ.data ?? []).map(toSpec), [vehiclesQ.data]);
  const allItems = useAllItems().data;
  const summaries = useMemo(() => new Map((allItems ?? []).map((i) => [i.id, i] as const)), [allItems]);
  const yard = useYardLayout();
  const { theme } = useTheme();

  // Full items (unit trees) for every item on a line: pallet factors and base quantities.
  const ids = useMemo(() => [...new Set(lines.map((l) => l.item_id).filter((x): x is string => Boolean(x)))], [lines]);
  const full = useQueries({
    queries: ids.map((id) => ({
      queryKey: qk.item(id),
      queryFn: () => unwrap(api.GET('/api/v1/items/{item_id}', { params: { path: { item_id: id } } })) as Promise<ItemFull>,
    })),
  });
  const units: Units = useMemo(() => new Map(full.filter((q) => q.data).map((q) => [q.data!.id, q.data!] as const)), [full]);
  const trucksSum = useMemo(() => summarize(vehicles, trucks, lines, units), [vehicles, trucks, lines, units]);
  const activeIdx = Math.max(0, trucksSum.findIndex((t) => t.vehicle.id === active));
  const cur = trucksSum[activeIdx];
  const unassigned = lines.filter((l) => l.item_id && num(l.qty) > 0 && !trucks.includes(l.vehicle_id ?? ''));

  /* ── the 3D scene (loaded on demand: three.js is a separate chunk) ── */
  const stageRef = useRef<HTMLDivElement>(null);
  const sceneRef = useRef<YardScene | null>(null);
  const [ready, setReady] = useState(false);
  const [glError, setGlError] = useState(false);
  const [view, setView] = useState<YardView>('truck');
  useEffect(() => {
    let disposed = false;
    let scene: YardScene | null = null;
    void (async () => {
      try {
        await Promise.all([document.fonts?.load('700 64px "IBM Plex Sans Hebrew"'), document.fonts?.load('500 24px "IBM Plex Sans Hebrew"')]).catch(() => undefined);
        const mod = await import('./yard-scene');
        if (disposed || !stageRef.current) return;
        scene = new mod.YardScene(stageRef.current);
        sceneRef.current = scene;
        setReady(true);
      } catch {
        if (!disposed) setGlError(true);
      }
    })();
    return () => {
      disposed = true;
      scene?.dispose();
      sceneRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (ready && yard.data) sceneRef.current?.setLayout(yard.data.layout);
  }, [ready, yard.data]);
  useEffect(() => {
    if (ready) sceneRef.current?.setTheme(theme === 'dark' ? 'dark' : 'light');
  }, [ready, theme]);

  const yardTrucks: YardTruck[] = useMemo(
    () =>
      trucksSum.map((t) => {
        const withPallets = t.lines.map((l) => {
          const it = units.get(l.item_id!);
          return { key: l.key, itemId: l.item_id!, qtyBase: qtyBaseOf(l, units), palletFactor: palletFactor(it) };
        });
        // Items without a pallet unit still show, as one part-pallet stack after the full ones.
        const slots = palletSlots(withPallets, t.spots);
        let next = slots.length;
        for (const l of withPallets) if (!l.palletFactor && l.qtyBase > 0) slots.push({ itemId: l.itemId, lineKey: l.key, fill: 0.4, spot: next < t.spots ? next++ : null });
        return {
          id: t.vehicle.id,
          name: t.vehicle.name,
          plate: t.vehicle.plate,
          kind: t.vehicle.kind,
          length: t.vehicle.length,
          width: t.vehicle.width,
          height: t.vehicle.height,
          loadRatio: t.vehicle.payloadKg > 0 ? t.weightKg / t.vehicle.payloadKg : 0,
          pallets: slots.map((s) => {
            const it = units.get(s.itemId) ?? summaries.get(s.itemId);
            return { itemId: s.itemId, color: colorOf(it), label: labelOf(it), fill: s.fill, spot: s.spot };
          }),
        };
      }),
    [trucksSum, units, summaries],
  );
  useEffect(() => {
    if (ready) sceneRef.current?.setTrucks(yardTrucks);
  }, [ready, yardTrucks]);
  useEffect(() => {
    if (ready) sceneRef.current?.setActive(activeIdx);
  }, [ready, activeIdx]);

  /* ── labels over the trucks and the pallet popover follow the camera ── */
  const labelsRef = useRef<HTMLDivElement>(null);
  const [pop, setPop] = useState<{ truck: number; itemId: string } | null>(null);
  const popRef = useRef<HTMLDivElement>(null);
  const placeOverlays = useCallback(() => {
    const s = sceneRef.current;
    if (!s) return;
    labelsRef.current?.querySelectorAll<HTMLElement>('[data-label]').forEach((el) => {
      const p = s.labelPos(Number(el.dataset.label));
      el.style.visibility = p?.visible ? 'visible' : 'hidden';
      if (p) el.style.transform = `translate3d(${p.x}px, ${p.y}px, 0) translate(-50%, -100%)`;
    });
    const box = popRef.current;
    if (box && pop) {
      const p = s.itemPos(pop.truck, pop.itemId);
      const W = stageRef.current?.clientWidth ?? 0;
      if (p) {
        const x = Math.max(12, Math.min(W - box.offsetWidth - 12, p.x - box.offsetWidth / 2));
        const y = Math.max(60, p.y - box.offsetHeight - 14);
        box.style.transform = `translate3d(${x}px, ${y}px, 0)`;
        box.style.visibility = 'visible';
      } else box.style.visibility = 'hidden';
    }
  }, [pop]);
  useEffect(() => {
    const s = sceneRef.current;
    if (!s) return;
    s.onFrame = placeOverlays;
    placeOverlays();
  }, [ready, placeOverlays, yardTrucks]);

  useImperativeHandle(
    ref,
    () => ({
      driveOff: () =>
        new Promise<void>((resolve) => {
          const s = sceneRef.current;
          if (!s) return resolve();
          setPop(null);
          setView('yard');
          s.driveOff(resolve);
        }),
    }),
    [],
  );

  /* ── adding trucks ── */
  const [menu, setMenu] = useState(false);
  const [fleetOpen, setFleetOpen] = useState<false | 'list' | 'new'>(false);
  const free = vehicles.filter((v) => v.active && !trucks.includes(v.id));
  const addTruck = (id: string) => {
    onTrucks([...trucks, id]);
    onActive(id);
    setMenu(false);
  };
  const removeTruck = (id: string) => {
    const rest = trucks.filter((t) => t !== id);
    const target = rest[0];
    if (target) lines.filter((l) => l.vehicle_id === id).forEach((l) => onMove(l.key, target));
    onTrucks(rest);
    if (active === id && target) onActive(target);
  };

  /* ── drag a product onto a truck (pointer events: mouse, pen, and touch after a short hold) ── */
  const [drag, setDrag] = useState<null | { itemId: string; over: number | null }>(null);
  const ghostRef = useRef<HTMLDivElement>(null);
  const lastPos = useRef({ x: 0, y: 0 });
  const dragRef = useRef<{ itemId: string; x: number; y: number; on: boolean; over: number | null; timer: number | null; pointer: number; touch: boolean } | null>(null);
  const suppressClick = useRef(false);

  const nextSpot = (ti: number, itemId: string): number | null => {
    const t = trucksSum[ti];
    if (!t) return null;
    const it = units.get(itemId);
    const pf = palletFactor(it);
    const used = yardTrucks[ti]?.pallets.filter((p) => p.spot != null).length ?? 0;
    if (!pf && t.lines.some((l) => l.item_id === itemId)) return null;
    return used < t.spots ? used : null;
  };

  const dropTarget = (x: number, y: number): number | null => {
    const s = sceneRef.current;
    const r = stageRef.current?.getBoundingClientRect();
    if (!s || !r || x < r.left || x > r.right || y < r.top || y > r.bottom) return null;
    const hit = s.pick(x, y);
    return hit && hit.truck >= 0 ? hit.truck : trucksSum.length ? activeIdx : null;
  };

  const startDrag = (itemId: string, e: React.PointerEvent) => {
    if (!editable || !trucksSum.length || e.button !== 0) return;
    const touch = e.pointerType === 'touch';
    const d = { itemId, x: e.clientX, y: e.clientY, on: false, over: null as number | null, timer: null as number | null, pointer: e.pointerId, touch };
    dragRef.current = d;
    if (touch) {
      // Hold to lift (the strip still scrolls sideways under a quick swipe).
      d.timer = window.setTimeout(() => {
        if (dragRef.current === d) lift(d, e.currentTarget as HTMLElement);
      }, 260);
    }
  };
  const lift = (d: NonNullable<typeof dragRef.current>, el?: HTMLElement) => {
    d.on = true;
    try {
      el?.setPointerCapture(d.pointer);
    } catch {
      /* the element may be gone */
    }
    navigator.vibrate?.(8);
    setPop(null);
    setDrag({ itemId: d.itemId, over: null });
    document.body.classList.add('cursor-grabbing', 'select-none');
    moveGhost(d.x, d.y);
  };
  const moveGhost = (x: number, y: number) => {
    lastPos.current = { x, y };
    const g = ghostRef.current;
    if (g) g.style.transform = `translate3d(${x}px, ${y}px, 0) translate(-50%, -60%) rotate(-3deg)`;
  };
  useLayoutEffect(() => {
    if (drag) moveGhost(lastPos.current.x, lastPos.current.y);
  }, [drag]);
  useEffect(() => {
    const move = (e: PointerEvent) => {
      const d = dragRef.current;
      if (!d) return;
      if (!d.on) {
        const far = Math.hypot(e.clientX - d.x, e.clientY - d.y) > 6;
        if (d.touch) {
          if (far && d.timer) {
            clearTimeout(d.timer);
            dragRef.current = null;
          }
          return;
        }
        if (!far) return;
        lift(d);
      }
      e.preventDefault();
      moveGhost(e.clientX, e.clientY);
      const over = dropTarget(e.clientX, e.clientY);
      if (over !== d.over) {
        d.over = over;
        setDrag({ itemId: d.itemId, over });
        sceneRef.current?.showGhost(over, over == null ? null : nextSpot(over, d.itemId));
      }
    };
    const up = () => {
      const d = dragRef.current;
      dragRef.current = null;
      if (!d) return;
      if (d.timer) clearTimeout(d.timer);
      if (!d.on) return;
      suppressClick.current = true;
      setTimeout(() => (suppressClick.current = false), 0);
      document.body.classList.remove('cursor-grabbing', 'select-none');
      sceneRef.current?.showGhost(null);
      setDrag(null);
      const t = d.over != null ? trucksSum[d.over] : undefined;
      if (t) {
        if (t.vehicle.id !== active) onActive(t.vehicle.id);
        onAdd(d.itemId, t.vehicle.id);
        navigator.vibrate?.(12);
        window.setTimeout(() => setPop({ truck: d.over!, itemId: d.itemId }), 380);
      }
    };
    window.addEventListener('pointermove', move, { passive: false });
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
    return () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
    };
  });

  /* ── pointer on the stage: hover highlight, click a pallet or another truck ── */
  const [tip, setTip] = useState<{ x: number; y: number; text: ReactNode } | null>(null);
  const downAt = useRef<{ x: number; y: number } | null>(null);
  const onStageMove = (e: React.PointerEvent) => {
    const s = sceneRef.current;
    if (!s || drag || e.buttons) {
      if (tip) setTip(null);
      return;
    }
    const hit: YardHit | null = s.pick(e.clientX, e.clientY);
    const r = stageRef.current!.getBoundingClientRect();
    s.highlight(hit && hit.truck === activeIdx ? hit.itemId : null);
    (e.currentTarget as HTMLElement).style.cursor = hit ? 'pointer' : 'grab';
    if (hit?.itemId) {
      const it = units.get(hit.itemId) ?? summaries.get(hit.itemId);
      const t = trucksSum[hit.truck];
      const line = t?.lines.find((l) => l.item_id === hit.itemId);
      setTip({
        x: e.clientX - r.left,
        y: e.clientY - r.top,
        text: (
          <>
            <b className="font-semibold">{it ? shortName(it.name_he) : ''}</b>
            {line && (
              <span className="tnum text-ink-2">
                {' '}
                {fmtNum(line.qty)} {unitName(line.uom_code, num(line.qty))}
              </span>
            )}
          </>
        ),
      });
    } else if (hit && hit.truck !== activeIdx && trucksSum[hit.truck]) {
      setTip({ x: e.clientX - r.left, y: e.clientY - r.top, text: <>לחץ כדי לעבור אל <b className="font-semibold">{trucksSum[hit.truck]!.vehicle.name}</b></> });
    } else if (tip) setTip(null);
  };
  const onStageClick = (e: React.MouseEvent) => {
    const s = sceneRef.current;
    const d = downAt.current;
    if (!s || !d || Math.hypot(e.clientX - d.x, e.clientY - d.y) > 5) return;
    const hit = s.pick(e.clientX, e.clientY);
    setTip(null);
    if (hit && hit.truck >= 0 && hit.truck !== activeIdx && trucksSum[hit.truck]) {
      onActive(trucksSum[hit.truck]!.vehicle.id);
      setPop(null);
      return;
    }
    setPop(hit?.itemId && hit.truck === activeIdx ? { truck: hit.truck, itemId: hit.itemId } : null);
  };

  const chooseView = (v: YardView) => {
    setView(v);
    sceneRef.current?.setView(v);
  };

  /* ── products strip ── */
  const [q, setQ] = useState('');
  const shelf = useMemo(() => {
    const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
    return (allItems ?? []).filter((i) => i.is_active && words.every((w) => `${i.name_he} ${i.sku}`.toLowerCase().includes(w)));
  }, [allItems, q]);

  const popLine = pop ? trucksSum[pop.truck]?.lines.find((l) => l.item_id === pop.itemId) : undefined;
  const popItem = pop ? (units.get(pop.itemId) ?? summaries.get(pop.itemId)) : undefined;
  useEffect(() => {
    if (pop && !popLine) setPop(null);
  }, [pop, popLine]);
  // A popover that opens takes the keyboard: the quantity is selected, so typing replaces it.
  const popKey = pop ? `${pop.truck}|${pop.itemId}` : '';
  useEffect(() => {
    if (!popKey) return;
    const id = requestAnimationFrame(() => {
      const input = popRef.current?.querySelector('input');
      input?.focus({ preventScroll: true });
      input?.select();
      placeOverlays();
    });
    return () => cancelAnimationFrame(id);
  }, [popKey, placeOverlays]);

  const split = () => {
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
      trucksSum.map((t) => ({ id: t.vehicle.id, payloadKg: t.vehicle.payloadKg, spots: t.spots })),
    );
    onReplaceLines(
      out.map((o) => {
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
      }),
    );
    chooseView('yard');
  };

  const anyOver = trucksSum.some((t) => t.overKg || t.overSpots);
  const noFleet = vehiclesQ.isSuccess && !vehicles.some((v) => v.active);

  return (
    <section aria-label="העמסה על משאיות" className="mb-6">
      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-title-s font-semibold">העמסה</h2>
        <span className="flex items-center gap-2 text-[13px] text-ink-2">
          <Warehouse className="size-4" aria-hidden />
          {yard.data ? (
            <>
              {yard.data.name}
              {yard.data.source === 'template' && <span className="text-ink-3"> (תבנית לדוגמה: בנה את המחסן במפת המחסן)</span>}
            </>
          ) : (
            '…'
          )}
          <button type="button" className="ms-2 inline-flex items-center gap-1 rounded-s px-2 py-1 font-medium text-bag hover:bg-bag-tint" onClick={() => setFleetOpen('list')}>
            <Settings2 className="size-4" aria-hidden />
            צי המשאיות
          </button>
        </span>
      </div>

      <div className="relative overflow-hidden rounded-l border border-line bg-mist" style={{ height: 'clamp(340px, 52vh, 560px)' }}>
        <div
          ref={stageRef}
          className={cx('absolute inset-0', drag?.over != null && 'outline-2 -outline-offset-8 outline-bag outline-dashed')}
          onPointerMove={onStageMove}
          onPointerDown={(e) => (downAt.current = { x: e.clientX, y: e.clientY })}
          onPointerLeave={() => {
            setTip(null);
            sceneRef.current?.highlight(null);
          }}
          onClick={onStageClick}
          role="img"
          aria-label={trucksSum.length ? `${trucksSum.length === 1 ? 'משאית אחת' : `${trucksSum.length} משאיות`} ליד ${yard.data?.name ?? 'המחסן'}` : 'חצר הטעינה'}
        />
        {!ready && !glError && <div className="absolute inset-0 grid place-items-center text-[14px] text-ink-3">טוען את החצר…</div>}
        {glError && <div className="absolute inset-0 grid place-items-center p-6 text-center text-[14px] text-ink-2">התלת־ממד לא נטען בדפדפן הזה. השורות למטה ממשיכות לעבוד כרגיל.</div>}

        {/* labels over the trucks */}
        <div ref={labelsRef} className="pointer-events-none absolute inset-0 z-[2]">
          {trucksSum.map((t, i) => (
            <button
              key={t.vehicle.id}
              type="button"
              data-label={i}
              onClick={() => onActive(t.vehicle.id)}
              className={cx(
                'glass yard-anchor pointer-events-auto flex items-center gap-1.5 rounded-m px-2 py-1 text-[12px] font-semibold whitespace-nowrap shadow-float transition-opacity',
                i === activeIdx && view !== 'yard' && 'opacity-0',
              )}
            >
              <Plate plate={t.vehicle.plate} />
              {t.vehicle.name}
              <span className={cx('tnum font-medium', t.overKg ? 'text-danger' : 'text-ink-3')}>{kgText(t.weightKg)}</span>
            </button>
          ))}
        </div>

        {/* the active truck's gauges */}
        {cur && (
          <div className="glass absolute start-3 top-3 z-[3] w-[min(300px,calc(100%-24px))] rounded-l p-3 shadow-float max-sm:hidden">
            <div className="flex items-center gap-2">
              <TruckGlyph kind={cur.vehicle.kind} width={30} className="text-bag" />
              <div className="min-w-0">
                <div className="truncate text-[14px] font-semibold">{cur.vehicle.name}</div>
                <div className="truncate text-[12px] text-ink-3">{cur.vehicle.driver ? `נהג: ${cur.vehicle.driver}` : `${fmtNum(cur.spots)} מקומות למשטח`}</div>
              </div>
              <Plate plate={cur.vehicle.plate} className="ms-auto" />
            </div>
            <div className="mt-3 grid grid-cols-2 gap-3 text-[12px] text-ink-3">
              <div>
                <div className="mb-1 flex justify-between">
                  <span>משקל</span>
                  <b className={cx('tnum font-semibold', cur.overKg ? 'text-danger' : 'text-ink')}>{kgText(cur.weightKg)}</b>
                </div>
                <Meter used={cur.weightKg} limit={cur.vehicle.payloadKg} label="משקל" />
                <div className="tnum mt-1">מותר {kgText(cur.vehicle.payloadKg)}</div>
              </div>
              <div>
                <div className="mb-1 flex justify-between">
                  <span>משטחים</span>
                  <b className={cx('tnum font-semibold', cur.overSpots ? 'text-danger' : 'text-ink')}>
                    {fmtNum(cur.pallets)}/{fmtNum(cur.spots)}
                  </b>
                </div>
                <Meter used={cur.pallets} limit={cur.spots} label="משטחים" />
                <div className="tnum mt-1">{cur.unknownWeight.length ? `${cur.unknownWeight.length} מוצרים בלי משקל` : 'לפי משקל נטו'}</div>
              </div>
            </div>
          </div>
        )}

        {/* view switch */}
        <div className="glass absolute end-3 top-3 z-[3] flex gap-0.5 rounded-m p-1 shadow-float" role="group" aria-label="זווית צפייה">
          {(
            [
              ['truck', 'משאית', <MoveHorizontal key="i" className="size-4" />],
              ['inside', 'בתוך הארגז', <Box key="i" className="size-4" />],
              ['top', 'מלמעלה', <Eye key="i" className="size-4" />],
              ['yard', 'כל החצר', <Maximize2 key="i" className="size-4" />],
            ] as [YardView, string, ReactNode][]
          ).map(([v, label, icon]) => (
            <button
              key={v}
              type="button"
              aria-pressed={view === v}
              title={label}
              onClick={() => chooseView(v)}
              className={cx('flex h-8 items-center gap-1.5 rounded-s px-2.5 text-[12.5px] text-ink-2 transition-colors', view === v ? 'bg-paper text-ink shadow-sm' : 'hover:text-ink')}
            >
              {icon}
              <span className="max-lg:sr-only">{label}</span>
            </button>
          ))}
        </div>

        {tip && !pop && (
          <div className="glass pointer-events-none absolute z-[4] rounded-m px-2.5 py-1.5 text-[13px] whitespace-nowrap shadow-float" style={{ left: tip.x, top: tip.y, transform: 'translate(-50%, calc(-100% - 14px))' }}>
            {tip.text}
          </div>
        )}

        {/* a pallet's popover: quantity, move, remove */}
        {pop && popLine && (
          <div ref={popRef} role="dialog" aria-label="שורה על המשאית" className="yard-anchor z-[5] w-[280px] rounded-l border border-line bg-paper p-3 shadow-float" style={{ visibility: 'hidden' }}>
            <div className="mb-2 flex items-center gap-2">
              {popItem && <ProductThumb spec={popItem.spec as never} name={popItem.name_he} size={28} />}
              <div className="min-w-0">
                <div className="truncate text-[14px] font-semibold">{popItem ? shortName(popItem.name_he) : ''}</div>
                <div className="tnum text-[12px] text-ink-3">{kgText((qtyBaseOf(popLine, units) * (netWeight(units.get(pop.itemId)) ?? 0)) / 1000)}</div>
              </div>
            </div>
            {editable ? (
              <>
                <div className="flex items-center gap-2">
                  <span className="inline-flex items-center overflow-hidden rounded-s border border-control">
                    <button type="button" className="grid size-9 place-items-center text-ink-2 hover:bg-mist" aria-label="פחות" onClick={() => (num(popLine.qty) > 1 ? onQty(popLine.key, String(num(popLine.qty) - 1)) : onRemove(popLine.key))}>
                      <Minus className="size-4" />
                    </button>
                    <input
                      dir="ltr"
                      inputMode="numeric"
                      aria-label="כמות"
                      className="tnum h-9 w-14 border-x border-line bg-transparent text-center text-[15px] font-semibold outline-none"
                      value={popLine.qty}
                      onChange={(e) => onQty(popLine.key, e.target.value.replace(/[^\d.]/g, ''))}
                      onKeyDown={(e) => (e.key === 'Enter' || e.key === 'Escape') && setPop(null)}
                    />
                    <button type="button" className="grid size-9 place-items-center text-ink-2 hover:bg-mist" aria-label="עוד" onClick={() => onQty(popLine.key, String(num(popLine.qty) + 1))}>
                      <Plus className="size-4" />
                    </button>
                  </span>
                  <span className="text-[13px] text-ink-2">{unitName(popLine.uom_code, num(popLine.qty))}</span>
                  <button type="button" className="ms-auto grid size-9 place-items-center rounded-s text-danger hover:bg-danger-tint" aria-label="הורד מהמשאית" onClick={() => (onRemove(popLine.key), setPop(null))}>
                    <Trash2 className="size-4" />
                  </button>
                </div>
                {trucksSum.length > 1 && (
                  <div className="mt-3 flex flex-wrap gap-1.5">
                    {trucksSum.map((t) =>
                      t.vehicle.id === popLine.vehicle_id ? null : (
                        <button key={t.vehicle.id} type="button" className="inline-flex h-8 items-center gap-1.5 rounded-s border border-line px-2 text-[12.5px] hover:border-bag hover:text-bag" onClick={() => (onMove(popLine.key, t.vehicle.id), setPop(null))}>
                          <MoveHorizontal className="size-3.5" />
                          העבר ל{t.vehicle.name}
                        </button>
                      ),
                    )}
                  </div>
                )}
              </>
            ) : (
              <div className="tnum text-[14px]">
                {fmtNum(popLine.qty)} {unitName(popLine.uom_code, num(popLine.qty))}
              </div>
            )}
          </div>
        )}

        {/* the trucks of this shipment */}
        <div className="glass absolute inset-x-3 bottom-3 z-[3] flex items-stretch gap-1.5 overflow-x-auto rounded-l p-1.5 shadow-float [scrollbar-width:none]" role="tablist" aria-label="משאיות במשלוח">
          {trucksSum.map((t) => {
            const on = t.vehicle.id === active;
            return (
              <div
                key={t.vehicle.id}
                role="tab"
                tabIndex={0}
                aria-selected={on}
                onClick={() => onActive(t.vehicle.id)}
                onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), onActive(t.vehicle.id))}
                className={cx(
                  'group grid min-w-[190px] shrink-0 cursor-pointer grid-cols-[auto_1fr_auto] items-center gap-x-2.5 gap-y-1 rounded-m border px-2.5 py-2 text-start transition-colors',
                  on ? 'border-line bg-paper shadow-sm' : 'border-transparent hover:bg-paper/60',
                )}
              >
                <TruckGlyph kind={t.vehicle.kind} width={34} className={cx('row-span-2', on ? 'text-bag' : 'text-ink-2')} />
                <span className="flex items-center gap-2 text-[13px] font-semibold whitespace-nowrap">
                  {t.vehicle.name} <Plate plate={t.vehicle.plate} />
                </span>
                {editable && trucksSum.length > 1 ? (
                  <button
                    type="button"
                    aria-label={`הסר את ${t.vehicle.name} מהמשלוח`}
                    className="row-span-2 grid size-7 place-items-center rounded-s text-ink-3 opacity-0 group-hover:opacity-100 hover:bg-mist hover:text-ink focus-visible:opacity-100"
                    onClick={(e) => (e.stopPropagation(), removeTruck(t.vehicle.id))}
                  >
                    <Minus className="size-4" />
                  </button>
                ) : (
                  <span className="row-span-2" />
                )}
                <span className="flex items-center gap-2 text-[12px] text-ink-3">
                  <Meter used={t.weightKg} limit={t.vehicle.payloadKg} className="w-full min-w-[80px] flex-1" label={`משקל ${t.vehicle.name}`} />
                  <b className={cx('tnum font-semibold whitespace-nowrap', t.overKg ? 'text-danger' : 'text-ink-2')}>
                    {fmtNum(Math.round(t.weightKg))}/{fmtNum(t.vehicle.payloadKg)}
                  </b>
                  <span className={cx('tnum whitespace-nowrap', t.overSpots ? 'font-semibold text-danger' : '')} title="משטחים">
                    {fmtNum(t.pallets)}/{fmtNum(t.spots)} מש׳
                  </span>
                </span>
              </div>
            );
          })}
          {editable && (
            <div className="relative shrink-0">
              <button type="button" onClick={() => setMenu((m) => !m)} aria-expanded={menu} className="flex h-full min-h-[56px] items-center gap-2 rounded-m border-[1.5px] border-dashed border-line-strong px-3.5 text-[13px] whitespace-nowrap text-ink-2 hover:border-bag hover:text-bag">
                <Plus className="size-4" />
                {trucksSum.length ? 'הוסף משאית' : 'בחר משאית'}
              </button>
            </div>
          )}
        </div>
        {menu && (
          <div className="absolute end-3 bottom-[92px] z-[6] w-[min(320px,calc(100%-24px))] rounded-l border border-line bg-paper p-2 shadow-float" role="menu">
            <div className="px-2 pt-1 pb-1.5 text-[12.5px] text-ink-3">משאיות פנויות בצי</div>
            {free.length ? (
              free.map((v) => (
                <button key={v.id} type="button" role="menuitem" onClick={() => addTruck(v.id)} className="flex w-full items-center gap-2.5 rounded-m p-2 text-start hover:bg-mist">
                  <TruckGlyph kind={v.kind} width={32} className="text-ink-2" />
                  <span className="min-w-0">
                    <b className="block text-[13.5px] font-semibold">{v.name}</b>
                    <span className="tnum block text-[12px] text-ink-3">
                      עד {kgText(v.payloadKg)}, {fmtNum(spotsOf(v))} משטחים
                    </span>
                  </span>
                  <Plate plate={v.plate} className="ms-auto" />
                </button>
              ))
            ) : (
              <div className="px-2 py-1.5 text-[13px] text-ink-3">כל המשאיות הפעילות כבר במשלוח.</div>
            )}
            <div className="my-1.5 border-t border-line" />
            <button type="button" role="menuitem" onClick={() => (setMenu(false), setFleetOpen('new'))} className="flex w-full items-center gap-2.5 rounded-m p-2 text-start text-[13.5px] hover:bg-mist">
              <Plus className="size-4" />
              משאית חדשה לצי
            </button>
          </div>
        )}

        {/* empty states */}
        {ready && !trucksSum.length && (
          <div className="glass absolute top-1/2 left-1/2 z-[3] w-[min(340px,calc(100%-32px))] -translate-x-1/2 -translate-y-1/2 rounded-l p-4 text-center shadow-float">
            {noFleet ? (
              <>
                <b className="block text-[15px] font-semibold">עוד אין משאיות בצי</b>
                <span className="mt-1 block text-[13px] text-ink-2">הוסף משאית עם מספר רישוי, משקל מותר ומידות ארגז, ואז העמס עליה.</span>
                {editable && (
                  <button type="button" className="mt-3 inline-flex h-9 items-center gap-1.5 rounded-s bg-bag px-3 text-[13.5px] font-medium text-on-accent hover:bg-bag-hover" onClick={() => setFleetOpen('new')}>
                    <Plus className="size-4" /> משאית חדשה
                  </button>
                )}
              </>
            ) : (
              <>
                <b className="block text-[15px] font-semibold">{editable ? 'בחר משאית למשלוח' : 'המשלוח לא שובץ למשאית'}</b>
                {editable && <span className="mt-1 block text-[13px] text-ink-2">לחץ על „בחר משאית” למטה.</span>}
              </>
            )}
          </div>
        )}
        {ready && cur && !cur.lines.length && editable && view !== 'yard' && (
          <div className="glass pointer-events-none absolute top-[42%] left-1/2 z-[2] -translate-x-1/2 -translate-y-1/2 rounded-l px-4 py-3 text-center shadow-float">
            <b className="block text-[14px] font-semibold">המשאית ריקה</b>
            <span className="text-[13px] text-ink-2">גרור מוצר מהרשימה למטה אל המשאית, או לחץ עליו.</span>
          </div>
        )}
      </div>

      {/* alerts: over the limit, not assigned */}
      {(anyOver || unassigned.length > 0) && (
        <div className="mt-3 grid gap-2">
          {trucksSum
            .filter((t) => t.overKg || t.overSpots)
            .map((t) => (
              <p key={t.vehicle.id} role="alert" className="flex flex-wrap items-center gap-2 rounded-m bg-danger-tint px-3 py-2 text-[13.5px] text-danger">
                <TriangleAlert className="size-4 shrink-0" />
                <b className="font-semibold">{t.vehicle.name}:</b>
                {t.overKg && `עומס יתר של ${kgText(t.weightKg - t.vehicle.payloadKg)}.`} {t.overSpots && `${fmtNum(t.pallets - t.spots)} משטחים לא נכנסים.`}
                {editable && trucksSum.length > 1 && (
                  <button type="button" className="ms-auto inline-flex h-8 items-center gap-1.5 rounded-s border border-danger px-2.5 font-medium hover:bg-paper" onClick={split}>
                    <Split className="size-4" /> חלק אוטומטית בין המשאיות
                  </button>
                )}
                {editable && trucksSum.length === 1 && free.length > 0 && (
                  <button type="button" className="ms-auto inline-flex h-8 items-center gap-1.5 rounded-s border border-danger px-2.5 font-medium hover:bg-paper" onClick={() => setMenu(true)}>
                    <Plus className="size-4" /> הוסף משאית
                  </button>
                )}
              </p>
            ))}
          {unassigned.length > 0 && editable && trucksSum.length > 0 && (
            <p className="flex flex-wrap items-center gap-2 rounded-m bg-signal-tint px-3 py-2 text-[13.5px] text-signal">
              <TriangleAlert className="size-4 shrink-0" />
              {unassigned.length === 1 ? 'שורה אחת עוד לא על משאית.' : `${fmtNum(unassigned.length)} שורות עוד לא על משאית.`}
              <button type="button" className="ms-auto inline-flex h-8 items-center rounded-s border border-signal px-2.5 font-medium hover:bg-paper" onClick={() => cur && unassigned.forEach((l) => onMove(l.key, cur.vehicle.id))}>
                העמס על {cur?.vehicle.name}
              </button>
            </p>
          )}
        </div>
      )}

      {/* products to drag onto the trucks */}
      {editable && trucksSum.length > 0 && (
        <div className="mt-3 rounded-l border border-line p-2.5">
          <div className="mb-2 flex items-center gap-2">
            <label className="relative block w-[min(320px,100%)]">
              <span className="sr-only">חיפוש מוצר להעמסה</span>
              <Search className="pointer-events-none absolute start-2.5 top-2.5 size-4 text-ink-3" />
              <input
                value={q}
                onChange={(e) => setQ(e.target.value)}
                placeholder="מוצר להעמסה: מידה, צבע או מק״ט"
                className="h-9 w-full rounded-s border border-control bg-paper ps-8 pe-3 text-[13.5px] placeholder:text-ink-3"
              />
            </label>
            <span className="text-[12.5px] text-ink-3 max-md:hidden">גרור אל משאית, או לחץ כדי להעמיס משטח על {cur?.vehicle.name}</span>
          </div>
          <ul className="flex gap-2 overflow-x-auto pb-1 [touch-action:pan-x] [scrollbar-width:thin]" aria-label="מוצרים">
            {shelf.map((it) => {
              const onTruck = cur?.lines.filter((l) => l.item_id === it.id).reduce((s, l) => s + num(l.qty), 0) ?? 0;
              return (
                <li key={it.id} className="shrink-0">
                  <button
                    type="button"
                    onPointerDown={(e) => startDrag(it.id, e)}
                    onClick={() => {
                      if (suppressClick.current || !cur) return;
                      onAdd(it.id, cur.vehicle.id);
                    }}
                    className={cx(
                      'flex w-[200px] cursor-grab items-center gap-2.5 rounded-m border p-2 text-start transition-[border-color,transform,opacity] active:cursor-grabbing',
                      drag?.itemId === it.id ? 'scale-95 opacity-40' : 'hover:border-line-strong',
                      onTruck ? 'border-bag' : 'border-line',
                    )}
                    aria-label={`העמס ${it.name_he} על ${cur?.vehicle.name ?? 'המשאית'}`}
                  >
                    <ProductThumb spec={it.spec as never} name={it.name_he} size={34} />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[13px] font-semibold">{shortName(it.name_he)}</span>
                      <span className="tnum block truncate text-[12px] text-ink-3">
                        {fmtNum(it.stat?.available_display ?? 0)} {unitName(it.display_uom_code, num(it.stat?.available_display), true)} במלאי
                      </span>
                    </span>
                    {onTruck > 0 ? (
                      <span className="tnum grid h-6 min-w-6 place-items-center rounded-full bg-bag px-1.5 text-[12px] font-semibold text-on-accent">{fmtNum(onTruck)}</span>
                    ) : (
                      <Plus className="size-4 text-bag" />
                    )}
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      )}

      {drag && (
        <div ref={ghostRef} className="pointer-events-none fixed top-0 left-0 z-[80] flex items-center gap-2 rounded-m bg-paper px-2.5 py-1.5 text-[13px] font-semibold shadow-float will-change-transform">
          {summaries.get(drag.itemId) && <ProductThumb spec={summaries.get(drag.itemId)!.spec as never} size={24} />}
          <span>{summaries.get(drag.itemId) ? shortName(summaries.get(drag.itemId)!.name_he) : ''}</span>
          <span className="text-ink-3">{drag.over != null && trucksSum[drag.over] ? `← ${trucksSum[drag.over]!.vehicle.name}` : ''}</span>
        </div>
      )}

      <FleetDrawer open={Boolean(fleetOpen)} startNew={fleetOpen === 'new'} onOpenChange={(o) => !o && setFleetOpen(false)} />
    </section>
  );
});

/** Pallets an item needs on its truck (for the lines table's hint). */
export function palletHint(qtyBase: number, it: ItemFull | undefined) {
  const pf = palletFactor(it);
  return pf ? palletsFor(qtyBase, pf) : null;
}
