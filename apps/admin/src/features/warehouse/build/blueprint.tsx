import { Trash2, X } from 'lucide-react';
import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import * as THREE from 'three';
import { IconButton } from '@/components/ui';
import { footprint, snap, zoneAt, type EditResult, type Layout, type Zone } from '../model';
import type { SceneExt, WarehouseScene } from '../scene';
import { dockProblem, removeZone, resizeFloor, updateDock, updateZone, zoneProblem } from '../structure';
import type { KeyHandler, LabCtx, LabOutput } from '../labs/registry';
import { useSceneExt } from '../labs/use-scene-ext';
import {
  addZoneRect,
  APRON_D,
  dockAt,
  DOCK_W,
  draftZone,
  handleCursor,
  handlePoint,
  HANDLES,
  hitTarget,
  insideRect,
  measure,
  metres,
  moveRect,
  obstacles,
  rectBox,
  rectFrom,
  resizeRect,
  sameRect,
  sizeText,
  wallCursor,
  wallPoints,
  wallResize,
  ZONE_MIN,
  zoneRect,
  type HandleId,
  type Measure,
  type Pt,
  type Rect,
  type WallId,
} from './blueprint-geo';
import { getTool, resetTool, useTool } from './tool';
import './blueprint.css';

/*
 * Build module "blueprint": edit the building itself on the map, the way room tools in building
 * games and design tools (Figma) do it. Edit mode only.
 *   - Zone tool: press-drag on the floor paints a new zone (snapped, live size, green / red + reason).
 *   - A click on bare floor inside a zone selects it: eight handles resize it, a drag inside moves
 *     it; Delete removes it, arrows nudge 0.5 m, Esc lets go. A chip over the map renames it.
 *   - Grips on the east wall, the front wall and their corner resize the floor; dock aprons slide
 *     along the front wall.
 *   - While anything is dragged (racks too) red dimension lines show the clear distance to the
 *     nearest rack, furniture, zone or wall on each side.
 * Every gesture previews live and applies once on release (one undo step); a refusal toasts the
 * reason through `apply` and the preview snaps back. The rules live in blueprint-geo.ts / structure.ts.
 */

const FOCUS = 0x1f5eff;
const OK = 0x0f6e56;
const BAD = 0xa32d2d;
const RED = 0xd93025;

const Y_FILL = 0.012;
const Y_LINE = 0.03;
const Y_MEASURE = 0.06;
/** Pointer slack, in pixels, around zone handles and wall grips. */
const HANDLE_TOL = 11;
const WALL_TOL = 16;

type Gesture =
  | { kind: 'draw'; start: Pt; rect: Rect; problem: string | null }
  | { kind: 'resize'; id: string; handle: HandleId; orig: Rect; start: Pt; rect: Rect; problem: string | null }
  | { kind: 'move'; id: string; orig: Rect; start: Pt; rect: Rect; problem: string | null }
  | { kind: 'wall'; wall: WallId; start: Pt; w: number; d: number; problem: string | null }
  | { kind: 'dock'; id: string; start: Pt; origX: number; x: number; problem: string | null }
  /** Esc during a drag: swallow the rest of that press. */
  | { kind: 'cancelled' };

interface Api {
  busy(): boolean;
  cancel(): void;
}

interface State {
  layout: Layout | null;
  selected: string | null;
  select: (id: string | null) => void;
  apply: (r: EditResult) => boolean;
  clearRackSelection: () => void;
  api: { current: Api | null };
  /** Receives the map-anchored element the selected zone's chip is portalled into. */
  setChipHost: (el: HTMLElement | null) => void;
}

const v3 = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);

/** Below this many pixels from the stage top the chip would sit under the map's top controls. */
const CHIP_TOP_ROOM = 150;

