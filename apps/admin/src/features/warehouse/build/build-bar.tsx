import {
  Armchair,
  Bath,
  BatteryCharging,
  Briefcase,
  Coffee,
  Cylinder,
  DoorClosed,
  DoorStairwell,
  Eraser,
  FireExtinguisher,
  MousePointer2,
  Package,
  Paintbrush,
  Pentagon,
  Recycle,
  Rows3,
  Scale,
  Signpost,
  Truck,
  type LucideIcon,
} from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type WheelEvent } from 'react';
import * as THREE from 'three';
import { Kbd } from '@/components/ui';
import { cx } from '@/lib/cx';
import { FIXTURE_CATALOG, FIXTURE_CATEGORIES, FIXTURE_KINDS, newFixtureId } from '../fixtures';
import { BAY_W, FIXTURE_SIZES, LEVEL_H, RACK_D, rackSize, type FixtureKind, type Layout, type Rot } from '../model';
import type { SceneExt, Selection, WarehouseScene } from '../scene';
import type { Guide } from '../tools';
import type { LabCtx, LabOutput } from '../labs/registry';
import { useSceneExt } from '../labs/use-scene-ext';
import { DOCK_HALF, dockGhost, fixtureGhost, placeDockAt, placeFixtureAt, placeRackAt, rackGhost } from './place';
import { RACK_PRESETS, getTool, setTool, useTool, type BuildTool, type RackPreset } from './tool';
import './build-bar.css';

/*
 * Build mode: the catalog bar at the bottom of the stage (tools, then racks / furniture / docks as
 * cards, like a building game's build bar) and the placement ghost that follows the pointer for the
 * rack, fixture and dock tools. Green ghost = fits, amber = fits but the aisle is tight, red =
 * refused, with the reason in a chip by the cursor. Click places; Shift+click keeps the tool for
 * the next one; R rotates; right click or Esc goes back to selecting.
 * The rules are pure functions in place.ts.
 */

type Tab = 'racks' | 'furniture' | 'docks';
type Tone = 'ok' | 'warn' | 'bad';
interface Chip {
  text: string;
  tone: Tone;
  /** Bumped on a refused click so the chip can nudge. */
  shake: number;
}

const SELECT: BuildTool = { kind: 'select' };
const TONE_COLOR: Record<Tone, number> = { ok: 0x0f6e56, warn: 0xb9770e, bad: 0xa32d2d };
const FOCUS = 0x1f5eff;

type Placing = Extract<BuildTool, { kind: 'rack' | 'fixture' | 'dock' }>;
const placingTool = (t: BuildTool): Placing | null => (t.kind === 'rack' || t.kind === 'fixture' || t.kind === 'dock' ? t : null);

/* ── Scene extension: the ghost ────────────────────────────────────────── */

interface Api {
  rotate(): void;
  refresh(): void;
  /** Re-positions the chip once React has rendered its new text (its size changed). */
  fitChip(): void;
}

interface State {
  layout: Layout | null;
  apply: LabCtx['apply'];
  setSelection: (s: Selection) => void;
  setChip: (c: Chip | null) => void;
  chipEl: { current: HTMLDivElement | null };
  api: { current: Api | null };
}

interface Target {
  tool: Placing;
  x: number;
  z: number;
  rot: Rot;
  problem: string | null;
}

/** Rack height on the map: a level is LEVEL_H; floor stacks are pallets about a metre high. */
const rackHeight = (kind: RackPreset['kind'], levels: number) => (kind === 'floor' ? levels * 1.1 : levels * LEVEL_H);

