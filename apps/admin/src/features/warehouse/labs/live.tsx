import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { qk } from '@/api/hooks';
import { fmtSigned, unitName } from '@/lib/format';
import { BAY_W, LEVEL_H, RACK_D, slotKey, slotsOfItem, type Item, type Layout, type StockMap } from '../model';
import { SCENE_COLORS, type WarehouseScene } from '../scene';
import type { LabCtx, LabOutput } from './registry';
import { useSceneExt } from './use-scene-ext';
import './live.css';

/*
 * Lab "live": the map reacts. A changed on-hand floats up from its slot as "+40" / "−12" and the
 * slot pulses; the selection breathes; a rack that was moved settles onto the floor. Stock is kept
 * fresh by refetching every 20 s while the tab is visible (and on coming back to it).
 */

const REFRESH_MS = 20_000;
const FLOAT_MS = 1600;
const RISE = 1.2;
const PULSE_MS = 900;
const SETTLE_MS = 280;
const SETTLE_FROM = 0.25;

interface Delta {
  itemId: string;
  delta: number;
}

interface State {
  layout: Layout | null;
  stock: StockMap;
  itemById: Map<string, Item>;
}

type Label = ReturnType<WarehouseScene['makeLabel']>;

/** The slot a change shows on: the item's first stocked slot, else its first assigned one. */
function slotFor(layout: Layout, stock: StockMap, itemId: string) {
  const slots = slotsOfItem(layout, itemId);
  return slots.find((s) => stock[slotKey(s)]) ?? slots[0];
}

function makeExt(scene: WarehouseScene, latest: { current: State }, queue: { current: Delta[] }) {
  const root = scene.three.scene;
  const motion = scene.motionOk;

  /* floating numbers */
  const floats: { label: Label; y0: number; t0: number }[] = [];
  /* slot pulses: base scale is captured right after a paint, so a repaint never compounds */
  const pulses = new Map<THREE.Object3D, { t0: number; base: THREE.Vector3 }>();
  /* settle */
  let lastRacks: Map<string, string> | null = null;
  const settling = new Map<string, number>();

  /* selection glow */
  const glowGeo = new THREE.BoxGeometry(1, 1, 1);
  const glowMat = new THREE.MeshBasicMaterial({ color: SCENE_COLORS.focus, transparent: true, opacity: 0, depthWrite: false, side: THREE.BackSide });
  const edgeGeo = new THREE.EdgesGeometry(glowGeo);
  const edgeMat = new THREE.LineBasicMaterial({ color: SCENE_COLORS.focus, transparent: true, opacity: 0, depthWrite: false });
  const glow = new THREE.Mesh(glowGeo, glowMat);
  glow.add(new THREE.LineSegments(edgeGeo, edgeMat));
  glow.renderOrder = 9;
  glow.visible = false;
  root.add(glow);

  const spawn = (d: Delta, now: number) => {
    const { layout, stock, itemById } = latest.current;
    if (!layout) return;
    const ref = slotFor(layout, stock, d.itemId);
    const mesh = ref && scene.slotObject(ref);
    if (!ref || !mesh) return;
    const item = itemById.get(d.itemId);
    const pos = mesh.getWorldPosition(new THREE.Vector3());
    pos.y += mesh.scale.y / 2 + 0.35;
    const unit = item ? ` ${unitName(item.unit, Math.abs(d.delta), true)}` : '';
    const label = scene.makeLabel(
      `wh-delta ${d.delta > 0 ? 'is-up' : 'is-down'}${motion ? '' : ' is-still'}`,
      `<span>${fmtSigned(d.delta)}${unit}</span>`,
      pos,
    );
    label.element.setAttribute('aria-hidden', 'true');
    root.add(label);
    floats.push({ label, y0: pos.y, t0: now });
    if (motion) {
      const prev = pulses.get(mesh);
      pulses.set(mesh, { t0: now, base: prev ? prev.base : mesh.scale.clone() });
    }
  };

  const restorePulses = () => {
    for (const [m, p] of pulses) m.scale.copy(p.base);
    pulses.clear();
  };

  const fitGlow = () => {
    const { selection, layout } = scene.current;
    if (!motion || !selection || !layout) return false;
    const rackId = selection.kind === 'slot' ? selection.ref.rackId : selection.id;
    const rack = layout.racks.find((r) => r.id === rackId);
    const g = scene.rackObject(rackId);
    if (!rack || !g) return false;
    const local = new THREE.Vector3();
    const size = new THREE.Vector3();
    if (selection.kind === 'slot') {
      const m = scene.slotObject(selection.ref);
      if (!m) return false;
      const baseY = (m.userData as { baseY?: number }).baseY ?? 0;
      const cellH = rack.kind === 'floor' ? 1.0 : LEVEL_H - 0.16;
      local.set(m.position.x, baseY + cellH / 2 + 0.04, 0);
      size.set(BAY_W - 0.1, cellH, RACK_D).addScalar(0.18);
    } else {
      const H = rack.kind === 'rack' ? rack.levels * LEVEL_H + 0.15 : rack.levels * 1.05;
      local.set(0, H / 2, 0);
      size.set(rack.bays * BAY_W + 0.1, H + 0.1, RACK_D + 0.1).addScalar(0.22);
    }
    g.updateWorldMatrix(true, false);
    glow.position.copy(g.localToWorld(local));
    glow.quaternion.copy(g.getWorldQuaternion(new THREE.Quaternion()));
    glow.scale.copy(size);
    return true;
  };

  return {
    afterBuild() {
      const layout = scene.current.layout;
      if (!layout) return;
      const now = new Map(layout.racks.map((r) => [r.id, `${r.x}|${r.z}|${r.rot}`]));
      // Rebuilt steel replaces every mesh: pulses on old meshes are moot.
      pulses.clear();
      if (lastRacks && motion) {
        const t = performance.now();
        for (const [id, sig] of now) {
          const before = lastRacks.get(id);
          if (before !== undefined && before !== sig) settling.set(id, t);
        }
      }
      lastRacks = now;
    },
    afterPaint() {
      // The core just reset every slot's scale: take the new size as the base of any live pulse.
      for (const p of pulses.entries()) p[1].base = p[0].scale.clone();
    },
    frame(now: number) {
      for (const d of queue.current.splice(0)) spawn(d, now);

      for (let i = floats.length - 1; i >= 0; i--) {
        const f = floats[i]!;
        const t = (now - f.t0) / FLOAT_MS;
        if (t >= 1) {
          root.remove(f.label);
          f.label.element.remove();
          floats.splice(i, 1);
          continue;
        }
        if (motion) f.label.position.y = f.y0 + RISE * (1 - (1 - t) ** 3);
      }

      for (const [m, p] of pulses) {
        const t = (now - p.t0) / PULSE_MS;
        if (t >= 1) {
          m.scale.copy(p.base);
          pulses.delete(m);
          continue;
        }
        const k = 1 + 0.22 * Math.sin(t * Math.PI * 3) * (1 - t) ** 2;
        m.scale.set(p.base.x * k, p.base.y * k, p.base.z * k);
      }

      for (const [id, t0] of settling) {
        const g = scene.rackObject(id);
        const t = (now - t0) / SETTLE_MS;
        if (!g || t >= 1) {
          if (g) g.position.y = 0;
          settling.delete(id);
          continue;
        }
        // Fall (accelerating) for 70% of the time, then one small bounce.
        g.position.y = t < 0.7 ? SETTLE_FROM * (1 - (t / 0.7) ** 2) : 0.035 * Math.sin(((t - 0.7) / 0.3) * Math.PI);
      }

      glow.visible = fitGlow();
      if (glow.visible) {
        const s = 0.5 + 0.5 * Math.sin((now / 1000) * Math.PI * 1.4);
        glowMat.opacity = 0.05 + 0.1 * s;
        edgeMat.opacity = 0.25 + 0.45 * s;
      }
    },
    dispose() {
      for (const f of floats) {
        root.remove(f.label);
        f.label.element.remove();
      }
      floats.length = 0;
      restorePulses();
      for (const id of settling.keys()) {
        const g = scene.rackObject(id);
        if (g) g.position.y = 0;
      }
      settling.clear();
      root.remove(glow);
      glow.clear();
      glowGeo.dispose();
      edgeGeo.dispose();
      glowMat.dispose();
      edgeMat.dispose();
    },
  };
}

