import * as THREE from 'three';
import { BAY_W, LEVEL_H, RACK_D, parseSlotKey, type Layout, type SlotRef } from '../model';
import { SCENE_COLORS, type SceneExt, type WarehouseScene } from '../scene';

/*
 * Cell multi-select on the map. The cells chosen in the side panel's front view (`picked`, slot
 * keys) are outlined on the map, and Ctrl/Cmd+click on a cell there adds or removes it, so the two
 * stay one selection. Shift+click keeps choosing whole racks (labs/multiselect.tsx).
 */

export interface CellsLive {
  picked: ReadonlySet<string>;
  layout: Layout | null;
  editing: boolean;
  /** Ctrl+click: add or remove one cell. */
  toggle: (ref: SlotRef) => void;
}

export function makeCellsExt(scene: WarehouseScene, latest: { current: CellsLive }): SceneExt {
  const mat = new THREE.LineBasicMaterial({ color: SCENE_COLORS.focus, depthTest: false, transparent: true, opacity: 0.95 });
  const geos = new Map<number, THREE.EdgesGeometry>();
  let lines: THREE.LineSegments[] = [];
  let builtFor: ReadonlySet<string> | null = null;
  let builtLayout: Layout | null = null;
  let dirty = true;
  let claimed = false; // a consumed press waits for its release

  const geoFor = (cellH: number) => {
    let g = geos.get(cellH);
    if (!g) {
      g = new THREE.EdgesGeometry(new THREE.BoxGeometry(BAY_W - 0.04, cellH + 0.04, RACK_D + 0.04));
      geos.set(cellH, g);
    }
    return g;
  };

  const clear = () => {
    for (const l of lines) l.parent?.remove(l);
    lines = [];
  };

  const rebuild = () => {
    clear();
    const { picked, layout } = latest.current;
    builtFor = picked;
    builtLayout = layout;
    dirty = false;
    if (!layout) return;
    for (const key of picked) {
      const ref = parseSlotKey(key);
      const m = ref && scene.slotObject(ref);
      const rack = ref && layout.racks.find((r) => r.id === ref.rackId);
      if (!m || !m.parent || !rack) continue;
      const cellH = rack.kind === 'floor' ? 1.0 : LEVEL_H - 0.16;
      const l = new THREE.LineSegments(geoFor(cellH), mat);
      // In the rack's own frame, so it follows the rack when it moves or turns.
      l.position.set(m.position.x, m.userData.baseY + cellH / 2 + 0.04, 0);
      l.renderOrder = 13;
      m.parent.add(l);
      lines.push(l);
    }
  };

  return {
    afterBuild() {
      lines = []; // the rack groups they hung on are gone
      dirty = true;
    },
    frame() {
      const live = latest.current;
      if (dirty || builtFor !== live.picked || builtLayout !== live.layout) rebuild();
    },
    pointerDown(e, pick) {
      const live = latest.current;
      if (!(e.ctrlKey || e.metaKey) || e.shiftKey || !pick.ref || live.editing) return false;
      claimed = true;
      live.toggle(pick.ref);
      return true;
    },
    pointerUp() {
      if (!claimed) return false;
      claimed = false;
      return true;
    },
    dispose() {
      clear();
      for (const g of geos.values()) g.dispose();
      mat.dispose();
    },
  };
}
