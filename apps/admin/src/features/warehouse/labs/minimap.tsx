import { Plus } from 'lucide-react';
import { useCallback, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { toast } from 'sonner';
import * as THREE from 'three';
import { BAY_W, footprint, slotsOfItem, type Rack } from '../model';
import type { ViewMode, WarehouseScene } from '../scene';
import type { LabCtx, LabOutput } from './registry';
import { useSceneExt } from './use-scene-ext';

/*
 * Lab "minimap": a plan of the floor in the stage corner with the camera's footprint on it
 * (click or drag to move the view there), plus up to nine saved camera views — RTS minimap and
 * camera bookmarks. Alt+Shift+digit saves, Alt+digit returns; the views live in this browser.
 */

const KEY = 'pplus.warehouse.views.v1';
const MAX = 9;
const W_PX = 180;

type V3 = [number, number, number];
interface SavedView {
  name: string;
  pos: V3;
  target: V3;
  view: ViewMode;
}
type Views = (SavedView | null)[];

const isV3 = (v: unknown): v is V3 => Array.isArray(v) && v.length === 3 && v.every((n) => typeof n === 'number' && Number.isFinite(n));

function readViews(): Views {
  const out: Views = Array.from({ length: MAX }, () => null);
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? '[]') as unknown;
    if (!Array.isArray(raw)) return out;
    raw.slice(0, MAX).forEach((v: unknown, i) => {
      const s = v as Partial<SavedView> | null;
      if (s && typeof s.name === 'string' && isV3(s.pos) && isV3(s.target) && (s.view === '3d' || s.view === 'top'))
        out[i] = { name: s.name, pos: s.pos, target: s.target, view: s.view };
    });
  } catch {
    /* unreadable or blocked storage: start empty */
  }
  return out;
}

function writeViews(v: Views) {
  try {
    localStorage.setItem(KEY, JSON.stringify(v));
    return true;
  } catch {
    return false;
  }
}

/** Where a slot sits on the floor plan (bays run along local +x; a 90° rack turns that into +z). */
function slotPlan(r: Rack, bay: number) {
  const off = -(r.bays * BAY_W) / 2 + (bay - 0.5) * BAY_W;
  return r.rot === 90 ? { x: r.x, z: r.z + off } : { x: r.x + off, z: r.z };
}

interface Live {
  width: number;
  depth: number;
  pending: SavedView | null;
  clearPending: () => void;
}

function makeExt(
  scene: WarehouseScene,
  latest: { current: Live },
  refs: { frustum: { current: SVGPolygonElement | null }; target: { current: SVGCircleElement | null } },
) {
  let last = 0;
  let lastPts = '';
  // A top corner above the horizon misses the floor: walk down the screen edge until it lands.
  const topCorner = (cx: number, rect: DOMRect) => {
    for (let k = 0; k <= 10; k++) {
      const p = scene.floorAt(cx, rect.top + (rect.height * k) / 10);
      if (p) return p;
    }
    return null;
  };
  return {
    frame(now: number) {
      const live = latest.current;
      // A recalled view in the other projection waits until the page has switched it (home() flies first).
      if (live.pending && scene.current.view === live.pending.view) {
        const v = live.pending;
        live.clearPending();
        scene.fly(new THREE.Vector3(...v.pos), new THREE.Vector3(...v.target), 650);
      }
      if (now - last < 125) return; // ≈ 8 fps is plenty for a 180 px map
      last = now;
      const rect = scene.three.host.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      const { width: W, depth: D } = live;
      const pad = 1; // a footprint larger than the floor hugs its edge instead of leaving the map
      const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
      const pts = [
        topCorner(rect.left, rect),
        topCorner(rect.right, rect),
        scene.floorAt(rect.right, rect.bottom),
        scene.floorAt(rect.left, rect.bottom),
      ]
        .filter((p): p is THREE.Vector3 => p !== null)
        .map((p) => `${clamp(p.x, -pad, W + pad).toFixed(2)},${clamp(p.z, -pad, D + pad).toFixed(2)}`)
        .join(' ');
      if (pts !== lastPts && refs.frustum.current) {
        refs.frustum.current.setAttribute('points', pts);
        lastPts = pts;
      }
      const t = scene.three.controls.target;
      refs.target.current?.setAttribute('cx', t.x.toFixed(2));
      refs.target.current?.setAttribute('cy', t.z.toFixed(2));
    },
  };
}