function makeExt(scene: WarehouseScene, latest: { current: State }): SceneExt {
  const { scene: world, host, renderer } = scene.three;
  const root = new THREE.Group();
  root.name = 'build-blueprint';
  world.add(root);

  // Two objects live for the whole attach (not rebuilt on redraw): the selected zone's chip
  // anchor (React portals into it, so an input in it keeps focus) and the zone tool's cursor hint.
  const chip = scene.makeLabel('wh-bp-chip-anchor', '', v3(0, 0, 0));
  chip.visible = false;
  world.add(chip);
  latest.current.setChipHost(chip.element);
  const cursorHint = scene.makeLabel('wh-bp-cursor', 'גררו לציור אזור<kbd>Esc</kbd>לביטול', v3(0, 0, 0));
  cursorHint.center.set(0, 0);
  cursorHint.visible = false;
  world.add(cursorHint);
  // Why a zone cannot go where it is being drawn / dragged: next to the pointer, as building games
  // do, so it never fights the size label and the red lines around the shape.
  const reasonTip = scene.makeLabel('wh-bp-cursor is-bad', '', v3(0, 0, 0));
  reasonTip.center.set(0, 0);
  reasonTip.visible = false;
  world.add(reasonTip);
  const showReason = (p: Pt | null, problem: string | null) => {
    reasonTip.visible = !!(p && problem);
    if (!p || !problem) return;
    reasonTip.position.set(p.x, 0, p.z);
    if (reasonTip.element.textContent !== problem) reasonTip.element.textContent = problem;
  };
  const onLeave = () => {
    cursorHint.visible = false;
  };
  renderer.domElement.addEventListener('pointerleave', onLeave);

  const plane = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
  const mats = new Map<string, THREE.Material>();
  const fillMat = (color: number, opacity: number) => {
    const k = `f${color}/${opacity}`;
    let m = mats.get(k);
    if (!m) {
      m = new THREE.MeshBasicMaterial({ color, transparent: true, opacity, depthWrite: false, depthTest: false, side: THREE.DoubleSide });
      mats.set(k, m);
    }
    return m;
  };
  const lineMat = (color: number, dashed = false) => {
    const k = `l${color}/${dashed}`;
    let m = mats.get(k);
    if (!m) {
      m = dashed
        ? new THREE.LineDashedMaterial({ color, dashSize: 0.45, gapSize: 0.25, depthTest: false, transparent: true })
        : new THREE.LineBasicMaterial({ color, depthTest: false, transparent: true });
      mats.set(k, m);
    }
    return m;
  };

  let gesture: Gesture | null = null;
  let passive: { x: number; y: number } | null = null;
  let hot = '';
  let rackDrag: string | null = null;
  let lastLayout: Layout | null = null;
  let version = 0;
  let lastSig = '';

  /* ── Drawing helpers ─────────────────────────────────────────────── */

  const clear = () => {
    for (const o of [...root.children]) {
      root.remove(o);
      if (o instanceof THREE.Line || o instanceof THREE.LineSegments) o.geometry.dispose();
      const el = (o as { element?: Element }).element;
      if (el) el.remove();
    }
  };

  const fill = (r: Rect, color: number, opacity: number) => {
    if (r.w <= 0 || r.d <= 0) return;
    const m = new THREE.Mesh(plane, fillMat(color, opacity));
    m.position.set(r.x + r.w / 2, Y_FILL, r.z + r.d / 2);
    m.scale.set(r.w, 1, r.d);
    m.renderOrder = 14;
    root.add(m);
  };

  const outline = (r: Rect, color: number, dashed = false) => {
    const pts = [v3(r.x, Y_LINE, r.z), v3(r.x + r.w, Y_LINE, r.z), v3(r.x + r.w, Y_LINE, r.z + r.d), v3(r.x, Y_LINE, r.z + r.d), v3(r.x, Y_LINE, r.z)];
    const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), lineMat(color, dashed));
    if (dashed) line.computeLineDistances();
    line.renderOrder = 15;
    root.add(line);
  };

  const label = (cls: string, html: string, pos: THREE.Vector3, center?: [number, number], data?: Record<string, string>) => {
    const o = scene.makeLabel(cls, html, pos);
    if (center) o.center.set(center[0], center[1]);
    if (data) for (const [k, v] of Object.entries(data)) o.element.dataset[k] = v;
    root.add(o);
    return o;
  };

  const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

  /** The live size under a rectangle, with the refusal reason when there is one. */
  const sizeLabel = (pos: THREE.Vector3, text: string, problem: string | null, place: 'centre' | 'below' | WallId = 'centre', withReason = true) =>
    label(
      `wh-bp-size${problem ? ' is-bad' : ''} is-${place}`,
      `<span class="wh-bp-size-n">${esc(text)}</span>${problem && withReason ? `<span class="wh-bp-why">${esc(problem)}</span>` : ''}`,
      pos,
      // Beside a wall grip: inside the floor, next to the pointer.
      place === 'below' ? [0.5, 0] : place === 'e' ? [1, 0.5] : place === 's' ? [0.5, 1] : place === 'se' ? [1, 1] : [0.5, 0.5],
    );

  /** Figma's red lines: a dimension line with end ticks and a distance pill. */
  const drawMeasures = (ms: Measure[]) => {
    if (!ms.length) return;
    const pts: THREE.Vector3[] = [];
    const tick = 0.22;
    for (const m of ms) {
      const a = v3(m.from.x, Y_MEASURE, m.from.z);
      const b = v3(m.to.x, Y_MEASURE, m.to.z);
      pts.push(a, b);
      const along = m.dir === 'w' || m.dir === 'e';
      for (const p of [a, b])
        pts.push(along ? v3(p.x, Y_MEASURE, p.z - tick) : v3(p.x - tick, Y_MEASURE, p.z), along ? v3(p.x, Y_MEASURE, p.z + tick) : v3(p.x + tick, Y_MEASURE, p.z));
      label('wh-measure', esc(metres(m.dist)), v3((m.from.x + m.to.x) / 2, Y_MEASURE, (m.from.z + m.to.z) / 2), [0.5, 0.5], { dir: m.dir });
    }
    const seg = new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(pts), lineMat(RED));
    seg.renderOrder = 20;
    root.add(seg);
  };

  /* ── State ───────────────────────────────────────────────────────── */

  const layoutNow = () => {
    const l = latest.current.layout ?? scene.current.layout;
    return l && scene.current.editing && !l.sites ? l : null;
  };
  const selectedZone = (l: Layout) => (latest.current.selected ? l.zones.find((z) => z.id === latest.current.selected) : undefined);

  /**
   * The chip floats above the selected zone's back edge, or below its front edge when the back edge
   * is too close to the top of the stage (under the map's own controls). Hidden while dragging,
   * when the red lines need the room.
   */
  const placeChip = () => {
    const l = layoutNow();
    const sel = l && !gesture ? selectedZone(l) : undefined;
    chip.visible = !!sel;
    if (!sel) return;
    const top = v3(sel.x + sel.w / 2, 0.05, sel.z);
    const below = scene.toScreen(top).y < CHIP_TOP_ROOM;
    if (below) chip.position.set(sel.x + sel.w / 2, 0.05, sel.z + sel.d);
    else chip.position.copy(top);
    chip.center.set(0.5, below ? 0 : 1);
    chip.element.classList.toggle('is-below', below);
  };

  const draw = () => {
    clear();
    const l = layoutNow();
    if (!l) return;
    const g = gesture;
    const W = g?.kind === 'wall' ? g.w : l.width;
    const D = g?.kind === 'wall' ? g.d : l.depth;

    // Walls: preview outline of the new floor, then the grips.
    if (g?.kind === 'wall') {
      const r = { x: 0, z: 0, w: W, d: D };
      outline(r, g.problem ? BAD : FOCUS, true);
      if (W > l.width) fill({ x: l.width, z: 0, w: W - l.width, d: D }, g.problem ? BAD : FOCUS, 0.06);
      if (D > l.depth) fill({ x: 0, z: l.depth, w: Math.min(W, l.width), d: D - l.depth }, g.problem ? BAD : FOCUS, 0.06);
      const grip = wallPoints(W, D).find((w) => w.id === g.wall)!;
      sizeLabel(v3(grip.x, 0.05, grip.z), sizeText(W, D), g.problem, g.wall);
      const obs = obstacles(l, { zones: true, walls: false });
      const ms: Measure[] = [];
      if (g.wall !== 's') ms.push(...measure({ minX: W, maxX: W, minZ: 0, maxZ: D }, obs, ['w']));
      if (g.wall !== 'e') ms.push(...measure({ minX: 0, maxX: W, minZ: D, maxZ: D }, obs, ['n']));
      drawMeasures(ms);
    }
    for (const wp of wallPoints(W, D))
      label(`wh-bp-wall is-${wp.id}${hot === `wall:${wp.id}` || (g?.kind === 'wall' && g.wall === wp.id) ? ' is-hot' : ''}`, '', v3(wp.x, 0.05, wp.z), undefined, {
        wall: wp.id,
      });

    // Docks: a ghost apron while sliding, and a grip on each apron.
    for (const k of l.docks) {
      const moving = g?.kind === 'dock' && g.id === k.id;
      const x = moving ? g.x : k.x;
      if (moving) {
        const r = { x: x - DOCK_W / 2, z: l.depth, w: DOCK_W, d: APRON_D };
        fill(r, g.problem ? BAD : OK, 0.28);
        outline(r, g.problem ? BAD : OK);
        sizeLabel(v3(x, 0.05, l.depth + APRON_D), `${metres(x)} משמאל`, g.problem, 'below');
      }
      label(`wh-bp-dock${moving || hot === `dock:${k.id}` ? ' is-hot' : ''}`, '<i></i><i></i>', v3(x, 0.05, l.depth + APRON_D / 2), undefined, { dock: k.id });
    }

    // The selected zone: highlight, live preview while resizing / moving, eight handles.
    const sel = selectedZone(l);
    if (sel) {
      const live = (g?.kind === 'resize' || g?.kind === 'move') && g.id === sel.id ? g : null;
      const r = live ? live.rect : zoneRect(sel);
      const color = live?.problem ? BAD : FOCUS;
      fill(r, color, live ? 0.12 : 0.07);
      outline(r, color);
      for (const h of HANDLES) {
        const p = handlePoint(r, h);
        const isHot = hot === `h:${h}` || (live?.kind === 'resize' && live.handle === h);
        label(`wh-bp-handle${isHot ? ' is-hot' : ''}`, '', v3(p.x, 0.05, p.z), undefined, { handle: h });
      }
      if (live) {
        sizeLabel(v3(r.x + r.w / 2, 0.05, r.z + r.d / 2), sizeText(r.w, r.d), live.problem, 'centre', false);
        drawMeasures(measure(rectBox(r), obstacles(l, { zones: true, skipZone: sel.id })));
      }
    }

    // Drawing a new zone.
    if (g?.kind === 'draw') {
      const r = g.rect;
      const color = g.problem ? BAD : OK;
      fill(r, color, 0.16);
      if (r.w > 0 || r.d > 0) outline(r, color);
      if (r.w > 0 && r.d > 0) {
        sizeLabel(v3(r.x + r.w / 2, 0.05, r.z + r.d / 2), sizeText(r.w, r.d), g.problem, 'centre', false);
        drawMeasures(measure(rectBox(r), obstacles(l, { zones: true })));
      }
    }

    // A rack being dragged by the core (its final position, after any magnet).
    const rp = rackDrag && scene.dragging.size ? scene.rackObject(rackDrag)?.position : undefined;
    const rack = rackDrag ? l.racks.find((r) => r.id === rackDrag) : undefined;
    if (rp && rack) drawMeasures(measure(footprint({ ...rack, x: rp.x, z: rp.z }), obstacles(l, { skipRacks: scene.dragging })));
  };

  const signature = () => {
    const l = latest.current.layout;
    if (l !== lastLayout) {
      lastLayout = l;
      version += 1;
    }
    const rp = rackDrag && scene.dragging.size ? scene.rackObject(rackDrag)?.position : undefined;
    return [
      version,
      scene.current.editing,
      latest.current.selected,
      hot,
      gesture ? JSON.stringify(gesture) : '',
      rp ? `${rp.x},${rp.z}` : '',
    ].join('|');
  };

  /* ── Pointer ─────────────────────────────────────────────────────── */

  const local = (e: PointerEvent) => {
    const b = host.getBoundingClientRect();
    return { x: e.clientX - b.left, y: e.clientY - b.top };
  };
  const screen = (x: number, z: number) => scene.toScreen(v3(x, 0, z));
  const floorAt = (e: PointerEvent): Pt | null => {
    const p = scene.floorAt(e.clientX, e.clientY);
    return p ? { x: p.x, z: p.z } : null;
  };

  /** What a press at this point would grab (handles first, as in design tools). */
  const target = (l: Layout, e: PointerEvent, p: Pt | null) => {
    const { x, y } = local(e);
    const sel = selectedZone(l);
    if (sel) {
      const r = zoneRect(sel);
      const h = hitTarget(
        HANDLES.map((id) => ({ id, ...screen(handlePoint(r, id).x, handlePoint(r, id).z) })),
        x,
        y,
        HANDLE_TOL,
      );
      if (h) return { kind: 'handle' as const, zone: sel, handle: h };
    }
    const wall = hitTarget(
      wallPoints(l.width, l.depth).map((w) => ({ id: w.id, ...screen(w.x, w.z) })),
      x,
      y,
      WALL_TOL,
    );
    if (wall) return { kind: 'wall' as const, wall };
    const dock = p && dockAt(l, p);
    if (dock) return { kind: 'dock' as const, dock };
    if (sel && p && insideRect(zoneRect(sel), p)) return { kind: 'inside' as const, zone: sel };
    return null;
  };

  const setCursor = (c: string) => {
    if (host.style.cursor !== c) host.style.cursor = c;
  };

  const hover = (e: PointerEvent) => {
    const l = layoutNow();
    if (!l || e.buttons) return;
    if (getTool().kind === 'zone') {
      hot = '';
      setCursor('crosshair');
      const p = floorAt(e);
      cursorHint.visible = !!p;
      if (p) cursorHint.position.set(p.x, 0, p.z);
      return;
    }
    cursorHint.visible = false;
    if (getTool().kind !== 'select') {
      hot = '';
      setCursor('');
      return;
    }
    const t = target(l, e, floorAt(e));
    hot = t?.kind === 'handle' ? `h:${t.handle}` : t?.kind === 'wall' ? `wall:${t.wall}` : t?.kind === 'dock' ? `dock:${t.dock.id}` : '';
    setCursor(
      t?.kind === 'handle' ? handleCursor(t.handle) : t?.kind === 'wall' ? wallCursor(t.wall) : t?.kind === 'dock' ? 'ew-resize' : t?.kind === 'inside' ? 'move' : '',
    );
  };

  const finish = (g: Gesture) => {
    const st = latest.current;
    const l = layoutNow();
    if (!l || g.kind === 'cancelled') return;
    if (g.kind === 'draw') {
      if (g.rect.w < ZONE_MIN && g.rect.d < ZONE_MIN) return; // a click, not a drawing
      const r = addZoneRect(l, g.rect);
      if (st.apply(r) && r.ok && r.id) {
        st.select(r.id);
        st.clearRackSelection();
        resetTool();
      }
    } else if (g.kind === 'resize' || g.kind === 'move') {
      if (!sameRect(g.rect, g.orig)) st.apply(updateZone(l, g.id, g.rect));
    } else if (g.kind === 'wall') {
      if (g.w !== l.width || g.d !== l.depth) st.apply(resizeFloor(l, g.w, g.d));
    } else if (g.x !== g.origX) st.apply(updateDock(l, g.id, { x: g.x }));
  };

  latest.current.api.current = {
    busy: () => gesture !== null,
    cancel: () => {
      if (gesture) gesture = { kind: 'cancelled' };
      showReason(null, null);
    },
  };

  return {
    frame() {
      placeChip();
      if (getTool().kind !== 'zone' || gesture) cursorHint.visible = false;
      const s = signature();
      if (s === lastSig) return;
      lastSig = s;
      draw();
    },
    afterBuild() {
      lastSig = '';
    },
    dragMove(rack) {
      if (scene.current.editing) rackDrag = rack.id;
    },
    dragEnd() {
      rackDrag = null;
    },
    pointerDown(e, pick) {
      passive = null;
      const l = layoutNow();
      if (!l) return false;
      const st = latest.current;
      const tool = getTool();
      const p = floorAt(e);
      if (tool.kind === 'zone') {
        if (!p) return false;
        const start = { x: Math.min(Math.max(p.x, 0), l.width), z: Math.min(Math.max(p.z, 0), l.depth) };
        gesture = { kind: 'draw', start, rect: rectFrom(start, start, l), problem: null };
        if (st.selected) st.select(null);
        return true;
      }
      if (tool.kind !== 'select') return false;
      const t = target(l, e, p);
      if (t && p) {
        if (t.kind === 'handle') {
          const r = zoneRect(t.zone);
          gesture = { kind: 'resize', id: t.zone.id, handle: t.handle, orig: r, start: p, rect: r, problem: null };
          return true;
        }
        if (t.kind === 'wall') {
          gesture = { kind: 'wall', wall: t.wall, start: p, w: l.width, d: l.depth, problem: null };
          return true;
        }
        if (t.kind === 'dock') {
          gesture = { kind: 'dock', id: t.dock.id, start: p, origX: t.dock.x, x: t.dock.x, problem: null };
          return true;
        }
      }
      // A rack or slot belongs to the core (rack drag); picking it lets go of the zone.
      if (pick.rackId || pick.ref) {
        if (st.selected) st.select(null);
        return false;
      }
      if (t?.kind === 'inside' && p) {
        const r = zoneRect(t.zone);
        gesture = { kind: 'move', id: t.zone.id, orig: r, start: p, rect: r, problem: null };
        return true;
      }
      // Bare floor: leave it to orbit; a still click selects the zone under it (pointerUp).
      passive = { x: e.clientX, y: e.clientY };
      return false;
    },
    pointerMove(e) {
      const g = gesture;
      if (!g) {
        hover(e);
        return false;
      }
      if (g.kind === 'cancelled') return true;
      const l = layoutNow();
      const p = floorAt(e);
      if (!l || !p) return true;
      if (g.kind === 'draw') {
        const rect = rectFrom(g.start, p, l);
        const problem = rect.w < ZONE_MIN || rect.d < ZONE_MIN ? 'אזור צריך להיות לפחות מטר על מטר' : zoneProblem(l, draftZone(l, rect));
        gesture = { ...g, rect, problem };
      } else if (g.kind === 'resize' || g.kind === 'move') {
        const zone = l.zones.find((z) => z.id === g.id);
        if (!zone) return true;
        let rect =
          g.kind === 'resize' ? resizeRect(g.orig, g.handle, p.x - g.start.x, p.z - g.start.z) : moveRect(g.orig, p.x - g.start.x, p.z - g.start.z, l);
        if (g.kind === 'resize') {
          // The dragged edges stop at the walls.
          const x0 = Math.max(0, rect.x);
          const z0 = Math.max(0, rect.z);
          rect = { x: x0, z: z0, w: Math.min(l.width, rect.x + rect.w) - x0, d: Math.min(l.depth, rect.z + rect.d) - z0 };
        }
        gesture = { ...g, rect, problem: zoneProblem(l, { ...zone, ...rect }) } as Gesture;
      } else if (g.kind === 'wall') {
        const { w, d } = wallResize(g.wall, l.width, l.depth, p.x - g.start.x, p.z - g.start.z);
        const r = w === l.width && d === l.depth ? null : resizeFloor(l, w, d);
        gesture = { ...g, w, d, problem: r && !r.ok ? r.reason : null };
      } else if (g.kind === 'dock') {
        const dock = l.docks.find((k) => k.id === g.id);
        if (!dock) return true;
        const x = Math.min(Math.max(snap(g.origX + p.x - g.start.x), DOCK_W / 2), l.width - DOCK_W / 2);
        gesture = { ...g, x, problem: x === g.origX ? null : dockProblem(l, { ...dock, x }) };
      }
      const ng = gesture;
      if (ng?.kind === 'draw' || ng?.kind === 'resize' || ng?.kind === 'move')
        showReason(p, ng.kind === 'draw' && (ng.rect.w === 0 || ng.rect.d === 0) ? null : ng.problem);
      return true;
    },
    pointerUp(e) {
      const g = gesture;
      showReason(null, null);
      if (g) {
        gesture = null;
        finish(g);
        hover(e);
        return true;
      }
      const click = passive;
      passive = null;
      if (click && Math.hypot(e.clientX - click.x, e.clientY - click.y) <= 5) {
        const l = layoutNow();
        const p = floorAt(e);
        const z = l && p ? zoneAt(l, p.x, p.z) : undefined;
        latest.current.select(z?.id ?? null);
      }
      return false;
    },
    dispose() {
      clear();
      renderer.domElement.removeEventListener('pointerleave', onLeave);
      latest.current.setChipHost(null);
      for (const o of [chip, cursorHint, reasonTip]) {
        world.remove(o);
        o.element.remove();
      }
      world.remove(root);
      plane.dispose();
      for (const m of mats.values()) m.dispose();
      host.style.cursor = '';
      latest.current.api.current = null;
    },
  };
}