function makeExt(scene: WarehouseScene, latest: { current: State }): SceneExt {
  const root = new THREE.Group();
  root.name = 'build-ghost';
  root.visible = false;
  scene.three.scene.add(root);
  const shape = new THREE.Group();
  const guides = new THREE.Group();
  root.add(shape);
  scene.three.scene.add(guides);

  const fillMat = new THREE.MeshBasicMaterial({ color: TONE_COLOR.ok, transparent: true, opacity: 0.2, depthWrite: false });
  const footMat = new THREE.MeshBasicMaterial({ color: TONE_COLOR.ok, transparent: true, opacity: 0.32, depthWrite: false, side: THREE.DoubleSide });
  const edgeMat = new THREE.LineBasicMaterial({ color: TONE_COLOR.ok, transparent: true, opacity: 0.95, depthWrite: false });
  const lineMat = new THREE.LineBasicMaterial({ color: TONE_COLOR.ok, transparent: true, opacity: 0.5, depthWrite: false });
  const guideMat = new THREE.LineDashedMaterial({ color: FOCUS, dashSize: 0.3, gapSize: 0.18, transparent: true, opacity: 0.95, depthTest: false });
  const el = scene.three.renderer.domElement;

  let rot: Rot = 0;
  let shapeKey = '';
  let guideKey = '';
  let last: { x: number; y: number } | null = null;
  let down: { x: number; y: number } | null = null;
  let target: Target | null = null;
  let chipKey = '';
  let shake = 0;

  const disposeChildren = (g: THREE.Group) => {
    for (const o of [...g.children]) {
      g.remove(o);
      if (o instanceof THREE.Mesh || o instanceof THREE.Line) o.geometry.dispose();
    }
  };

  const chip = (c: Omit<Chip, 'shake'> | null) => {
    const key = c ? `${c.tone}|${c.text}|${shake}` : '';
    if (key === chipKey) return;
    chipKey = key;
    latest.current.setChip(c ? { ...c, shake } : null);
  };

  const hide = () => {
    root.visible = false;
    guides.visible = false;
    target = null;
    chip(null);
    if (el.style.cursor === 'crosshair' || el.style.cursor === 'not-allowed') el.style.cursor = '';
  };

  /** A box with outline and floor footprint; w along x, d along z, bottom on the floor. */
  const addBox = (w: number, h: number, d: number, at = new THREE.Vector3()) => {
    const geo = new THREE.BoxGeometry(w, h, d).translate(at.x, at.y + h / 2, at.z);
    const body = new THREE.Mesh(geo, fillMat);
    body.renderOrder = 20;
    shape.add(body);
    const edges = new THREE.LineSegments(new THREE.EdgesGeometry(geo), edgeMat);
    edges.renderOrder = 21;
    shape.add(edges);
    const foot = new THREE.Mesh(new THREE.PlaneGeometry(w + 0.2, d + 0.2).rotateX(-Math.PI / 2).translate(at.x, 0.015, at.z), footMat);
    foot.renderOrder = 19;
    shape.add(foot);
  };

  /** Bay uprights on both long faces and level beams on the front: reads as a rack, not a crate. */
  const addRackLines = (preset: RackPreset, r: Rot) => {
    const len = preset.bays * BAY_W;
    const h = rackHeight(preset.kind, preset.levels);
    const lh = h / preset.levels;
    const pts: number[] = [];
    for (const side of [-RACK_D / 2, RACK_D / 2]) {
      for (let b = 1; b < preset.bays; b++) {
        const x = -len / 2 + b * BAY_W;
        pts.push(x, 0, side, x, h, side);
      }
      for (let l = 1; l < preset.levels; l++) pts.push(-len / 2, l * lh, side, len / 2, l * lh, side);
    }
    const g = new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
    if (r === 90) g.rotateY(Math.PI / 2);
    const lines = new THREE.LineSegments(g, lineMat);
    lines.renderOrder = 21;
    shape.add(lines);
  };

  const buildShape = (t: Placing, layout: Layout) => {
    const key = t.kind === 'rack' ? `r|${t.preset.id}|${rot}` : t.kind === 'fixture' ? `f|${t.fixture}|${rot}` : `d|${layout.depth}`;
    if (key === shapeKey) return;
    shapeKey = key;
    disposeChildren(shape);
    if (t.kind === 'rack') {
      const { w, d } = rackSize({ bays: t.preset.bays, rot });
      addBox(w, rackHeight(t.preset.kind, t.preset.levels), d);
      addRackLines(t.preset, rot);
    } else if (t.kind === 'fixture') {
      const s = FIXTURE_SIZES[t.fixture];
      addBox(rot === 0 ? s.w : s.d, Math.max(s.h, 0.12), rot === 0 ? s.d : s.w);
    } else {
      // The opening in the front wall plus the apron outside it, like the scene draws a dock.
      addBox(DOCK_HALF * 2, 1.1, 0.4);
      const apron = new THREE.Mesh(new THREE.PlaneGeometry(DOCK_HALF * 2, 2.2).rotateX(-Math.PI / 2).translate(0, 0.02, 1.3), footMat);
      apron.renderOrder = 19;
      shape.add(apron);
    }
  };

  const drawGuides = (list: Guide[]) => {
    const key = list.map((g) => `${g.axis}${g.at}:${g.from}:${g.to}`).join('|');
    guides.visible = list.length > 0;
    if (key === guideKey) return;
    guideKey = key;
    disposeChildren(guides);
    for (const g of list) {
      const y = 0.04;
      const pts =
        g.axis === 'x'
          ? [new THREE.Vector3(g.at, y, g.from), new THREE.Vector3(g.at, y, g.to)]
          : [new THREE.Vector3(g.from, y, g.at), new THREE.Vector3(g.to, y, g.at)];
      const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), guideMat);
      line.computeLineDistances();
      line.renderOrder = 22;
      guides.add(line);
    }
  };

  const tone = (t: Tone) => {
    for (const m of [fillMat, footMat, edgeMat, lineMat]) m.color.setHex(TONE_COLOR[t]);
  };

  const placeChip = (cx: number, cy: number) => {
    const c = latest.current.chipEl.current;
    if (!c) return;
    const r = el.getBoundingClientRect();
    const x = cx - r.left;
    const y = cy - r.top;
    // Beside the cursor; on the other side near an edge, and always inside the stage.
    const w = c.offsetWidth;
    const h = c.offsetHeight;
    let left = x + 18;
    if (left + w > r.width - 8) left = x - 14 - w;
    let top = y + 20;
    if (top + h > r.height - 8) top = y - 14 - h;
    c.style.left = `${Math.round(Math.max(8, Math.min(left, r.width - 8 - w)))}px`;
    c.style.top = `${Math.round(Math.max(8, top))}px`;
  };

  const update = (cx: number, cy: number) => {
    const t = placingTool(getTool());
    const layout = latest.current.layout ?? scene.current.layout;
    if (!t || !layout || !scene.current.editing || layout.sites) return hide();
    const p = scene.floorAt(cx, cy);
    if (!p) return hide();
    buildShape(t, layout);
    let x: number;
    let z: number;
    let problem: string | null;
    let note: string | null = null;
    let label: string;
    let lines: Guide[] = [];
    if (t.kind === 'rack') {
      const g = rackGhost(layout, t.preset, p.x, p.z, rot);
      x = g.rack?.x ?? p.x;
      z = g.rack?.z ?? p.z;
      problem = g.problem;
      note = g.note;
      lines = g.guides;
      label = g.rack ? g.rack.code : t.preset.name;
    } else if (t.kind === 'fixture') {
      const g = fixtureGhost(layout, t.fixture, p.x, p.z, rot);
      ({ x, z } = g.fixture);
      problem = g.problem;
      label = FIXTURE_CATALOG[t.fixture].name;
    } else {
      const g = dockGhost(layout, p.x);
      x = g.dock.x;
      z = layout.depth;
      problem = g.problem;
      label = g.dock.label;
    }
    const tn: Tone = problem ? 'bad' : note ? 'warn' : 'ok';
    tone(tn);
    root.position.set(x, 0, z);
    root.visible = true;
    drawGuides(lines);
    target = { tool: t, x, z, rot, problem };
    el.style.cursor = problem ? 'not-allowed' : 'crosshair';
    chip({ tone: tn, text: problem ?? (note ? `${label} · ${note}` : `${label} · לחצו כדי להניח`) });
    placeChip(cx, cy);
  };

  const refresh = () => (last ? update(last.x, last.y) : hide());

  const place = (keep: boolean) => {
    const st = latest.current;
    const layout = st.layout;
    const t = target;
    if (!layout || !t) return;
    if (t.problem) {
      shake += 1;
      chip({ tone: 'bad', text: t.problem });
      return;
    }
    let sel: Selection = null;
    let ok = false;
    if (t.tool.kind === 'rack') {
      const id = `r-${crypto.randomUUID().slice(0, 8)}`;
      ok = st.apply(placeRackAt(layout, t.tool.preset, t.x, t.z, t.rot, id, true));
      sel = { kind: 'rack', id };
    } else if (t.tool.kind === 'fixture') {
      const id = newFixtureId();
      ok = st.apply(placeFixtureAt(layout, t.tool.fixture, t.x, t.z, t.rot, id));
      sel = { kind: 'fixture', id };
    } else ok = st.apply(placeDockAt(layout, t.x));
    if (!ok) return;
    if (keep) return; // the layout prop changes next render; the hook refreshes the ghost then
    setTool(SELECT);
    hide();
    if (sel) st.setSelection(sel);
  };

  const onLeave = () => {
    last = null;
    hide();
  };
  el.addEventListener('pointerleave', onLeave);

  latest.current.api.current = {
    rotate() {
      rot = rot === 0 ? 90 : 0;
      refresh();
    },
    refresh,
    fitChip() {
      if (last) placeChip(last.x, last.y);
    },
  };

  return {
    pointerMove(e) {
      last = { x: e.clientX, y: e.clientY };
      if (!placingTool(getTool())) {
        if (root.visible) hide();
        return false;
      }
      update(e.clientX, e.clientY);
      return true; // no rack hover card or grab cursor while placing
    },
    pointerDown(e, pick) {
      if (!placingTool(getTool())) return false;
      down = { x: e.clientX, y: e.clientY };
      // Over a rack, take the press so it does not start dragging that rack; elsewhere let it
      // through so a press-and-move still orbits the camera.
      return pick.rackId !== null;
    },
    pointerUp(e) {
      const d = down;
      down = null;
      if (!d || !placingTool(getTool())) return false;
      if (e.button === 0 && Math.hypot(e.clientX - d.x, e.clientY - d.y) <= 5) {
        update(e.clientX, e.clientY);
        place(e.shiftKey);
      }
      return true;
    },
    contextMenu() {
      if (placingTool(getTool())) {
        setTool(SELECT);
        hide();
      }
    },
    dispose() {
      el.removeEventListener('pointerleave', onLeave);
      if (latest.current.api.current?.refresh === refresh) latest.current.api.current = null;
      hide();
      disposeChildren(shape);
      disposeChildren(guides);
      scene.three.scene.remove(root);
      scene.three.scene.remove(guides);
      for (const m of [fillMat, footMat, edgeMat, lineMat, guideMat]) m.dispose();
    },
  };
}

