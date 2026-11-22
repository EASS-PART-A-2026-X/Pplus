import { useEffect, useMemo, useState } from 'react';
import * as THREE from 'three';
import { Kbd } from '@/components/ui';
import { cx } from '@/lib/cx';
import { LEVEL_H, footprint, slotsOfItem, type Layout, type SlotRef } from '../model';
import type { Selection, WarehouseScene } from '../scene';
import type { LabCtx, LabOutput } from './registry';
import { useSceneExt } from './use-scene-ext';

/*
 * Lab "xray": racks that stand between the camera and the selection fade to a ghost, X ghosts
 * everything but the selection, and a level slicer cuts the racks off above a chosen level.
 *
 * Everything here is undone on detach: ghost materials are swapped back for the originals (kept in
 * userData.xrayOrig), hidden slots are shown again and the clipping plane leaves the renderer.
 */

/** Opacity of a fully ghosted rack, relative to its own material. */
const GHOST = 0.15;
/** Fade time in ms (0 when the user prefers reduced motion). */
const FADE_MS = 180;

interface XrayState {
  selection: Selection;
  highlightId: string | null;
  all: boolean;
  level: number | null;
}

interface RackFade {
  f: number;
  mats: Map<THREE.Material, THREE.Material>;
}

interface Dressed {
  xrayOrig?: THREE.Material;
  xrayShadow?: boolean;
  xrayHidden?: boolean;
  noPick?: boolean;
  ref?: SlotRef;
  rackId?: string;
}

const isHitbox = (m: THREE.Mesh) => m.userData.rackId !== undefined && m.userData.ref === undefined;

function rackHeight(r: Layout['racks'][number]) {
  return r.kind === 'rack' ? r.levels * LEVEL_H + 0.15 : r.levels * 1.05;
}

