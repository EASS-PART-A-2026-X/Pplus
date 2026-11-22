import { Footprints, Route as RouteIcon, X } from 'lucide-react';
import { useEffect, useMemo, useRef } from 'react';
import { useSearchParams } from 'react-router';
import * as THREE from 'three';
import type { Doc, DocLine } from '@/api/client';
import { useCustomers, useDocument, useDocuments } from '@/api/hooks';
import { BidiText } from '@/components/bidi';
import { Button, Skeleton } from '@/components/ui';
import { cx } from '@/lib/cx';
import { fmtDay, fmtNum, fmtQty, linesText } from '@/lib/format';
import { findRack, slotCode, slotKey, slotsOfItem, type Item, type Layout, type SlotRef, type StockMap } from '../model';
import { SCENE_COLORS, type Selection, type WarehouseScene } from '../scene';
import { dockPoint, pickRoute, type Route } from '../tools';
import type { LabCtx, LabOutput } from './registry';
import './route.css';

/*
 * Lab "route": pick an open shipment draft and see the walk on the floor — from the dock, through
 * every slot the shipment takes from, and back. The open route lives in the URL (?route=<docId>).
 */

const PARAM = 'route';
const Y = 0.03; // just above the slab and the grid lines
const RIBBON_W = 0.2;

interface Stop {
  n: number;
  ref: SlotRef;
  code: string;
  itemId: string;
  line: DocLine | null;
  x: number;
  z: number;
}

interface Plan {
  route: Route;
  stops: Stop[];
  /** Lines whose item has no slot on the map. */
  unmapped: DocLine[];
}

/** For each line: the item's first slot that holds stock, else its first assigned slot. */
function planFor(doc: Doc, layout: Layout, stock: StockMap): Plan {
  const picks: { itemId: string; ref: SlotRef }[] = [];
  const lineAt = new Map<string, DocLine[]>();
  const unmapped: DocLine[] = [];
  for (const line of doc.lines) {
    const slots = slotsOfItem(layout, line.item_id);
    const ref = slots.find((s) => stock[slotKey(s)]) ?? slots[0];
    if (!ref) {
      unmapped.push(line);
      continue;
    }
    picks.push({ itemId: line.item_id, ref });
    const k = `${line.item_id}|${slotKey(ref)}`;
    lineAt.set(k, [...(lineAt.get(k) ?? []), line]);
  }
  const route = pickRoute(layout, picks, dockPoint(layout));
  const stops = route.stops.map((s, i): Stop => {
    const rack = findRack(layout, s.ref.rackId)!;
    const line = lineAt.get(`${s.itemId}|${slotKey(s.ref)}`)?.shift() ?? null;
    return { n: i + 1, ref: s.ref, code: slotCode(rack, s.ref.level, s.ref.bay), itemId: s.itemId, line, x: s.x, z: s.z };
  });
  return { route, stops, unmapped };
}

/* ── Scene: ribbon, flow dots, numbered markers ───────────────────────── */