/* ── The bar ───────────────────────────────────────────────────────────── */

const FIXTURE_ICON: Record<FixtureKind, LucideIcon> = {
  office: Briefcase,
  kitchen: Coffee,
  restroom: Bath,
  packing: Package,
  scale: Scale,
  charging: BatteryCharging,
  recycling: Recycle,
  pillar: Cylinder,
  stairs: DoorStairwell,
  door: DoorClosed,
  fire: FireExtinguisher,
  sign: Signpost,
};

const TOOLS: { id: string; name: string; key: string; icon: LucideIcon; tool: () => BuildTool; is: (t: BuildTool) => boolean }[] = [
  { id: 'select', name: 'בחירה', key: 'V', icon: MousePointer2, tool: () => SELECT, is: (t) => t.kind === 'select' },
  {
    id: 'brush',
    name: 'מברשת מוצרים',
    key: 'B',
    icon: Paintbrush,
    tool: () => {
      const t = getTool();
      return t.kind === 'brush' ? t : { kind: 'brush', itemId: null };
    },
    is: (t) => t.kind === 'brush',
  },
  { id: 'eraser', name: 'מחק שיבוץ', key: 'E', icon: Eraser, tool: () => ({ kind: 'eraser' }), is: (t) => t.kind === 'eraser' },
];

