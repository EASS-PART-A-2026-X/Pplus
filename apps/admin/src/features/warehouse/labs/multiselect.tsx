import {
  AlignCenterHorizontal,
  AlignCenterVertical,
  AlignEndHorizontal,
  AlignEndVertical,
  AlignHorizontalDistributeCenter,
  AlignStartHorizontal,
  AlignStartVertical,
  AlignVerticalDistributeCenter,
  X,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { IconButton } from '@/components/ui';
import { BAY_W, LEVEL_H, RACK_D, SNAP, type Layout, type Rack } from '../model';
import { SCENE_COLORS, type Selection, type WarehouseScene } from '../scene';
import { alignRacks, distributeRacks, dragRacks, moveRacks, removeRacks, rotateRacks, type AlignEdge } from '../tools';
import type { LabCtx, LabOutput } from './registry';
import { useSceneExt } from './use-scene-ext';

/*
 * Lab "multiselect": several racks at once, like selecting units in a strategy game.
 * Edit mode only. Shift+drag on the floor draws a selection box, Shift+click toggles a rack,
 * Ctrl+A takes every rack, Escape lets go. The group moves, rotates, aligns and is deleted as one;
 * dragging any selected rack carries the others along (the core drags the lead, we follow it).
 */

interface Live {
  sel: string[];
  layout: Layout | null;
  editing: boolean;
  selection: Selection;
  commit: (ids: string[]) => void;
}

const rackHeight = (r: Rack) => (r.kind === 'rack' ? r.levels * LEVEL_H + 0.15 : r.levels * 1.05);

function makeExt(scene: WarehouseScene, latest: { current: Live }, box: { current: HTMLDivElement | null }) {
  const outlines = new THREE.Group();
  outlines.name = 'lab-multiselect';
  scene.three.scene.add(outlines);
  const mat = new THREE.LineBasicMaterial({ color: SCENE_COLORS.focus, depthTest: false, transparent: true, opacity: 0.95 });
  const holders = new Map<string, THREE.Object3D>();
  let builtFor: string[] | null = null;
  let builtLayout: Layout | null = null;
  let dirty = true;

  // Box select, in stage pixels.
  let boxStart: { x: number; y: number } | null = null;
  let boxEnd: { x: number; y: number } | null = null;
  let claimed = false; // a consumed press (toggle or box) waits for its release

  // Group drag: where every selected rack started, and the lead the core is dragging.
  let drag: { lead: string; start: Map<string, { x: number; z: number }> } | null = null;
  let resetAt: { at: number; start: Map<string, { x: number; z: number }> } | null = null;

  const clear = () => {
    for (const h of holders.values()) {
      h.traverse((o) => {
        if (o instanceof THREE.LineSegments) o.geometry.dispose();
      });
    }
    holders.clear();
    outlines.clear();
  };

  const rebuild = () => {
    clear();
    const { sel, layout } = latest.current;
    builtFor = sel;
    builtLayout = layout;
    dirty = false;
    if (!layout || sel.length < 1) return;
    const ids = new Set(sel);
    for (const r of layout.racks) {
      if (!ids.has(r.id)) continue;
      const len = r.bays * BAY_W;
      const H = rackHeight(r);
      const holder = new THREE.Object3D();
      const lines = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(len + 0.24, H + 0.2, RACK_D + 0.24)), mat);
      lines.position.y = (H + 0.2) / 2;
      lines.renderOrder = 12;
      holder.add(lines);
      holders.set(r.id, holder);
      outlines.add(holder);
    }
  };

  const local = (e: PointerEvent) => {
    const rect = scene.three.host.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  };

  const paintBox = () => {
    const el = box.current;
    if (!el) return;
    if (!boxStart || !boxEnd) {
      el.hidden = true;
      return;
    }
    el.hidden = false;
    el.style.left = `${Math.min(boxStart.x, boxEnd.x)}px`;
    el.style.top = `${Math.min(boxStart.y, boxEnd.y)}px`;
    el.style.width = `${Math.abs(boxEnd.x - boxStart.x)}px`;
    el.style.height = `${Math.abs(boxEnd.y - boxStart.y)}px`;
  };

  const restore = (start: Map<string, { x: number; z: number }>) => {
    for (const [id, p] of start) {
      const g = scene.rackObject(id);
      if (g) g.position.set(p.x, 0, p.z);
    }
  };

  return {
    afterBuild() {
      dirty = true;
      resetAt = null; // fresh rack groups already stand where the layout says
    },
    frame(now: number) {
      const live = latest.current;
      if (dirty || builtFor !== live.sel || builtLayout !== live.layout) rebuild();
      if (resetAt && now >= resetAt.at) {
        restore(resetAt.start);
        resetAt = null;
      }
      if (drag) {
        const lg = scene.rackObject(drag.lead);
        const ls = drag.start.get(drag.lead);
        if (lg && ls) {
          const dx = lg.position.x - ls.x;
          const dz = lg.position.z - ls.z;
          for (const [id, p] of drag.start) {
            if (id === drag.lead) continue;
            scene.rackObject(id)?.position.set(p.x + dx, 0, p.z + dz);
          }
        }
      }
      // Outlines follow their rack groups (which move during a drag).
      for (const [id, h] of holders) {
        const g = scene.rackObject(id);
        if (!g) continue;
        h.position.copy(g.position);
        h.rotation.copy(g.rotation);
      }
    },
    dragGroup(leadId: string) {
      const { sel } = latest.current;
      return sel.length >= 2 && sel.includes(leadId) ? sel : undefined;
    },
    dragMove(rack: Rack) {
      if (drag) return;
      const { sel, layout } = latest.current;
      if (!layout || sel.length < 2 || !sel.includes(rack.id)) return;
      const ids = new Set(sel);
      drag = { lead: rack.id, start: new Map(layout.racks.filter((r) => ids.has(r.id)).map((r) => [r.id, { x: r.x, z: r.z }])) };
    },
    dragEnd() {
      if (!drag) return;
      // The page applies (or refuses) the move after this; if no rebuild follows, put the followers back.
      resetAt = { at: performance.now() + 120, start: drag.start };
      drag = null;
    },
    pointerDown(e: PointerEvent, pick: { rackId: string | null }) {
      const live = latest.current;
      if (!live.editing || !live.layout || !e.shiftKey) return false;
      claimed = true;
      if (pick.rackId) {
        const id = pick.rackId;
        let next: string[];
        if (live.sel.includes(id)) next = live.sel.filter((x) => x !== id);
        else if (live.sel.length === 0 && live.selection?.kind === 'rack' && live.selection.id !== id) next = [live.selection.id, id];
        else next = [...live.sel, id];
        live.commit(next);
        return true;
      }
      boxStart = local(e);
      boxEnd = boxStart;
      paintBox();
      return true;
    },
    pointerMove(e: PointerEvent) {
      if (!boxStart) return false;
      boxEnd = local(e);
      paintBox();
      return true;
    },
    pointerUp(e: PointerEvent) {
      if (!claimed) return false;
      claimed = false;
      if (boxStart) {
        const end = local(e);
        const a = boxStart;
        boxStart = boxEnd = null;
        paintBox();
        const live = latest.current;
        if (live.layout && Math.hypot(end.x - a.x, end.y - a.y) > 5) {
          const [x0, x1] = [Math.min(a.x, end.x), Math.max(a.x, end.x)];
          const [y0, y1] = [Math.min(a.y, end.y), Math.max(a.y, end.y)];
          const hit = live.layout.racks
            .filter((r) => {
              const p = scene.toScreen(new THREE.Vector3(r.x, rackHeight(r) / 2, r.z));
              return !p.behind && p.x >= x0 && p.x <= x1 && p.y >= y0 && p.y <= y1;
            })
            .map((r) => r.id);
          // Shift adds to the group, as in a strategy game.
          if (hit.length) live.commit([...live.sel, ...hit.filter((id) => !live.sel.includes(id))]);
        }
      }
      return true;
    },
    dispose() {
      clear();
      mat.dispose();
      scene.three.scene.remove(outlines);
      if (drag) restore(drag.start);
      drag = null;
      boxStart = boxEnd = null;
      paintBox();
    },
  };
}