function drawRoute(scene: WarehouseScene, plan: Plan, fly: boolean) {
  const { scene: root, camera } = scene.three;
  const group = new THREE.Group();
  group.name = 'lab-route';
  const geo = new THREE.BoxGeometry(1, 1, 1);
  const disc = new THREE.CylinderGeometry(0.5, 0.5, 1, 20);
  const ribbonMat = new THREE.MeshBasicMaterial({ color: SCENE_COLORS.focus, transparent: true, opacity: 0.55, depthWrite: false });
  const dotMat = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.95, depthWrite: false });
  const pts = plan.route.path.map(([x, z]) => new THREE.Vector3(x, Y, z));

  // Thin flat boxes, one per segment, with round joints so corners do not show gaps.
  const lengths: number[] = [];
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1]!;
    const b = pts[i]!;
    const len = a.distanceTo(b);
    lengths.push(len);
    if (len < 1e-3) continue;
    const seg = new THREE.Mesh(geo, ribbonMat);
    seg.position.copy(a).add(b).multiplyScalar(0.5);
    seg.rotation.y = Math.atan2(-(b.z - a.z), b.x - a.x);
    seg.scale.set(len, 0.012, RIBBON_W);
    seg.renderOrder = 2;
    group.add(seg);
  }
  for (const p of pts) {
    const j = new THREE.Mesh(disc, ribbonMat);
    j.position.copy(p);
    j.scale.set(RIBBON_W, 0.012, RIBBON_W);
    j.renderOrder = 2;
    group.add(j);
  }
  const total = lengths.reduce((s, l) => s + l, 0);

  // Labels: numbered stops in the aisle, and the dock where the walk starts and ends.
  const labels: ReturnType<WarehouseScene['makeLabel']>[] = [];
  const start = plan.route.start;
  const dock = scene.makeLabel('wh-route-stop wh-route-dock', '<span aria-hidden="true">⚑</span>', new THREE.Vector3(start.x, 0.35, start.z));
  dock.element.title = 'רמפה: התחלה וסוף';
  labels.push(dock);
  for (const s of plan.stops) {
    const l = scene.makeLabel('wh-route-stop', `<span>${s.n}</span>`, new THREE.Vector3(s.x, 0.35, s.z));
    l.element.title = s.code;
    labels.push(l);
  }
  for (const l of labels) group.add(l);

  // Flow: small white dashes travelling along the ribbon, from the dock onwards.
  const dots: THREE.Mesh[] = [];
  const GAP = 1.6;
  if (scene.motionOk && total > 0) {
    const n = Math.min(160, Math.floor(total / GAP));
    for (let i = 0; i < n; i++) {
      const d = new THREE.Mesh(disc, dotMat);
      d.scale.set(RIBBON_W * 0.45, 0.014, RIBBON_W * 0.45);
      d.renderOrder = 3;
      dots.push(d);
      group.add(d);
    }
  }
  const at = (dist: number, out: THREE.Vector3) => {
    let d = dist;
    for (let i = 0; i < lengths.length; i++) {
      const len = lengths[i]!;
      if (d <= len || i === lengths.length - 1) return out.lerpVectors(pts[i]!, pts[i + 1]!, len ? Math.min(1, d / len) : 0);
      d -= len;
    }
    return out.copy(pts[0] ?? out);
  };

  root.add(group);

  if (fly && pts.length) {
    const box = new THREE.Box3().setFromPoints(pts);
    const c = box.getCenter(new THREE.Vector3());
    const size = box.getSize(new THREE.Vector3());
    const span = Math.max(size.x / (camera.aspect || 1.6), size.z, 6) * 1.3;
    const pos =
      scene.current.view === 'top'
        ? new THREE.Vector3(c.x, span * 1.35 + 4, c.z + 0.01)
        : new THREE.Vector3(c.x - span * 0.2, span * 1.0 + 3, c.z + span * 1.05);
    scene.fly(pos, new THREE.Vector3(c.x, 0, c.z), 800);
  }

  const v = new THREE.Vector3();
  return scene.use({
    frame(now) {
      if (!dots.length) return;
      const off = ((now / 1000) * 1.4) % GAP; // 1.4 m/s, a brisk walk
      dots.forEach((d, i) => {
        const dist = off + i * GAP;
        d.visible = dist <= total;
        if (d.visible) d.position.copy(at(dist, v)).setY(Y + 0.004);
      });
    },
    dispose() {
      root.remove(group);
      for (const l of labels) l.element.remove();
      group.clear();
      geo.dispose();
      disc.dispose();
      ribbonMat.dispose();
      dotMat.dispose();
    },
  });
}

/* ── The hook ─────────────────────────────────────────────────────────── */