/** What can be built, by category: each opens its catalog above the bar. */
const TABS: { id: Tab; name: string; icon: LucideIcon }[] = [
  { id: 'racks', name: 'מדפים', icon: Rows3 },
  { id: 'furniture', name: 'ריהוט', icon: Armchair },
  { id: 'docks', name: 'רמפות', icon: Truck },
];

const fmt = (n: number) => String(Math.round(n * 10) / 10);

/** A front elevation of the preset: its bays and levels at a glance. */
function RackGlyph({ preset }: { preset: RackPreset }) {
  const W = 44;
  const H = 30;
  const bw = (W - 4) / preset.bays;
  if (preset.kind === 'floor') {
    const s = Math.min(bw - 2, 9);
    return (
      <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} aria-hidden className="bb-glyph">
        <line x1="1" y1={H - 1.5} x2={W - 1} y2={H - 1.5} className="bb-g-floor" />
        {Array.from({ length: preset.bays }, (_, b) =>
          Array.from({ length: preset.levels }, (_, l) => (
            <rect key={`${b}-${l}`} x={2 + b * bw + (bw - s) / 2} y={H - 3 - (l + 1) * (s + 1)} width={s} height={s} rx="1" className="bb-g-box" />
          )),
        )}
      </svg>
    );
  }
  const lh = (H - 4) / preset.levels;
  return (
    <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} aria-hidden className="bb-glyph">
      {Array.from({ length: preset.levels }, (_, l) =>
        Array.from({ length: preset.bays }, (_, b) => (
          <rect key={`${b}-${l}`} x={2.5 + b * bw} y={H - 2 - (l + 1) * lh + 1.2} width={bw - 1.5} height={lh - 2.4} rx="0.6" className="bb-g-box" />
        )),
      )}
      {Array.from({ length: preset.levels + 1 }, (_, l) => (
        <line key={`l${l}`} x1="1.5" x2={W - 1.5} y1={H - 2 - l * lh} y2={H - 2 - l * lh} className="bb-g-beam" />
      ))}
      <line x1="1.5" x2="1.5" y1="1" y2={H - 1} className="bb-g-post" />
      <line x1={W - 1.5} x2={W - 1.5} y1="1" y2={H - 1} className="bb-g-post" />
    </svg>
  );
}

