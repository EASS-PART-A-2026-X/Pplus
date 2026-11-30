import * as THREE from 'three';
import { getTheme, onThemeChange } from '@/lib/theme';
import type { SlotRef } from '../warehouse/model';
import type { SceneExt, WarehouseScene } from '../warehouse/scene';
import { BX0, TruckModel, disposeTruckKit, truckKit, type TruckKit, type TruckSpec } from './truck-model';

/*
 * The "loading" extension of the warehouse map: shipment trucks parked at the ramps (docks), and
 * the one camera flying from the overview into a truck and back. It owns the trucks' 3D models,
 * their tags, the empty-ramp markers and the slot pulses; the page owns the data and the panels
 * and hears about taps through `LoadingCallbacks`.
 *
 * Trucks are modelled along their own x (cab at -x, doors at +x) and turned a quarter so the doors
 * face the building. A truck whose dock is null, unknown or already taken waits in the staging
 * lane in front of the building.
 */

export type DockTruck = TruckSpec & {
  /** The ramp the truck is backed onto; null (or a dock the layout does not have) parks it in the staging lane. */
  dockId: string | null;
  documentId: string;
  /** May this truck take drops (an open draft)? */
  editable: boolean;
  /** Belongs to the shipment being worked on. Trucks that are not `mine` are shown muted, tagged with a lock, and never take drops. */
  mine: boolean;
  /** Tag text above the truck, e.g. `D2 · 7/10 משטחים`. */
  badge: string;
  /** More pallets than floor spots: the tag turns to the warning colour, like the red chip in the shipments list. */
  over?: boolean;
};

export interface Point {
  x: number;
  y: number;
}

export interface LoadingCallbacks {
  onTruckTap(vehicleId: string): void;
  /** `screen` is relative to the canvas. */
  onEmptyDockTap(dockId: string, screen: Point): void;
  onPalletTap(vehicleId: string, itemId: string, screen: Point): void;
  onHoverPallet(vehicleId: string | null, itemId: string | null): void;
}

export type LoadingView = 'load' | 'inside' | 'top';

export interface LoadingExt extends SceneExt {
  setTrucks(list: DockTruck[]): void;
  /** Flies (≈1200 ms) into the truck: raised ¾ view of the cargo box and the last aisle before the dock. */
  enter(vehicleId: string, opts?: { instant?: boolean }): void;
  /** Flies back to the overview (`scene.home()`), clears the focus and the pulses. */
  leave(opts?: { instant?: boolean }): void;
  inside(): string | null;
  /** True while a pulse, a glance or a truck's drive is animating. */
  readonly busy: boolean;
  setView(v: LoadingView): void;
  /** Dims every rack not in the set (null: no focus). */
  setFocusRacks(rackIds: Set<string> | null): void;
  /**
   * Pulses these shelf slots. Those outside the view come back with the direction of the screen
   * edge to point at: radians from the centre of the stage, 0 = right, π/2 = down.
   */
  pulseSlots(refs: SlotRef[]): { offscreen: { ref: SlotRef; angle: number }[] };
  /** Flies to the slot while held; `null` flies back to where the camera was. */
  glance(ref: SlotRef | null): void;
  truckAt(vehicleId: string): TruckModel | undefined;
  /** The vehicle (and only an editable one of this shipment) a drop at this client point would land on. */
  dropTargetAt(clientX: number, clientY: number): string | null;
  /** The door of a dock on the front wall. A dock the layout does not have answers the middle of the front wall. */
  dockWorld(dockId: string): THREE.Vector3;
  /** The trucks backed onto a dock right now: dock id to truck. */
  parked(): Map<string, TruckModel>;
  /**
   * Opens a truck's curtain side while forklifts load it from there (`false` lets go). Counted, so it
   * stays open until every holder lets go; then it draws shut again (unless the camera is inside).
   */
  holdCurtain(vehicleId: string, open: boolean): void;
}

/** How long the curtain takes to open or close for the forklifts. */
const CURTAIN_MS = 450;
/** How far the rear of a parked truck stands in front of the wall. */
const REAR_GAP = 0.55;
const STAGING_Z = 18;
const STAGING_STEP = 4.2;
const BAY_WIDTH = 2.8;
const BAY_LENGTH = 8;
/** Metres the truck's tag sits out from the truck's middle, away from the wall, so it clears the ramp names painted there. */
const TAG_OFFSET_Z = 3;
/** The stretch of aisle inside the door the loading camera keeps in frame. */
const AISLE = 8;
const FLY_MS = 1200;
const VIEW_MS = 700;
const GLANCE_MS = 650;
const CAB = 3.85;
const TAP_SLOP = 5;

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