export function useRoute(ctx: LabCtx, on: boolean): LabOutput {
  const [params, setParams] = useSearchParams();
  const active = on && !ctx.editing;
  const routeId = active ? params.get(PARAM) : null;
  const docQ = useDocument(routeId ?? undefined);
  const doc = routeId && docQ.data?.id === routeId ? docQ.data : null;

  const { layout, stock, scene } = ctx;
  const plan = useMemo(() => (doc && layout ? planFor(doc, layout, stock) : null), [doc, layout, stock]);

  const setRoute = (id: string | null) =>
    setParams(
      (p) => {
        const next = new URLSearchParams(p);
        if (id) next.set(PARAM, id);
        else next.delete(PARAM);
        return next;
      },
      { replace: true },
    );

  // Draw while open; fly to fit once per opened route (stock refreshes redraw without moving the camera).
  const flown = useRef<string | null>(null);
  useEffect(() => {
    if (!routeId) flown.current = null;
  }, [routeId]);
  useEffect(() => {
    if (!scene || !plan || !routeId) return;
    const fly = flown.current !== routeId;
    flown.current = routeId;
    return drawRoute(scene, plan, fly);
  }, [scene, plan, routeId]);

  if (!active) return {};
  const panelTab = { id: 'route', label: 'ליקוט', icon: RouteIcon, modes: ['view' as const], content: <RouteCard onOpen={setRoute} /> };
  if (!routeId) return { panelTab };
  return {
    panelTab,
    aside: (
      <RouteAside
        doc={doc}
        loading={docQ.isPending}
        error={docQ.isError}
        plan={plan}
        itemById={ctx.itemById}
        selection={ctx.selection}
        onStop={(ref) => {
          ctx.setSelection({ kind: 'slot', ref });
          scene?.focusSlot(ref);
        }}
        onClose={() => {
          setRoute(null);
          scene?.home();
        }}
      />
    ),
  };
}

/* ── Side panel ───────────────────────────────────────────────────────── */

function useCustomerName() {
  const customers = useCustomers().data;
  return useMemo(() => {
    const m = new Map(customers?.map((c) => [c.id, c.name] as const));
    return (id: string | null | undefined) => (id ? m.get(id) : undefined);
  }, [customers]);
}