export function useMinimap(ctx: LabCtx, on: boolean): LabOutput {
  const { scene, layout, selection, highlightId, view, setView } = ctx;
  const [views, setViews] = useState<Views>(readViews);
  const [pending, setPending] = useState<SavedView | null>(null);
  const frustum = useRef<SVGPolygonElement | null>(null);
  const target = useRef<SVGCircleElement | null>(null);
  const svg = useRef<SVGSVGElement | null>(null);
  const panning = useRef(false);

  const width = layout?.width ?? 40;
  const depth = layout?.depth ?? 24;
  const active = on && !!scene && !!layout;

  useSceneExt<Live>(
    scene,
    active,
    { width, depth, pending, clearPending: () => setPending(null) },
    (s, latest) => makeExt(s, latest, { frustum, target }),
  );

  const dots = useMemo(() => {
    if (!layout || !highlightId) return [];
    const seen = new Set<string>();
    const out: { x: number; z: number; k: string }[] = [];
    for (const ref of slotsOfItem(layout, highlightId)) {
      const k = `${ref.rackId}/${ref.bay}`;
      if (seen.has(k)) continue;
      seen.add(k);
      const r = layout.racks.find((x) => x.id === ref.rackId);
      if (r) out.push({ ...slotPlan(r, ref.bay), k });
    }
    return out;
  }, [layout, highlightId]);

  const save = useCallback(
    (slot?: number) => {
      if (!scene) return;
      const i = slot ?? views.findIndex((v) => v === null);
      if (i < 0 || i >= MAX) {
        toast.error('כבר שמורים 9 מבטים. Alt+Shift+ספרה מחליף מבט קיים.');
        return;
      }
      const { camera, controls } = scene.three;
      const next = [...views];
      next[i] = {
        name: `מבט ${i + 1}`,
        pos: camera.position.toArray() as V3,
        target: controls.target.toArray() as V3,
        view,
      };
      setViews(next);
      if (writeViews(next)) toast.success(`המבט נשמר במקום ${i + 1}`, { description: `Alt+${i + 1} חוזר אליו` });
      else toast.message(`המבט נשמר במקום ${i + 1} לביקור הזה בלבד (אין גישה לאחסון)`);
    },
    [scene, views, view],
  );

  const recall = useCallback(
    (i: number) => {
      const v = views[i];
      if (!scene || !v) return false;
      if (v.view !== view) {
        setView(v.view);
        setPending(v);
      } else scene.fly(new THREE.Vector3(...v.pos), new THREE.Vector3(...v.target), 650);
      return true;
    },
    [scene, views, view, setView],
  );

  const remove = (i: number) => {
    const next = [...views];
    next[i] = null;
    setViews(next);
    writeViews(next);
    toast.message(`מבט ${i + 1} נמחק`);
  };

  if (!active || !layout) return {};

  const onKey: LabOutput['onKey'] = (e) => {
    if (!e.altKey || e.ctrlKey || e.metaKey) return false;
    const m = /^(?:Digit|Numpad)([1-9])$/.exec(e.code);
    if (!m) return false;
    const i = Number(m[1]) - 1;
    e.preventDefault();
    if (e.shiftKey) save(i);
    else if (!recall(i)) toast.message(`אין מבט שמור במקום ${i + 1}. Alt+Shift+${i + 1} שומר את המבט הנוכחי.`);
    return true;
  };

  const panTo = (e: ReactPointerEvent<SVGSVGElement>, ms: number) => {
    const el = svg.current;
    const ctm = el?.getScreenCTM();
    if (!el || !ctm) return;
    const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(ctm.inverse());
    const x = Math.min(width, Math.max(0, p.x));
    const z = Math.min(depth, Math.max(0, p.y));
    const { camera, controls } = scene!.three;
    const d = new THREE.Vector3(x - controls.target.x, 0, z - controls.target.z);
    scene!.fly(camera.position.clone().add(d), controls.target.clone().add(d), ms);
  };

  const sel = selection?.kind === 'rack' ? selection.id : selection?.kind === 'slot' ? selection.ref.rackId : null;
  const pad = 1.2;
  const hPx = Math.round((W_PX * (depth + pad * 2)) / (width + pad * 2));

  const overlay = (
    <section
      aria-label="מפה מוקטנת"
      dir="ltr"
      // Bottom-left, beside the zoom buttons (12 px inset + 50 px stack + 8 px gap): clear of the legend
      // on the right and of anything stacked along the left edge.
      className="pointer-events-auto absolute bottom-3 left-[70px] z-10 hidden md:block"
    >
      <div className="wh-float p-1.5">
        <svg
          ref={svg}
          role="img"
          aria-label="תוכנית המחסן ומסגרת המבט. לחיצה או גרירה מזיזות את המבט."
          width={W_PX}
          height={hPx}
          viewBox={`${-pad} ${-pad} ${width + pad * 2} ${depth + pad * 2}`}
          className="block cursor-crosshair touch-none select-none"
          onPointerDown={(e) => {
            if (e.button !== 0) return;
            e.currentTarget.setPointerCapture(e.pointerId);
            panning.current = true;
            panTo(e, 220);
          }}
          onPointerMove={(e) => {
            if (panning.current) panTo(e, 60);
          }}
          onPointerUp={(e) => {
            panning.current = false;
            if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
          }}
          onPointerCancel={() => (panning.current = false)}
        >
          <defs>
            <clipPath id="wh-mm-clip">
              <rect x={-pad} y={-pad} width={width + pad * 2} height={depth + pad * 2} />
            </clipPath>
          </defs>
          <rect x={0} y={0} width={width} height={depth} fill="#F7F9F8" stroke="var(--color-line)" strokeWidth={0.25} />
          {layout.zones.map((z) => (
            <rect key={z.id} x={z.x} y={z.z} width={z.w} height={z.d} fill={z.color} fillOpacity={0.14} stroke={z.color} strokeOpacity={0.5} strokeWidth={0.12} />
          ))}
          {layout.docks.map((d) => (
            <rect key={d.id} x={d.x - 1.5} y={depth - 0.15} width={3} height={0.5} fill="var(--color-signal)" fillOpacity={0.7} />
          ))}
          {layout.racks.map((r) => {
            const f = footprint(r);
            const on = r.id === sel;
            return (
              <rect
                key={r.id}
                x={f.minX}
                y={f.minZ}
                width={f.maxX - f.minX}
                height={f.maxZ - f.minZ}
                rx={0.15}
                fill={on ? 'var(--color-focus)' : r.kind === 'floor' ? '#B89A74' : '#4A5660'}
                fillOpacity={on ? 1 : 0.75}
              />
            );
          })}
          {dots.map((d) => (
            <circle key={d.k} cx={d.x} cy={d.z} r={0.55} fill="var(--color-signal)" stroke="#fff" strokeWidth={0.18} />
          ))}
          <g clipPath="url(#wh-mm-clip)">
            <polygon
              ref={frustum}
              points=""
              fill="var(--color-focus)"
              fillOpacity={0.08}
              stroke="var(--color-focus)"
              strokeWidth={0.3}
              strokeLinejoin="round"
            />
          </g>
          <circle ref={target} r={0.45} fill="var(--color-focus)" />
        </svg>
        <div role="toolbar" aria-label="מבטים שמורים" className="mt-1.5 flex flex-wrap items-center gap-1">
          {views.map(
            (v, i) =>
              v && (
                <button
                  key={i}
                  type="button"
                  aria-label={`מבט שמור ${i + 1}`}
                  title={`${v.name} — Alt+${i + 1}. Shift+לחיצה מוחקת.`}
                  className="tnum inline-flex size-7 items-center justify-center rounded-s border border-control bg-paper text-[12px] font-medium text-ink hover:bg-mist"
                  onClick={(e) => (e.shiftKey ? remove(i) : recall(i))}
                >
                  {i + 1}
                </button>
              ),
          )}
          <button
            type="button"
            aria-label="שמור מבט נוכחי"
            title="שמור מבט נוכחי (Alt+Shift+ספרה)"
            disabled={views.every((v) => v !== null)}
            className="inline-flex size-7 items-center justify-center rounded-s text-ink-2 hover:bg-mist hover:text-ink disabled:opacity-40"
            onClick={() => save()}
          >
            <Plus className="size-4" aria-hidden />
          </button>
        </div>
      </div>
    </section>
  );

  return { overlay, onKey };
}