function Card({
  name,
  size,
  sizeLabel,
  icon,
  active,
  onPick,
}: {
  name: string;
  size: string;
  sizeLabel: string;
  icon: ReactNode;
  active: boolean;
  onPick: () => void;
}) {
  return (
    <button
      type="button"
      className="bb-card"
      aria-pressed={active}
      aria-label={`${name}, ${sizeLabel}`}
      title={`${name} — ${sizeLabel}. לחצו ואז הניחו על הרצפה`}
      onClick={onPick}
    >
      <span className="bb-card-icon">{icon}</span>
      <span className="bb-card-name">{name}</span>
      <span className="bb-card-size ltr">{size}</span>
    </button>
  );
}

/** A mouse wheel scrolls the card strip sideways (RTL: forward is to the left). */
const wheel = (e: WheelEvent<HTMLDivElement>) => {
  const el = e.currentTarget;
  if (el.scrollWidth <= el.clientWidth || Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;
  el.scrollBy({ left: -e.deltaY });
};

function Tray({ tab, tool, layout }: { tab: Tab; tool: BuildTool; layout: Layout }) {
  const pick = (t: BuildTool) => setTool(tool.kind === t.kind && JSON.stringify(tool) === JSON.stringify(t) ? SELECT : t);
  if (tab === 'racks')
    return (
      <div className="bb-tray wh-float" role="group" onWheel={wheel} aria-label="מדפים">
        {RACK_PRESETS.map((p) => {
          const { w } = rackSize({ bays: p.bays, rot: 0 });
          return (
            <Card
              key={p.id}
              name={p.name}
              size={`${p.bays} × ${p.levels}`}
              sizeLabel={`${p.bays} תאים × ${p.levels} ${p.levels === 1 ? 'קומה' : 'קומות'}, ${fmt(w)} מ׳`}
              icon={<RackGlyph preset={p} />}
              active={tool.kind === 'rack' && tool.preset.id === p.id}
              onPick={() => pick({ kind: 'rack', preset: p })}
            />
          );
        })}
      </div>
    );
  if (tab === 'furniture')
    return (
      <div className="bb-tray wh-float" role="group" onWheel={wheel} aria-label="ריהוט">
        {FIXTURE_CATEGORIES.map((c) => (
          <div key={c.id} className="bb-group">
            <span className="bb-group-name">{c.name}</span>
            <div className="bb-group-cards">
              {FIXTURE_KINDS.filter((k) => FIXTURE_CATALOG[k].category === c.id).map((k) => {
                const s = FIXTURE_SIZES[k];
                const Icon = FIXTURE_ICON[k];
                return (
                  <Card
                    key={k}
                    name={FIXTURE_CATALOG[k].name}
                    size={`${fmt(s.w)} × ${fmt(s.d)}`}
                    sizeLabel={`${fmt(s.w)} × ${fmt(s.d)} מ׳`}
                    icon={<Icon className="size-5" strokeWidth={1.75} aria-hidden />}
                    active={tool.kind === 'fixture' && tool.fixture === k}
                    onPick={() => pick({ kind: 'fixture', fixture: k })}
                  />
                );
              })}
            </div>
          </div>
        ))}
      </div>
    );
  return (
    <div className="bb-tray wh-float" role="group" onWheel={wheel} aria-label="רמפות">
      <Card
        name="רמפת העמסה"
        size={`${DOCK_HALF * 2} מ׳`}
        sizeLabel={`פתח של ${DOCK_HALF * 2} מ׳ בקיר הקדמי`}
        icon={<Truck className="size-5" strokeWidth={1.75} aria-hidden />}
        active={tool.kind === 'dock'}
        onPick={() => pick({ kind: 'dock' })}
      />
      <p className="bb-tray-note">
        הרמפה נצמדת לקיר הקדמי. יש כרגע {layout.docks.length === 1 ? 'רמפה אחת' : `${layout.docks.length} רמפות`}.
      </p>
    </div>
  );
}

function Hint({ tool }: { tool: BuildTool }) {
  const k = (key: string, text: string) => (
    <span className="bb-hint-item">
      <Kbd>{key}</Kbd> {text}
    </span>
  );
  if (placingTool(tool))
    return (
      <span className="bb-hint">
        {tool.kind !== 'dock' && k('R', 'סיבוב')}
        {k('Shift', 'המשך להניח')}
        {k('Esc', 'ביטול')}
      </span>
    );
  if (tool.kind === 'select')
    return (
      <span className="bb-hint">
        <span className="bb-hint-item">גררו מדף כדי להזיז</span>
        {k('R', 'סיבוב')}
        {k('Del', 'הסרה')}
      </span>
    );
  return <span className="bb-hint">{k('Esc', 'חזרה לבחירה')}</span>;
}

function BuildBar({ tool, tab, setTab, layout }: { tool: BuildTool; tab: Tab | null; setTab: (t: Tab | null) => void; layout: Layout }) {
  return (
    <div className="bb-wrap">
      <div role="toolbar" aria-label="סרגל בנייה" className="bb wh-float">
        {tab && <Tray tab={tab} tool={tool} layout={layout} />}
        <div className="bb-row">
          <div className="bb-tools">
            {TOOLS.map((t) => {
              const Icon = t.icon;
              return (
                <button
                  key={t.id}
                  type="button"
                  className="bb-tool"
                  aria-pressed={t.is(tool)}
                  aria-label={t.name}
                  aria-keyshortcuts={t.key}
                  title={`${t.name} (${t.key})`}
                  onClick={() => {
                    const next = t.tool();
                    // A catalog tray and a painting tool are never open together.
                    if (next.kind === 'brush' || next.kind === 'eraser') setTab(null);
                    setTool(next);
                  }}
                >
                  <Icon className="size-[18px]" strokeWidth={1.85} aria-hidden />
                </button>
              );
            })}
          </div>
          <span className="bb-sep" aria-hidden />
          <div className="bb-tabs">
            {TABS.map((t) => (
              <button
                key={t.id}
                type="button"
                className="bb-tab"
                aria-label={t.name}
                title={t.name}
                aria-expanded={tab === t.id}
                data-has-tool={
                  (t.id === 'racks' && tool.kind === 'rack') || (t.id === 'furniture' && tool.kind === 'fixture') || (t.id === 'docks' && tool.kind === 'dock')
                    ? ''
                    : undefined
                }
                onClick={() => {
                  const next = tab === t.id ? null : t.id;
                  setTab(next);
                  // Opening a catalog drops a painting tool, so one tool is armed at a time.
                  if (next && (tool.kind === 'brush' || tool.kind === 'eraser' || tool.kind === 'zone')) setTool(SELECT);
                }}
              >
                <t.icon className="size-[18px]" strokeWidth={1.85} aria-hidden />
                <span className="bb-tab-label">{t.name}</span>
              </button>
            ))}
            {/* Zones are drawn, not picked from a catalog: the category arms the drawing tool. */}
            <button
              type="button"
              className="bb-tab"
              aria-label="צייר אזור"
              aria-keyshortcuts="Z"
              title="צייר אזור (Z)"
              aria-pressed={tool.kind === 'zone'}
              onClick={() => {
                setTab(null);
                setTool(tool.kind === 'zone' ? SELECT : { kind: 'zone' });
              }}
            >
              <Pentagon className="size-[18px]" strokeWidth={1.85} aria-hidden />
              <span className="bb-tab-label">אזור</span>
            </button>
          </div>
          <Hint tool={tool} />
        </div>
      </div>
    </div>
  );
}

/* ── The module ────────────────────────────────────────────────────────── */

/** Build module "build-bar": the build catalog bar and the placement ghost (edit mode only). */
export function useBuildBar(ctx: LabCtx): LabOutput {
  const tool = useTool();
  const active = ctx.editing && Boolean(ctx.layout) && !ctx.layout?.sites;
  const [tab, setTab] = useState<Tab | null>(null);
  const [chip, setChip] = useState<Chip | null>(null);
  const chipEl = useRef<HTMLDivElement | null>(null);
  const api = useRef<Api | null>(null);
  useSceneExt<State>(ctx.scene, active, { layout: ctx.layout, apply: ctx.apply, setSelection: ctx.setSelection, setChip, chipEl, api }, makeExt);

  // The ghost follows the tool and the layout (a Shift+click placement changes the layout under it).
  useEffect(() => api.current?.refresh(), [tool, ctx.layout]);
  useLayoutEffect(() => api.current?.fitChip(), [chip]);
  useEffect(() => {
    if (active) return;
    setChip(null);
    setTab(null);
  }, [active]);

  if (!active || !ctx.layout) return {};
  const placing = placingTool(tool);
  return {
    onKey(e) {
      if (e.ctrlKey || e.metaKey || e.altKey) return false;
      const t = getTool();
      if (e.key === 'Escape') {
        if (t.kind === 'select') return false;
        setTool(SELECT);
        return true;
      }
      // Physical keys, so the shortcuts also work on a Hebrew keyboard layout.
      const byKey: Record<string, BuildTool | undefined> = {
        KeyV: SELECT,
        KeyZ: { kind: 'zone' },
        KeyB: t.kind === 'brush' ? t : { kind: 'brush', itemId: null },
        KeyE: { kind: 'eraser' },
      };
      if (e.code === 'KeyR' && placingTool(t)) {
        if (t.kind !== 'dock') api.current?.rotate();
        return true;
      }
      const next = byKey[e.code];
      if (!next || e.shiftKey) return false;
      e.preventDefault();
      setTool(next);
      return true;
    },
    legend: <BuildBar tool={tool} tab={tab} setTab={setTab} layout={ctx.layout} />,
    overlay: (
      <div
        ref={chipEl}
        role="status"
        aria-label="מצב הצבה"
        className={cx('bb-chip', (!placing || !chip) && 'is-hidden')}
        data-tone={chip?.tone}
        key="bb-chip"
      >
        <span key={chip?.shake} className={cx('bb-chip-in', chip?.shake ? 'is-shake' : false)}>
          {chip?.text}
        </span>
      </div>
    ),
  };
}
