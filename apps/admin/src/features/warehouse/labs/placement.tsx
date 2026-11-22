import { useEffect, useState } from 'react';
import * as THREE from 'three';
import { footprint, type Layout, type Rack } from '../model';
import type { SceneExt, WarehouseScene } from '../scene';
import { AISLE_MIN, aisleGaps, aisleWarning, magnet, type Guide } from '../tools';
import type { LabCtx, LabOutput } from './registry';
import { useSceneExt } from './use-scene-ext';

/*
 * Lab "placement": build-ghost aids while dragging a rack in edit mode.
 *   - Magnet: edges and centre lines snap onto neighbouring racks' lines (tools.magnet), with
 *     dashed focus-blue guide lines on the floor for each line it snapped to.
 *   - Aisle bands: a strip in front of each long face, as deep as the clear floor there (capped at
 *     AISLE_MIN) — green when a forklift fits, amber when it does not.
 *   - dragNote: the aisle warning for the spot under the pointer, shown in the drag status.
 * Everything is cleared when the drag ends and disposed when the lab or edit mode goes off.
 */

const FOCUS = 0x1f5eff;
const OK = 0x0f6e56;
const TIGHT = 0xb9770e;
const GUIDE_Y = 0.035;
const BAND_Y = 0.02;

interface State {
  layout: Layout | null;
  setNote: (n: string | null) => void;
}

/** The floor strips in front of a rack's two long faces, as world-space boxes. */
function aisleBands(layout: Layout, rack: Rack) {
  const fp = footprint(rack);
  const gaps = aisleGaps(layout, rack);
  const out: { minX: number; maxX: number; minZ: number; maxZ: number; ok: boolean }[] = [];
  for (const face of ['front', 'back'] as const) {
    const gap = gaps[face];
    const depth = Math.min(gap, AISLE_MIN);
    if (depth <= 0.01) continue;
    const ok = gap >= AISLE_MIN;
    if (rack.rot === 0) {
      const [minZ, maxZ] = face === 'front' ? [fp.maxZ, fp.maxZ + depth] : [fp.minZ - depth, fp.minZ];
      out.push({ minX: fp.minX, maxX: fp.maxX, minZ, maxZ, ok });
    } else {
      const [minX, maxX] = face === 'front' ? [fp.maxX, fp.maxX + depth] : [fp.minX - depth, fp.minX];
      out.push({ minX, maxX, minZ: fp.minZ, maxZ: fp.maxZ, ok });
    }
  }
  return out;
}

function makeExt(scene: WarehouseScene, latest: { current: State }): SceneExt {
  const root = new THREE.Group();
  root.name = 'lab-placement';
  scene.three.scene.add(root);

  const plane = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
  const guideMat = new THREE.LineDashedMaterial({
    color: FOCUS,
    dashSize: 0.3,
    gapSize: 0.18,
    transparent: true,
    opacity: 0.95,
    depthTest: false,
  });
  const bandMat = (color: number) =>
    new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.2, depthWrite: false, side: THREE.DoubleSide });
  const okMat = bandMat(OK);
  const tightMat = bandMat(TIGHT);
  const edgeMat = (color: number) => new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.7, depthWrite: false });
  const okEdge = edgeMat(OK);
  const tightEdge = edgeMat(TIGHT);

  let lastKey = '';
  let lastNote: string | null = null;

  const clear = () => {
    for (const o of [...root.children]) {
      root.remove(o);
      // Only per-draw geometries are owned by children; the band plane and materials are shared.
      if ((o instanceof THREE.Line || o instanceof THREE.LineSegments) && o.geometry !== plane) o.geometry.dispose();
    }
    lastKey = '';
  };

  const note = (n: string | null) => {
    if (n === lastNote) return;
    lastNote = n;
    latest.current.setNote(n);
  };

  const drawGuide = (g: Guide) => {
    const pts =
      g.axis === 'x'
        ? [new THREE.Vector3(g.at, GUIDE_Y, g.from), new THREE.Vector3(g.at, GUIDE_Y, g.to)]
        : [new THREE.Vector3(g.from, GUIDE_Y, g.at), new THREE.Vector3(g.to, GUIDE_Y, g.at)];
    const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), guideMat);
    line.computeLineDistances();
    line.renderOrder = 12;
    root.add(line);
  };

  const drawBand = (b: ReturnType<typeof aisleBands>[number]) => {
    const w = b.maxX - b.minX;
    const d = b.maxZ - b.minZ;
    const m = new THREE.Mesh(plane, b.ok ? okMat : tightMat);
    m.position.set((b.minX + b.maxX) / 2, BAND_Y, (b.minZ + b.maxZ) / 2);
    m.scale.set(w, 1, d);
    m.renderOrder = 2;
    root.add(m);
    const y = BAND_Y + 0.002;
    const pts = [
      [b.minX, b.minZ],
      [b.maxX, b.minZ],
      [b.maxX, b.maxZ],
      [b.minX, b.maxZ],
      [b.minX, b.minZ],
    ].map(([x, z]) => new THREE.Vector3(x, y, z));
    root.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), b.ok ? okEdge : tightEdge));
  };

  return {
    dragMove(rack, x, z) {
      const layout = latest.current.layout ?? scene.current.layout;
      if (!layout || !scene.current.editing) return;
      // Racks moving with this one (a group drag) are not magnet targets.
      const m = magnet(layout, rack, x, z, new Set(scene.dragging));
      const key = `${rack.id}|${m.x}|${m.z}|${rack.rot}|${rack.bays}`;
      if (key !== lastKey) {
        clear();
        lastKey = key;
        const placed: Rack = { ...rack, x: m.x, z: m.z };
        for (const g of m.guides) drawGuide(g);
        for (const b of aisleBands(layout, placed)) drawBand(b);
        note(aisleWarning(layout, placed));
      }
      return { x: m.x, z: m.z };
    },
    dragEnd() {
      clear();
      note(null);
    },
    dispose() {
      clear();
      scene.three.scene.remove(root);
      plane.dispose();
      for (const mat of [guideMat, okMat, tightMat, okEdge, tightEdge]) mat.dispose();
      note(null);
    },
  };
}

/** Lab "placement": alignment magnet, guide lines and aisle bands while dragging a rack. */
export function usePlacement(ctx: LabCtx, on: boolean): LabOutput {
  const active = on && ctx.editing;
  const [note, setNote] = useState<string | null>(null);
  useSceneExt<State>(ctx.scene, active, { layout: ctx.layout, setNote }, makeExt);
  useEffect(() => {
    if (!active) setNote(null);
  }, [active]);
  return active ? { dragNote: note } : {};
}