export function useMultiselect(ctx: LabCtx, on: boolean): LabOutput {
  const [sel, setSel] = useState<string[]>([]);
  const active = on && ctx.editing;
  const box = useRef<HTMLDivElement | null>(null);
  const { layout, selection, setSelection, apply } = ctx;

  const commit = (ids: string[]) => {
    setSel(ids);
    if (ids.length) setSelection({ kind: 'rack', id: ids[0]! });
  };

  useSceneExt<Live>(ctx.scene, active, { sel, layout, editing: ctx.editing, selection, commit }, (scene, latest) =>
    makeExt(scene, latest, box),
  );

  // Leaving edit mode or switching the lab off lets go of the group.
  useEffect(() => {
    if (!active) setSel((s) => (s.length ? [] : s));
  }, [active]);

  // Racks that no longer exist drop out (undo, delete).
  useEffect(() => {
    if (!layout) return;
    setSel((s) => {
      const next = s.filter((id) => layout.racks.some((r) => r.id === id));
      return next.length === s.length ? s : next;
    });
  }, [layout]);

  // A plain click elsewhere (another rack, a slot, the floor) ends the group.
  useEffect(() => {
    if (!sel.length) return;
    if (selection?.kind === 'rack' && sel.includes(selection.id)) return;
    setSel([]);
  }, [selection, sel]);

  if (!active) return {};

  const ids = sel;
  const many = ids.length >= 2;

  const onKey: LabOutput['onKey'] = (e) => {
    if (!layout) return false;
    const mod = e.ctrlKey || e.metaKey;
    if (mod && !e.altKey && e.key.toLowerCase() === 'a') {
      e.preventDefault();
      commit(layout.racks.map((r) => r.id));
      return true;
    }
    if (e.key === 'Escape') {
      if (!ids.length) return false;
      setSel([]);
      return true;
    }
    if (!many || mod || e.altKey) return false;
    const step: Record<string, [number, number]> = {
      ArrowLeft: [-SNAP, 0],
      ArrowRight: [SNAP, 0],
      ArrowUp: [0, -SNAP],
      ArrowDown: [0, SNAP],
    };
    const d = step[e.key];
    if (d) {
      e.preventDefault();
      apply(moveRacks(layout, ids, d[0], d[1]));
      return true;
    }
    if (e.key.toLowerCase() === 'r') {
      apply(rotateRacks(layout, ids));
      return true;
    }
    if (e.key === 'Delete') {
      if (apply(removeRacks(layout, ids))) {
        setSel([]);
        setSelection(null);
      }
      return true;
    }
    return false;
  };

  const inSet = (id: string) => many && ids.includes(id);
  const dragValidate: LabOutput['dragValidate'] = (id, x, z) => {
    if (!inSet(id) || !layout) return undefined;
    const r = dragRacks(layout, ids, id, x, z);
    return r.ok ? null : r.reason;
  };
  const dragEnd: LabOutput['dragEnd'] = (id, x, z) => {
    if (!inSet(id) || !layout) return false;
    apply(dragRacks(layout, ids, id, x, z));
    return true;
  };

  const align = (edge: AlignEdge) => layout && apply(alignRacks(layout, ids, edge));
  const spread = (axis: 'x' | 'z') => layout && apply(distributeRacks(layout, ids, axis));

  // The camera looks from +z: screen-left is −x, screen-top is −z.
  const editToolbar = many ? (
    <div
      role="group"
      aria-label="פעולות על המדפים שנבחרו"
      className="flex h-10 items-center gap-0.5 rounded-s border border-control bg-paper ps-3 pe-0.5"
    >
      <span className="me-1.5 text-[13px] font-medium whitespace-nowrap text-ink">
        <span className="tnum">{ids.length}</span> מדפים נבחרו
      </span>
      <IconButton size="s" label="יישר לימין" onClick={() => align('maxX')}>
        <AlignEndVertical className="size-4" aria-hidden />
      </IconButton>
      <IconButton size="s" label="יישר לשמאל" onClick={() => align('minX')}>
        <AlignStartVertical className="size-4" aria-hidden />
      </IconButton>
      <IconButton size="s" label="יישר לקצה העליון" onClick={() => align('minZ')}>
        <AlignStartHorizontal className="size-4" aria-hidden />
      </IconButton>
      <IconButton size="s" label="יישר לקצה התחתון" onClick={() => align('maxZ')}>
        <AlignEndHorizontal className="size-4" aria-hidden />
      </IconButton>
      <IconButton size="s" label="יישר למרכז אופקית" onClick={() => align('cx')}>
        <AlignCenterVertical className="size-4" aria-hidden />
      </IconButton>
      <IconButton size="s" label="יישר למרכז אנכית" onClick={() => align('cz')}>
        <AlignCenterHorizontal className="size-4" aria-hidden />
      </IconButton>
      <IconButton size="s" label="פזר במרווחים שווים לרוחב" disabled={ids.length < 3} className="disabled:opacity-40" onClick={() => spread('x')}>
        <AlignHorizontalDistributeCenter className="size-4" aria-hidden />
      </IconButton>
      <IconButton size="s" label="פזר במרווחים שווים לעומק" disabled={ids.length < 3} className="disabled:opacity-40" onClick={() => spread('z')}>
        <AlignVerticalDistributeCenter className="size-4" aria-hidden />
      </IconButton>
      <IconButton size="s" label="נקה בחירה מרובה" onClick={() => setSel([])}>
        <X className="size-4" aria-hidden />
      </IconButton>
    </div>
  ) : undefined;

  const overlay = (
    <div
      ref={box}
      hidden
      aria-hidden
      className="pointer-events-none absolute z-20"
      style={{
        border: '1px solid var(--color-focus)',
        background: 'color-mix(in srgb, var(--color-focus) 10%, transparent)',
        borderRadius: 2,
      }}
    />
  );

  return { onKey, editToolbar, overlay, dragValidate, dragEnd };
}