const LOCK =
  '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg>';

function tagHtml(t: Pick<DockTruck, 'badge' | 'mine' | 'over'>) {
  const base = 'display:inline-flex;align-items:center;gap:5px;padding:2px 9px;border-radius:999px;font:500 12px var(--font-sans);white-space:nowrap;user-select:none;pointer-events:none;direction:rtl;';
  const look = t.mine
    ? `background:var(${t.over ? '--color-signal' : '--color-bag'});color:var(--color-on-accent);`
    : 'background:var(--color-paper);color:var(--color-ink-2);border:1px solid var(--color-line-strong);';
  return `<span style="${base}${look}">${t.mine ? '' : LOCK}${esc(t.badge)}</span>`;
}

type Label = ReturnType<WarehouseScene['makeLabel']>;

interface Entry {
  spec: DockTruck;
  model: TruckModel;
  /** Follows the truck; carries the tag. */
  holder: THREE.Group;
  tag: Label;
  /** Placed once, and whether it stood at a ramp: tells a truck that just got its ramp from one that was always there. */
  placed?: boolean;
  parked?: boolean;
}

interface Marker {
  dockId: string;
  group: THREE.Group;
  plane: THREE.Mesh;
  plus: Label;
  empty: boolean;
}

type Hit = { kind: 'pallet'; vehicleId: string; itemId: string } | { kind: 'truck'; vehicleId: string } | { kind: 'dock'; dockId: string };