function makeXray(scene: WarehouseScene, latest: { current: XrayState }) {
  const fades = new Map<string, RackFade>();
  const ghosts = new Set<THREE.Material>();
  const plane = new THREE.Plane(new THREE.Vector3(0, -1, 0), 0);
  const ray = new THREE.Ray();
  const box = new THREE.Box3();
  const hitP = new THREE.Vector3();
  const tmp = new THREE.Vector3();
  let slicedAt: number | null = null;
  let last = performance.now();

  const meshes = (id: string) => {
    const out: THREE.Mesh[] = [];
    scene.rackObject(id)?.traverse((o) => {
      if (o instanceof THREE.Mesh && !isHitbox(o) && !Array.isArray(o.material)) out.push(o);
    });
    return out;
  };

  const ghostFor = (fd: RackFade, orig: THREE.Material) => {
    let g = fd.mats.get(orig);
    if (!g) {
      g = orig.clone();
      g.transparent = true;
      g.depthWrite = false;
      g.opacity = orig.opacity;
      fd.mats.set(orig, g);
      ghosts.add(g);
    }
    return g;
  };

  const setOpacity = (fd: RackFade) => {
    const k = 1 - (1 - GHOST) * fd.f;
    for (const [orig, g] of fd.mats) g.opacity = orig.opacity * k;
  };

  /** Swaps every mesh of a rack to its ghost; idempotent, and picks up materials the core reassigned. */
  const dress = (id: string, fd: RackFade) => {
    for (const m of meshes(id)) {
      const u = m.userData as Dressed;
      const cur = m.material as THREE.Material;
      if (!ghosts.has(cur)) {
        u.xrayOrig = cur;
        u.xrayShadow = m.castShadow;
      }
      if (!u.xrayOrig) continue;
      m.material = ghostFor(fd, u.xrayOrig);
      m.castShadow = false;
      if (u.ref) u.noPick = true;
    }
    // Clicks pass through a ghosted rack to whatever is behind it.
    const g = scene.rackObject(id);
    if (g) g.userData.noPick = true;
    setOpacity(fd);
  };

  const undress = (id: string, fd: RackFade) => {
    for (const m of meshes(id)) {
      const u = m.userData as Dressed;
      if (ghosts.has(m.material as THREE.Material) && u.xrayOrig) m.material = u.xrayOrig;
      if (u.xrayShadow !== undefined) m.castShadow = u.xrayShadow;
      delete u.xrayOrig;
      delete u.xrayShadow;
      if (u.ref) delete u.noPick;
    }
    const rg = scene.rackObject(id);
    if (rg) delete rg.userData.noPick;
    for (const g of fd.mats.values()) {
      ghosts.delete(g);
      g.dispose();
    }
    fd.mats.clear();
  };

  const clipPlanes = () => scene.three.renderer.clippingPlanes;

  const slice = (level: number | null) => {
    const r = scene.three.renderer;
    if (level === null) {
      if (clipPlanes().includes(plane)) r.clippingPlanes = clipPlanes().filter((p) => p !== plane);
    } else {
      plane.constant = level * LEVEL_H - 0.08;
      if (!clipPlanes().includes(plane)) r.clippingPlanes = [...clipPlanes(), plane];
    }
    for (const m of scene.allSlots) {
      const u = m.userData as Dressed;
      const hide = level !== null && (u.ref?.level ?? 0) > level;
      if (hide && m.visible) {
        m.visible = false;
        u.xrayHidden = true;
      } else if (!hide && u.xrayHidden) {
        m.visible = true;
        delete u.xrayHidden;
      }
    }
    slicedAt = level;
  };

  /** Which racks should be ghosted right now. */
  const wanted = (): Set<string> => {
    const out = new Set<string>();
    const layout = scene.current.layout;
    if (!layout) return out;
    const { selection, highlightId, all, level } = latest.current;
    const keep = new Set<string>();
    if (selection?.kind === 'rack') keep.add(selection.id);
    else if (selection?.kind === 'slot') keep.add(selection.ref.rackId);
    if (all) {
      if (highlightId) for (const s of slotsOfItem(layout, highlightId)) keep.add(s.rackId);
      for (const r of layout.racks) if (!keep.has(r.id)) out.add(r.id);
      return out;
    }
    if (!selection) return out;
    let target: THREE.Vector3 | null;
    if (selection.kind === 'slot') target = scene.slotWorld(selection.ref);
    else {
      const r = layout.racks.find((x) => x.id === selection.id);
      target = r ? new THREE.Vector3(r.x, Math.min(rackHeight(r), level !== null ? level * LEVEL_H : Infinity) / 2, r.z) : null;
    }
    if (!target) return out;
    const cam = scene.three.camera.position;
    const dist = cam.distanceTo(target);
    ray.set(cam, tmp.copy(target).sub(cam).normalize());
    const top = level !== null ? level * LEVEL_H : Infinity;
    for (const r of layout.racks) {
      if (keep.has(r.id)) continue;
      const f = footprint(r);
      box.min.set(f.minX, 0, f.minZ);
      box.max.set(f.maxX, Math.min(rackHeight(r), top), f.maxZ);
      if (ray.intersectBox(box, hitP) && cam.distanceTo(hitP) < dist - 0.3) out.add(r.id);
    }
    return out;
  };

  const redressAll = () => {
    for (const [id, fd] of fades) dress(id, fd);
  };

  return {
    frame(now: number) {
      const dt = Math.max(0, now - last);
      last = now;
      const want = wanted();
      for (const id of want)
        if (!fades.has(id)) {
          const fd: RackFade = { f: 0, mats: new Map() };
          fades.set(id, fd);
          dress(id, fd);
        }
      const step = scene.motionOk ? dt / FADE_MS : 1;
      for (const [id, fd] of fades) {
        const target = want.has(id) ? 1 : 0;
        if (fd.f === target) continue;
        fd.f = target > fd.f ? Math.min(1, fd.f + step) : Math.max(0, fd.f - step);
        if (fd.f === 0 && target === 0) {
          undress(id, fd);
          fades.delete(id);
        } else setOpacity(fd);
      }
      if (latest.current.level !== slicedAt) slice(latest.current.level);
    },
    afterBuild() {
      // Fresh meshes: their slots are visible again, so the slicer must run on them.
      slicedAt = null;
    },
    afterPaint() {
      redressAll();
      slice(latest.current.level);
    },
    dispose() {
      for (const [id, fd] of fades) undress(id, fd);
      fades.clear();
      slice(null);
    },
  };
}