const ARROWS: Record<string, [number, number]> = {
  ArrowLeft: [-0.5, 0],
  ArrowRight: [0.5, 0],
  ArrowUp: [0, -0.5],
  ArrowDown: [0, 0.5],
};

/** Build module "blueprint": draw, select, resize and move zones, walls and docks on the map. */
export function useBlueprint(ctx: LabCtx): LabOutput {
  const tool = useTool();
  const [selected, setSelected] = useState<string | null>(null);
  const layout = ctx.layout;
  const active = ctx.editing && !!layout && !layout.sites;
  const zone = active && selected ? (layout!.zones.find((z) => z.id === selected) ?? null) : null;
  const api = useRef<Api | null>(null);
  const [chipHost, setChipHost] = useState<HTMLElement | null>(null);

  // Picking a rack or a slot (map or side panel) lets go of the zone; so does leaving edit mode.
  useEffect(() => {
    if (ctx.selection) setSelected(null);
  }, [ctx.selection]);
  useEffect(() => {
    if (!active) setSelected(null);
  }, [active]);

  const setSelection = ctx.setSelection;
  useSceneExt<State>(
    ctx.scene,
    active,
    { layout, selected: zone?.id ?? null, select: setSelected, apply: ctx.apply, clearRackSelection: () => setSelection(null), api, setChipHost },
    makeExt,
  );

  if (!active || !layout) return {};

  const drawing = tool.kind === 'zone';

  const onKey: KeyHandler = (e) => {
    if (api.current?.busy()) {
      if (e.key !== 'Escape') return false;
      e.preventDefault();
      api.current.cancel();
      return true;
    }
    if (e.key === 'Escape' && drawing) {
      resetTool();
      return true;
    }
    if (!zone) return false;
    if (e.key === 'Escape') {
      setSelected(null);
      return true;
    }
    if (e.key === 'Delete') {
      if (ctx.apply(removeZone(layout, zone.id))) setSelected(null);
      return true;
    }
    const d = ARROWS[e.key];
    if (d && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault();
      ctx.apply(updateZone(layout, zone.id, { x: zone.x + d[0], z: zone.z + d[1] }));
      return true;
    }
    return false;
  };

  return {
    onKey,
    // The zone tool's button lives in the build bar (צייר אזור, Z).
    overlay: (
      <>
        {/* The visible hint follows the cursor on the map (scene label); this says it to screen readers. */}
        <div role="status" className="sr-only">
          {drawing ? 'כלי ציור אזור: גררו על הרצפה כדי לצייר אזור חדש. Esc לביטול.' : ''}
        </div>
        {zone &&
          chipHost &&
          createPortal(
            <ZoneChip
              key={zone.id}
              zone={zone}
              onRename={(name) => ctx.apply(updateZone(layout, zone.id, { name }))}
              onRemove={() => {
                if (ctx.apply(removeZone(layout, zone.id))) setSelected(null);
              }}
              onClose={() => setSelected(null)}
            />,
            chipHost,
          )}
      </>
    ),
  };
}