export function createLoadingExt(scene: WarehouseScene, cb: LoadingCallbacks): LoadingExt {
  const { scene: root, camera, controls, renderer, host } = scene.three;
  const group = new THREE.Group();
  group.name = 'loading';
  root.add(group);

  const entries = new Map<string, Entry>();
  let list: DockTruck[] = [];
  let kit: TruckKit | null = null;
  let markers = new Map<string, Marker>();
  let seenLayout: object | null = null;
  let seenDocks: unknown = null;
  let insideId: string | null = null;
  let view: LoadingView = 'load';
  let focus: Set<string> | null = null;
  let glanceFrom: { pos: THREE.Vector3; target: THREE.Vector3 } | null = null;
  let hovered: { vehicleId: string; itemId: string } | null = null;
  let downAt: { x: number; y: number; id: number } | null = null;
  let theme = getTheme();
  /** Dock id to the truck backed onto it. */
  let parkedAt = new Map<string, TruckModel>();
  /** How many forklift trips hold each truck's curtain open, and how open it is drawn (0..1) outside the inside view. */
  const holds = new Map<string, number>();
  const drawn = new Map<string, number>();
  let lastFrame = 0;

  /* ── pulses ── */
  const pulseEdges = new THREE.EdgesGeometry(new THREE.BoxGeometry(1, 1, 1));
  const pulseMat = new THREE.LineBasicMaterial({ color: 0xffb020, transparent: true, depthTest: false });
  let pulses: THREE.LineSegments[] = [];

  const layout = () => scene.current.layout;

  /* ── trucks ── */

  function getKit() {
    kit ??= truckKit(theme);
    return kit;
  }

  function placeTrucks() {
    const l = layout();
    if (!l) return;
    const docks = new Map(l.docks.map((d) => [d.id, d]));
    const taken = new Set<string>();
    const slots = new Map<string, number | null>();
    parkedAt = new Map();
    let staged = 0;
    for (const t of list) {
      const dock = t.dockId ? docks.get(t.dockId) : undefined;
      if (dock && !taken.has(dock.id)) {
        taken.add(dock.id);
        slots.set(t.id, null);
      } else slots.set(t.id, staged++);
    }
    for (const t of list) {
      const e = entries.get(t.id);
      if (!e) continue;
      const stage = slots.get(t.id) ?? null;
      const dock = stage === null && t.dockId ? docks.get(t.dockId) : undefined;
      const rearZ = dock ? l.depth + REAR_GAP : l.depth + STAGING_Z;
      const x = dock ? dock.x : l.width / 2 + ((stage ?? 0) - (staged - 1) / 2) * STAGING_STEP;
      // The rear of the box (local x = bx1) touches the dock: root.z - bx1 = rearZ.
      const before = e.model.home.clone();
      e.model.home.set(x, 0, rearZ + e.model.bx1);
      if (dock) parkedAt.set(dock.id, e.model);
      if (e.model.driving) continue;
      // A waiting truck whose ramp has just freed up drives over instead of jumping; anything else snaps.
      const wasWaiting = e.placed && e.parked === false;
      if (wasWaiting && dock && e.model.root.position.distanceToSquared(before) < 1e-4) e.model.driveHome();
      else e.model.root.position.copy(e.model.home);
      e.parked = !!dock;
      e.placed = true;
    }
    for (const m of markers.values()) {
      m.empty = !taken.has(m.dockId);
      m.group.visible = m.empty;
      m.plus.visible = m.empty;
    }
  }

  function applyStates() {
    for (const e of entries.values()) {
      const isIn = insideId === e.spec.id;
      e.model.setRoofVisible(!isIn);
      e.model.setMuted(!e.spec.mine);
      if (e.model.driving) continue;
      // Held open for the forklifts, the curtain is animated in `frame`; otherwise it snaps.
      const v = isIn ? 1 : holds.get(e.spec.id) ? (drawn.get(e.spec.id) ?? 0) : 0;
      drawn.set(e.spec.id, v);
      e.model.setCurtains(v);
    }
  }

  function followTrucks() {
    for (const e of entries.values()) {
      const m = e.model;
      e.holder.position.set(m.root.position.x, m.top + 1.4, m.root.position.z - (BX0 + m.bx1) / 2 + TAG_OFFSET_Z);
    }
  }

  function setTrucks(next: DockTruck[]) {
    list = next;
    const ids = new Set(next.map((t) => t.id));
    for (const [id, e] of entries) {
      if (ids.has(id)) continue;
      disposeEntry(e);
      entries.delete(id);
      if (insideId === id) insideId = null;
    }
    for (const t of next) {
      const e = entries.get(t.id);
      if (e) {
        e.model.update(t);
        if (tagHtml(e.spec) !== tagHtml(t)) e.tag.element.innerHTML = tagHtml(t);
        e.spec = t;
        continue;
      }
      const model = new TruckModel(t, getKit());
      model.root.rotation.y = Math.PI / 2;
      const tag = scene.makeLabel('wh-truck-tag', tagHtml(t), new THREE.Vector3());
      const holder = new THREE.Group();
      holder.add(tag);
      group.add(model.root, holder);
      entries.set(t.id, { spec: t, model, holder, tag });
    }
    placeTrucks();
    applyStates();
    followTrucks();
  }

  function disposeEntry(e: Entry) {
    e.tag.element.remove();
    e.holder.removeFromParent();
    e.model.dispose();
  }

  /* ── empty ramps ── */

  function buildMarkers() {
    clearMarkers();
    const l = layout();
    if (!l) return;
    const color = theme === 'dark' ? 0xe9a94a : 0x94600a;
    for (const d of l.docks) {
      const g = new THREE.Group();
      const z0 = l.depth + 0.3;
      const z1 = z0 + BAY_LENGTH;
      const hw = BAY_WIDTH / 2;
      const pts = [d.x - hw, 0.03, z0, d.x + hw, 0.03, z0, d.x + hw, 0.03, z1, d.x - hw, 0.03, z1, d.x - hw, 0.03, z0];
      const geo = new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
      const line = new THREE.Line(geo, new THREE.LineDashedMaterial({ color, dashSize: 0.45, gapSize: 0.3 }));
      line.computeLineDistances();
      const plane = new THREE.Mesh(new THREE.PlaneGeometry(BAY_WIDTH, BAY_LENGTH), new THREE.MeshBasicMaterial({ visible: false }));
      plane.rotation.x = -Math.PI / 2;
      plane.position.set(d.x, 0.03, (z0 + z1) / 2);
      plane.userData.dockId = d.id;
      const plus = scene.makeLabel(
        'wh-dock-add',
        `<span style="display:grid;place-items:center;width:30px;height:30px;border-radius:999px;border:2px dashed currentColor;color:${theme === 'dark' ? '#e9a94a' : '#94600a'};font:600 20px/1 var(--font-sans);pointer-events:none;user-select:none">+</span>`,
        new THREE.Vector3(d.x, 0.1, z0 + BAY_LENGTH * 0.62), // mid-bay, clear of the ramp's name at the wall
      );
      g.add(line, plane, plus);
      group.add(g);
      markers.set(d.id, { dockId: d.id, group: g, plane, plus, empty: true });
    }
  }

  function clearMarkers() {
    for (const m of markers.values()) {
      m.plus.element.remove();
      m.group.removeFromParent();
      m.group.traverse((o) => {
        if (o instanceof THREE.Line || o instanceof THREE.Mesh) {
          o.geometry.dispose();
          (o.material as THREE.Material).dispose();
        }
      });
    }
    markers = new Map();
  }

  /** The layout (or its docks) changed under us: redraw the ramps and park again. */
  function syncLayout() {
    const l = layout();
    if (!l || (l === seenLayout && l.docks === seenDocks)) return;
    seenLayout = l;
    seenDocks = l.docks;
    buildMarkers();
    placeTrucks();
    followTrucks();
  }

  /* ── camera ── */

  function fitDist(r: number) {
    // Fit what the panels leave uncovered, not the whole canvas: a sheet at the bottom (a phone) leaves
    // the view only a share of the camera's height, and the width follows from that share, not the fov.
    const v = Math.atan(Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2) * (scene.uncoveredHeightShare || 1));
    const h = Math.atan(Math.tan(v) * (scene.uncoveredAspect || camera.aspect || 1));
    return (r / Math.sin(Math.min(v, h))) * 1.02;
  }

  /** Camera pose for one view of one truck. */
  function goal(e: Entry, v: LoadingView): { pos: THREE.Vector3; target: THREE.Vector3 } {
    const m = e.model;
    const h = m.home;
    const zAt = (localX: number) => h.z - localX;
    const aim = (target: THREE.Vector3, dir: THREE.Vector3, r: number) => ({ target, pos: dir.normalize().multiplyScalar(fitDist(r)).add(target) });
    if (v === 'top') {
      const target = new THREE.Vector3(h.x, 1.4, zAt((m.bx1 - CAB) / 2));
      return aim(target, new THREE.Vector3(0.24, 1, 0.04), (m.bx1 + CAB) / 2 + 0.6);
    }
    if (v === 'inside') {
      const target = new THREE.Vector3(h.x, 1.8, zAt((BX0 + m.bx1) / 2));
      return aim(target, new THREE.Vector3(1, 0.42, 0.18), (m.bx1 - BX0) / 2 + 0.3);
    }
    // Raised ¾: the open cargo box and, at a ramp, the last stretch of aisle behind the door.
    const rear = zAt(m.bx1);
    const head = zAt(BX0);
    const l = layout();
    const atDock = !!l && Math.abs(rear - (l.depth + REAR_GAP)) < 1e-6;
    const from = atDock ? rear - AISLE : rear - 0.8;
    const to = head + 0.8;
    return aim(new THREE.Vector3(h.x, 1.3, (from + to) / 2), new THREE.Vector3(0.9, 0.85, 0.45), (to - from) / 2 + 1);
  }

  function flyToView(ms: number, instant: boolean) {
    const e = insideId ? entries.get(insideId) : undefined;
    if (!e) return;
    const g = goal(e, view);
    scene.fly(g.pos, g.target, ms, !instant);
  }

  /* ── picking ── */

  const ray = new THREE.Raycaster();
  const ndc = new THREE.Vector2();
  const owner = (o: THREE.Object3D | null): Entry | undefined => {
    for (; o; o = o.parent) for (const e of entries.values()) if (e.model.root === o) return e;
    return undefined;
  };
  const itemOf = (o: THREE.Object3D | null) => {
    for (; o; o = o.parent) if (typeof o.userData.itemId === 'string') return o.userData.itemId as string;
    return null;
  };

  function cast(clientX: number, clientY: number, objs: THREE.Object3D[]) {
    const r = renderer.domElement.getBoundingClientRect();
    ndc.set(((clientX - r.left) / (r.width || 1)) * 2 - 1, -((clientY - r.top) / (r.height || 1)) * 2 + 1);
    camera.updateMatrixWorld();
    ray.setFromCamera(ndc, camera);
    return ray.intersectObjects(objs, true);
  }

  function hitAt(clientX: number, clientY: number): Hit | null {
    group.updateMatrixWorld(true);
    const live = [...entries.values()].filter((e) => e.model.root.visible);
    // Pallets first (each belongs to one truck), then the box around a whole truck, then an empty ramp.
    for (const h of cast(clientX, clientY, live.flatMap((e) => e.model.pickables()))) {
      const itemId = itemOf(h.object);
      const e = owner(h.object);
      if (itemId && e) return { kind: 'pallet', vehicleId: e.spec.id, itemId };
    }
    const box = cast(clientX, clientY, live.map((e) => e.model.hit))[0];
    const truck = box && owner(box.object);
    if (truck) return { kind: 'truck', vehicleId: truck.spec.id };
    const bays = [...markers.values()].filter((m) => m.empty);
    const bay = cast(clientX, clientY, bays.map((m) => m.plane))[0];
    if (bay) return { kind: 'dock', dockId: bay.object.userData.dockId as string };
    return null;
  }

  function setHover(next: { vehicleId: string; itemId: string } | null) {
    if (next?.vehicleId === hovered?.vehicleId && next?.itemId === hovered?.itemId) return;
    hovered = next;
    for (const e of entries.values()) e.model.setHighlight(next && e.spec.id === next.vehicleId ? next.itemId : null);
    cb.onHoverPallet(next?.vehicleId ?? null, next?.itemId ?? null);
  }

  function hoverFor(h: Hit | null) {
    const e = h?.kind === 'pallet' ? entries.get(h.vehicleId) : undefined;
    setHover(h?.kind === 'pallet' && e?.spec.mine ? { vehicleId: h.vehicleId, itemId: h.itemId } : null);
  }

  const local = (e: PointerEvent): Point => {
    const r = renderer.domElement.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };

  /* ── slot pulses ── */

  function clearPulses() {
    for (const p of pulses) p.removeFromParent();
    pulses = [];
  }

  const ext: LoadingExt = {
    setTrucks,

    enter(vehicleId, opts) {
      if (!entries.has(vehicleId)) return;
      insideId = vehicleId;
      view = 'load';
      glanceFrom = null;
      applyStates();
      flyToView(FLY_MS, !!opts?.instant);
    },

    leave(opts) {
      insideId = null;
      view = 'load';
      glanceFrom = null;
      applyStates();
      ext.setFocusRacks(null);
      ext.pulseSlots([]);
      scene.home(!opts?.instant);
    },

    inside: () => insideId,

    get busy() {
      return pulses.length > 0 || glanceFrom !== null || [...entries.values()].some((e) => e.model.driving);
    },

    setView(v) {
      view = v;
      glanceFrom = null;
      flyToView(VIEW_MS, false);
    },

    setFocusRacks(rackIds) {
      focus = rackIds;
      scene.setDim(rackIds ? (id) => rackIds.has(id) : null);
    },

    pulseSlots(refs) {
      clearPulses();
      const offscreen: { ref: SlotRef; angle: number }[] = [];
      const box = new THREE.Box3();
      for (const ref of refs) {
        const mesh = scene.slotObject(ref);
        const c = scene.slotWorld(ref);
        if (!mesh || !c) continue;
        box.setFromObject(mesh);
        const line = new THREE.LineSegments(pulseEdges, pulseMat);
        line.scale.copy(box.getSize(new THREE.Vector3())).addScalar(0.12);
        line.position.copy(box.getCenter(new THREE.Vector3()));
        line.renderOrder = 10;
        group.add(line);
        pulses.push(line);
        if (!scene.isOnScreen(c)) {
          const s = scene.toScreen(c);
          const dx = s.x - host.clientWidth / 2;
          const dy = s.y - host.clientHeight / 2;
          // A point behind the camera projects mirrored through the centre.
          offscreen.push({ ref, angle: Math.atan2(s.behind ? -dy : dy, s.behind ? -dx : dx) });
        }
      }
      return { offscreen };
    },

    glance(ref) {
      if (!ref) {
        if (glanceFrom) scene.fly(glanceFrom.pos, glanceFrom.target, GLANCE_MS);
        glanceFrom = null;
        return;
      }
      const c = scene.slotWorld(ref);
      if (!c) return;
      glanceFrom ??= { pos: camera.position.clone(), target: controls.target.clone() };
      const off = camera.position.clone().sub(controls.target).setLength(9);
      scene.fly(c.clone().add(off), c.clone(), GLANCE_MS);
    },

    truckAt: (vehicleId) => entries.get(vehicleId)?.model,

    dropTargetAt(clientX, clientY) {
      const h = hitAt(clientX, clientY);
      const id = h && h.kind !== 'dock' ? h.vehicleId : null;
      const e = id ? entries.get(id) : undefined;
      return e && e.spec.mine && e.spec.editable ? e.spec.id : null;
    },

    dockWorld(dockId) {
      const l = layout();
      const d = l?.docks.find((k) => k.id === dockId);
      return new THREE.Vector3(d ? d.x : (l?.width ?? 0) / 2, 0, l?.depth ?? 0);
    },

    /* ── SceneExt ── */

    afterBuild() {
      syncLayout();
    },

    parked: () => parkedAt,

    holdCurtain(vehicleId, open) {
      const n = Math.max(0, (holds.get(vehicleId) ?? 0) + (open ? 1 : -1));
      if (n) holds.set(vehicleId, n);
      else holds.delete(vehicleId);
    },

    frame(now) {
      syncLayout();
      const step = Math.min(0.1, Math.max(0, (now - lastFrame) / CURTAIN_MS));
      lastFrame = now;
      for (const e of entries.values()) {
        if (e.model.driving || insideId === e.spec.id) continue;
        const want = holds.get(e.spec.id) ? 1 : 0;
        const cur = drawn.get(e.spec.id) ?? 0;
        if (cur === want) continue;
        const next = want > cur ? Math.min(want, cur + step) : Math.max(want, cur - step);
        drawn.set(e.spec.id, next);
        e.model.setCurtains(next);
      }
      for (const e of entries.values()) e.model.tick(now);
      followTrucks();
      pulseMat.opacity = 0.6 + 0.4 * Math.sin(now / 150);
    },

    pointerDown(e) {
      downAt = { x: e.clientX, y: e.clientY, id: e.pointerId };
      if (e.pointerType !== 'touch') return false;
      // A finger on a truck or a ramp is a tap, not a pan: take it, and outline the pallet under it.
      const h = hitAt(e.clientX, e.clientY);
      hoverFor(h);
      if (!h) downAt = null;
      return !!h;
    },

    pointerMove(e) {
      if (e.buttons || e.pointerType === 'touch' || !entries.size) return false;
      hoverFor(hitAt(e.clientX, e.clientY));
      return false;
    },

    pointerUp(e) {
      const d = downAt;
      downAt = null;
      if (e.pointerType === 'touch') setHover(null);
      if (!d || d.id !== e.pointerId || Math.hypot(e.clientX - d.x, e.clientY - d.y) > TAP_SLOP) return false;
      const h = hitAt(e.clientX, e.clientY);
      if (!h) return false;
      if (h.kind === 'dock') cb.onEmptyDockTap(h.dockId, local(e));
      else if (h.kind === 'pallet' && entries.get(h.vehicleId)?.spec.mine) cb.onPalletTap(h.vehicleId, h.itemId, local(e));
      else cb.onTruckTap(h.vehicleId);
      return true;
    },

    pointerCancel() {
      downAt = null;
      setHover(null);
    },

    cursor(e) {
      return hitAt(e.clientX, e.clientY) ? 'pointer' : undefined;
    },

    dispose() {
      offTheme();
      if (focus) scene.setDim(null);
      focus = null;
      clearPulses();
      clearMarkers();
      for (const e of entries.values()) disposeEntry(e);
      entries.clear();
      group.removeFromParent();
      pulseEdges.dispose();
      pulseMat.dispose();
      if (kit) disposeTruckKit(kit);
      kit = null;
    },
  };

  // Trucks use materials tuned to the theme: rebuild them (and the ramp markers) when it changes.
  const offTheme = onThemeChange((t) => {
    if (t === theme) return;
    theme = t;
    const insideNow = insideId;
    for (const e of entries.values()) disposeEntry(e);
    entries.clear();
    if (kit) disposeTruckKit(kit);
    kit = null;
    setTrucks(list);
    insideId = insideNow && entries.has(insideNow) ? insideNow : null;
    buildMarkers();
    placeTrucks();
    applyStates();
  });

  seenDocks = null;
  return ext;
}