export function useXray(ctx: LabCtx, on: boolean): LabOutput {
  const { scene, layout, selection, highlightId } = ctx;
  const [all, setAll] = useState(false);
  const [level, setLevel] = useState<number | null>(null);
  const maxLevel = useMemo(() => Math.max(0, ...(layout?.racks.map((r) => r.levels) ?? [])), [layout]);
  const shownLevel = level !== null && level <= maxLevel && maxLevel > 0 ? level : null;

  useSceneExt<XrayState>(scene, on, { selection, highlightId, all, level: shownLevel }, makeXray);

  // A fresh switch-on starts clean.
  useEffect(() => {
    if (!on) {
      setAll(false);
      setLevel(null);
    }
  }, [on]);

  if (!on || !scene || !layout || maxLevel === 0) return {};

  /** Order top to bottom: all, N … 1. */
  const order: (number | null)[] = [null, ...Array.from({ length: maxLevel }, (_, i) => maxLevel - i)];
  const move = (d: 1 | -1) => {
    const i = order.indexOf(shownLevel);
    const next = order[Math.min(order.length - 1, Math.max(0, i + d))];
    setLevel(next ?? null);
  };

  return {
    onKey(e) {
      if (e.ctrlKey || e.metaKey || e.altKey) return false;
      if (e.code === 'KeyX' || e.key === 'x' || e.key === 'X') {
        e.preventDefault();
        setAll((v) => !v);
        return true;
      }
      if (e.key === 'PageDown' || e.key === 'PageUp') {
        e.preventDefault();
        move(e.key === 'PageDown' ? 1 : -1);
        return true;
      }
      return false;
    },
    overlay: (
      <div
        dir="rtl"
        className="wh-float absolute top-1/2 left-[calc(var(--wh-end,0px)+12px)] z-10 flex w-14 max-md:hidden -translate-y-1/2 flex-col items-stretch gap-1 p-1"
        data-lab="xray"
      >
        <button
          type="button"
          aria-pressed={all}
          aria-label="שקוף הכל (X)"
          title="שקוף הכל — X"
          onClick={() => setAll((v) => !v)}
          className={cx(
            'inline-flex h-7 items-center justify-center gap-1 rounded-s text-[12px] font-medium transition-colors duration-150',
            all ? 'bg-ink text-on-accent' : 'text-ink-2 hover:bg-mist hover:text-ink',
          )}
        >
          שקוף
        </button>
        <div className="mx-1 h-px bg-line" aria-hidden />
        <div role="radiogroup" aria-label="הצג עד קומה" className="flex flex-col gap-0.5">
          {order.map((lv) => {
            const checked = shownLevel === lv;
            return (
              <button
                key={lv ?? 'all'}
                type="button"
                role="radio"
                aria-checked={checked}
                aria-label={lv === null ? 'כל הקומות' : `עד קומה ${lv}`}
                onClick={() => setLevel(lv)}
                className={cx(
                  'tnum inline-flex h-7 items-center justify-center rounded-s text-[12px] font-medium transition-colors duration-150',
                  checked ? 'bg-ink text-on-accent' : 'text-ink-2 hover:bg-mist hover:text-ink',
                )}
              >
                {lv === null ? 'הכל' : lv}
              </button>
            );
          })}
        </div>
        <div className="hidden flex-col items-center gap-0.5 pt-0.5 text-[11px] text-ink-3 md:flex" aria-hidden>
          <span className="inline-flex gap-0.5">
            <Kbd>X</Kbd>
          </span>
          <span className="whitespace-nowrap">PgUp/Dn</span>
        </div>
      </div>
    ),
  };
}