/** The selected zone's contextual bar: name (rename in place), size, delete, let go. */
function ZoneChip({ zone, onRename, onRemove, onClose }: { zone: Zone; onRename: (name: string) => boolean; onRemove: () => void; onClose: () => void }) {
  const [name, setName] = useState(zone.name);
  useEffect(() => setName(zone.name), [zone.name]);
  const commit = () => {
    if (name.trim() === zone.name) return setName(zone.name);
    if (!onRename(name)) setName(zone.name);
  };
  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      commit();
      e.currentTarget.blur();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      setName(zone.name);
      e.currentTarget.blur();
    }
  };
  return (
    <div className="wh-bp-chip wh-float" role="group" aria-label="האזור הנבחר">
      <span className="wh-bp-chip-dot" style={{ background: zone.color }} aria-hidden />
      <input
        value={name}
        onChange={(e) => setName(e.target.value)}
        onBlur={commit}
        onKeyDown={onKeyDown}
        aria-label="שם האזור הנבחר"
        maxLength={40}
        className="wh-bp-chip-name"
      />
      <span className="wh-bp-chip-size tnum">{sizeText(zone.w, zone.d)}</span>
      <span className="wh-bp-chip-sep" aria-hidden />
      <IconButton label="מחק את האזור" size="s" onClick={onRemove}>
        <Trash2 className="size-4" />
      </IconButton>
      <IconButton label="בטל את בחירת האזור" size="s" onClick={onClose}>
        <X className="size-4" />
      </IconButton>
    </div>
  );
}