function RouteCard({ onOpen }: { onOpen: (id: string) => void }) {
  const q = useDocuments({ kind: 'shipment', status: 'draft' });
  const name = useCustomerName();
  const docs = (q.data?.pages.flatMap((p) => p.items) ?? []).slice(0, 6);
  return (
    <section aria-labelledby="lab-route-title" className="rounded-m border border-line bg-paper">
      <h2 id="lab-route-title" className="flex items-center gap-2 px-4 pt-3 pb-1 text-title-s font-semibold">
        <RouteIcon className="size-4 text-ink-2" aria-hidden />
        מסלול ליקוט
      </h2>
      {q.isPending ? (
        <div className="px-4 pb-3">
          <Skeleton className="h-10" />
        </div>
      ) : q.isError ? (
        <p className="px-4 pb-3 text-[13px] text-danger">לא הצלחנו לטעון את המשלוחים הפתוחים.</p>
      ) : docs.length === 0 ? (
        <div className="flex flex-col items-center gap-1.5 px-4 pt-3 pb-5 text-center">
          <Footprints className="size-7 text-ink-3" aria-hidden />
          <p className="text-[14px] font-medium text-ink">אין משלוחים פתוחים</p>
          <p className="text-[13px] text-ink-2">טיוטת משלוח חדשה תופיע כאן עם מסלול הליקוט שלה.</p>
        </div>
      ) : (
        <ul>
          {docs.map((d) => {
            const who = name(d.partner_id) ?? d.display_number ?? 'משלוח';
            return (
              <li key={d.id} className="flex items-center gap-3 border-t border-line px-4 py-2.5 first:border-t-0">
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[14px] font-medium">
                    <BidiText text={who} />
                  </div>
                  <div className="tnum text-[13px] text-ink-2">
                    {[d.external_ref, fmtDay(d.occurred_at), linesText(d.line_count)].filter(Boolean).join(' · ')}
                  </div>
                </div>
                <Button size="s" aria-label={`הצג מסלול: ${who}`} icon={<Footprints className="size-3.5" aria-hidden />} onClick={() => onOpen(d.id)}>
                  הצג מסלול
                </Button>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

function RouteAside({
  doc,
  loading,
  error,
  plan,
  itemById,
  selection,
  onStop,
  onClose,
}: {
  doc: Doc | null;
  loading: boolean;
  error: boolean;
  plan: Plan | null;
  itemById: Map<string, Item>;
  selection: Selection;
  onStop: (ref: SlotRef) => void;
  onClose: () => void;
}) {
  const name = useCustomerName();
  const who = doc ? (name(doc.customer_id) ?? doc.display_number ?? 'משלוח') : '…';
  const itemName = (id: string) => itemById.get(id)?.name ?? 'מוצר לא פעיל';
  const selKey = selection?.kind === 'slot' ? slotKey(selection.ref) : null;
  const qty = (l: DocLine | null) => (l ? fmtQty(l.qty, l.uom_code, true) : '');

  return (
    <section aria-labelledby="lab-route-head" className="rounded-m border border-line bg-paper">
      <div className="flex items-start justify-between gap-3 border-b border-line px-4 py-3">
        <div className="min-w-0">
          <h2 id="lab-route-head" className="text-title-m font-semibold text-ink">
            מסלול ליקוט · <BidiText text={who} />
          </h2>
          {plan && (
            <p className="tnum text-[13px] text-ink-2">
              ≈ {fmtNum(plan.route.metres)} מ׳ · {plan.stops.length === 1 ? 'עצירה אחת' : `${fmtNum(plan.stops.length)} עצירות`}
            </p>
          )}
        </div>
        <Button variant="quiet" size="s" icon={<X className="size-4" aria-hidden />} onClick={onClose}>
          סגור מסלול
        </Button>
      </div>

      {error ? (
        <p className="px-4 py-3 text-[14px] text-danger">לא הצלחנו לטעון את המשלוח. ייתכן שנמחק או נרשם.</p>
      ) : loading || !plan ? (
        <div className="p-4">
          <Skeleton className="h-24" />
        </div>
      ) : (
        <>
          {plan.stops.length > 0 ? (
            <ol aria-label="עצירות לפי סדר ההליכה" className="py-1">
              {plan.stops.map((s) => {
                const active = selKey === slotKey(s.ref);
                return (
                  <li key={s.n}>
                    <button
                      type="button"
                      onClick={() => onStop(s.ref)}
                      aria-current={active || undefined}
                      className={cx('flex min-h-11 w-full items-center gap-3 px-4 py-2 text-start hover:bg-mist', active && 'bg-mist')}
                    >
                      <span className="wh-route-num tnum" aria-hidden>
                        {s.n}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="ltr tnum block text-end text-[14px] font-semibold text-ink">{s.code}</span>
                        <span className="block truncate text-[13px] text-ink-2">
                          <BidiText text={itemName(s.itemId)} />
                        </span>
                      </span>
                      <span className="tnum shrink-0 text-[13px] text-ink">{qty(s.line)}</span>
                    </button>
                  </li>
                );
              })}
            </ol>
          ) : (
            <p className="px-4 py-3 text-[14px] text-ink-2">לאף שורה במשלוח אין מקום במפה, אז אין מסלול לצייר.</p>
          )}

          {plan.unmapped.length > 0 && (
            <div className="border-t border-line">
              <h3 className="px-4 pt-3 pb-1 text-[13px] font-semibold text-signal">לא במפה</h3>
              <ul className="pb-2">
                {plan.unmapped.map((l) => (
                  <li key={l.id} className="flex items-center gap-3 px-4 py-1.5 text-[13px]">
                    <span className="min-w-0 flex-1 truncate">
                      <BidiText text={itemName(l.item_id)} />
                    </span>
                    <span className="tnum shrink-0 text-ink-2">{qty(l)}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </>
      )}
    </section>
  );
}