export function useLive(ctx: LabCtx, on: boolean): LabOutput {
  const qc = useQueryClient();
  const [said, setSaid] = useState('');
  const queue = useRef<Delta[]>([]);
  const prev = useRef<Map<string, number> | null>(null);

  useSceneExt<State>(ctx.scene, on, { layout: ctx.layout, stock: ctx.stock, itemById: ctx.itemById }, (scene, latest) =>
    makeExt(scene, latest, queue),
  );

  // Diff on-hand between renders. The first load (and any item seen for the first time) is not a change.
  const { items } = ctx;
  useEffect(() => {
    if (!on) {
      prev.current = null;
      queue.current = [];
      return;
    }
    if (!items.length) return;
    const cur = new Map(items.map((i) => [i.id, i.onHand]));
    const before = prev.current;
    prev.current = cur;
    if (!before) return;
    const deltas: Delta[] = [];
    for (const it of items) {
      const was = before.get(it.id);
      if (was === undefined) continue;
      const delta = Math.round((it.onHand - was) * 1000) / 1000;
      if (delta !== 0) deltas.push({ itemId: it.id, delta });
    }
    if (!deltas.length) return;
    queue.current.push(...deltas);
    const byId = new Map(items.map((i) => [i.id, i]));
    setSaid(
      deltas
        .map((d) => {
          const it = byId.get(d.itemId);
          return `${it?.name ?? 'מוצר'}: ${fmtSigned(d.delta)}${it ? ` ${unitName(it.unit, Math.abs(d.delta))}` : ''}`;
        })
        .join('. '),
    );
  }, [on, items]);

  useEffect(() => {
    if (!on) setSaid('');
  }, [on]);

  // Fresh stock while the map is open: every 20 s when visible, and right away on coming back.
  useEffect(() => {
    if (!on) return;
    const refresh = () => {
      if (document.visibilityState === 'visible') void qc.invalidateQueries({ queryKey: qk.items });
    };
    const timer = window.setInterval(refresh, REFRESH_MS);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [on, qc]);

  if (!on) return {};
  return {
    overlay: (
      <div className="sr-only" aria-live="polite" aria-atomic="true" data-lab="live">
        {said}
      </div>
    ),
  };
}
