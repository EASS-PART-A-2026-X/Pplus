import { Armchair, Pencil, RotateCw, Trash2, X } from 'lucide-react';
import { useEffect, useState, type KeyboardEvent } from 'react';
import * as THREE from 'three';
import { CSS2DObject } from 'three/addons/renderers/CSS2DRenderer.js';
import { Button, IconButton, Input } from '@/components/ui';
import { FIXTURE_CATALOG, fixtureName, fixtureProblem, moveFixture, relabelFixture, removeFixture, rotateFixture } from '../fixtures';
import { FIXTURE_SIZES, fixtureBox, snap, type Fixture, type Layout } from '../model';
import { SCENE_COLORS, type SceneExt, type WarehouseScene } from '../scene';
import type { LabCtx, LabOutput } from '../labs/registry';
import { useSceneExt } from '../labs/use-scene-ext';
import { getTool } from './tool';
import { buildModel, createKit, labelHeight } from './furniture-models';
import './furniture.css';

/*
 * Build module "furniture": draws the layout's fixtures (offices, tables, pillars, signs …) in
 * every mode, lets people pick them, and in edit mode move (drag or arrows), rotate (R) and
 * remove (Delete) them. Placing a new one is the build bar's job (build/tool.ts).
 *
 * Picking: a fixture is chosen only when it is nearer than any rack under the pointer. In view
 * mode the press is left to the camera (so a drag still orbits) and claimed on a still release;
 * in edit mode a press on a fixture starts a move.
 */

const CLICK_PX = 5;
const PAD = 0.08;

/** Grid step a kind snaps to (same rule as fixtures.ts: small kinds 0.25 m). */
const stepOf = (f: Pick<Fixture, 'kind'>) => (FIXTURE_SIZES[f.kind].w < 1 ? 0.25 : 0.5);

/** "4 × 3" — the footprint as it stands (rotation applied), metres. */
function sizeText(f: Pick<Fixture, 'kind' | 'rot'>) {
  const s = FIXTURE_SIZES[f.kind];
  const [w, d] = f.rot === 0 ? [s.w, s.d] : [s.d, s.w];
  const n = (v: number) => String(Math.round(v * 100) / 100);
  return `${n(w)} × ${n(d)}`;
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

interface DragNote {
  x: number;
  y: number;
  problem: string | null;
}

interface State {
  ctx: LabCtx;
  setNote: (n: DragNote | null) => void;
}

function makeExt(scene: WarehouseScene, latest: { current: State }): SceneExt {
  const { scene: root3, camera, renderer } = scene.three;
  const kit = createKit();
  const root = new THREE.Group();
  root.name = 'build-furniture';
  root3.add(root);

  const hitMat = new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false });
  const outline = new THREE.LineSegments(kit.edges, new THREE.LineBasicMaterial({ color: SCENE_COLORS.focus, depthTest: false, transparent: true }));
  outline.renderOrder = 11;
  outline.visible = false;
  const outlineFloor = new THREE.Mesh(kit.plane, kit.flat(SCENE_COLORS.focus, 0.14));
  outlineFloor.renderOrder = 2;
  outlineFloor.visible = false;
  const footMat = new THREE.MeshBasicMaterial({ color: SCENE_COLORS.ok, transparent: true, opacity: 0.25, depthWrite: false });
  const foot = new THREE.Mesh(kit.plane, footMat);
  foot.renderOrder = 3;
  foot.visible = false;
  root3.add(outline, outlineFloor, foot);

  const groups = new Map<string, THREE.Group>();
  const labels = new Map<string, HTMLElement>();
  let hitboxes: THREE.Mesh[] = [];
  let builtFrom: Fixture[] | undefined | null = null;
  let shownSel = '';
  const raycaster = new THREE.Raycaster();
  const ndc = new THREE.Vector2();
  const floor = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);

  let down: { x: number; y: number } | null = null;
  let drag: { id: string; offX: number; offZ: number; startX: number; startZ: number; x: number; z: number; problem: string | null } | null = null;

  const layoutNow = (): Layout | null => scene.current.layout;
  const selectedId = () => {
    const s = latest.current.ctx.selection;
    return s?.kind === 'fixture' ? s.id : null;
  };

  const clear = () => {
    for (const g of groups.values()) {
      g.traverse((o) => {
        if (o instanceof CSS2DObject) o.element.remove();
      });
      root.remove(g);
    }
    groups.clear();
    labels.clear();
    hitboxes = [];
  };

  const build = (list: Fixture[]) => {
    clear();
    for (const f of list) {
      const g = buildModel(f.kind, FIXTURE_CATALOG[f.kind].color, kit);
      g.position.set(f.x, 0, f.z);
      g.rotation.y = f.rot === 90 ? -Math.PI / 2 : 0;
      g.userData.fixtureId = f.id;
      const s = FIXTURE_SIZES[f.kind];
      const hit = new THREE.Mesh(kit.box, hitMat);
      const h = Math.max(s.h, 0.4);
      hit.scale.set(s.w + 0.1, h + 0.05, s.d + 0.1);
      hit.position.y = h / 2;
      hit.userData.fixtureId = f.id;
      g.add(hit);
      hitboxes.push(hit);
      if (FIXTURE_CATALOG[f.kind].labelled) {
        const tag = scene.makeLabel(`wh-fixture${f.kind === 'sign' ? ' is-sign' : ''}`, esc(fixtureName(f)), new THREE.Vector3(0, labelHeight(f.kind), 0));
        tag.userData.fixtureTag = f.id;
        g.add(tag);
        labels.set(f.id, tag.element);
      }
      root.add(g);
      groups.set(f.id, g);
    }
    shownSel = '\u0000'; // force the outline to be redrawn
  };

  /** Outline around the selected fixture (or hidden). */
  const drawOutline = () => {
    const id = selectedId();
    const g = id ? groups.get(id) : undefined;
    const f = id ? layoutNow()?.fixtures?.find((o) => o.id === id) : undefined;
    for (const [fid, el] of labels) el.classList.toggle('is-active', fid === id);
    if (!g || !f) {
      outline.visible = outlineFloor.visible = false;
      return;
    }
    const b = fixtureBox({ ...f, x: g.position.x, z: g.position.z });
    const h = Math.max(FIXTURE_SIZES[f.kind].h, 0.3);
    outline.scale.set(b.maxX - b.minX + PAD * 2, h + PAD, b.maxZ - b.minZ + PAD * 2);
    outline.position.set((b.minX + b.maxX) / 2, (h + PAD) / 2, (b.minZ + b.maxZ) / 2);
    outlineFloor.scale.set(b.maxX - b.minX + PAD * 2, 1, b.maxZ - b.minZ + PAD * 2);
    outlineFloor.position.set(outline.position.x, 0.012, outline.position.z);
    outline.visible = outlineFloor.visible = !drag;
  };

  const ray = (e: PointerEvent) => {
    const r = renderer.domElement.getBoundingClientRect();
    ndc.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    raycaster.setFromCamera(ndc, camera);
  };

  /** The fixture under the pointer when nothing on a rack is nearer. */
  const hitFixture = (e: PointerEvent): string | null => {
    if (!hitboxes.length) return null;
    ray(e);
    const hit = raycaster.intersectObjects(hitboxes, false)[0];
    if (!hit) return null;
    const layout = layoutNow();
    if (layout) {
      const racks = layout.racks.map((r) => scene.rackObject(r.id)).filter((o): o is THREE.Group => !!o && o.visible && !o.userData.noPick);
      const near = raycaster
        .intersectObjects(racks, true)
        .find((h) => h.object instanceof THREE.Mesh && h.object.visible && !h.object.userData.noPick);
      if (near && near.distance < hit.distance) return null;
    }
    return hit.object.userData.fixtureId as string;
  };

  const floorAt = (e: PointerEvent) => {
    ray(e);
    return raycaster.ray.intersectPlane(floor, new THREE.Vector3());
  };

  const plainLeft = (e: PointerEvent) => e.button === 0 && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey;

  const endDrag = (snapBack: boolean) => {
    if (!drag) return;
    const g = groups.get(drag.id);
    if (g && snapBack) g.position.set(drag.startX, 0, drag.startZ);
    drag = null;
    foot.visible = false;
    latest.current.setNote(null);
    renderer.domElement.style.cursor = '';
    drawOutline();
  };

  return {
    frame() {
      const fixtures = layoutNow()?.fixtures;
      if (fixtures !== builtFrom) {
        if (drag) endDrag(false);
        builtFrom = fixtures;
        build(fixtures ?? []);
      }
      const key = `${selectedId() ?? ''}`;
      if (key !== shownSel) {
        shownSel = key;
        drawOutline();
      }
    },
    cursor(e) {
      if (drag) return 'grabbing';
      if (!hitFixture(e)) return undefined;
      return latest.current.ctx.editing && getTool().kind === 'select' ? 'grab' : 'pointer';
    },
    pointerDown(e) {
      down = plainLeft(e) ? { x: e.clientX, y: e.clientY } : null;
      const { ctx } = latest.current;
      if (!down || !ctx.editing || getTool().kind !== 'select') return false;
      const id = hitFixture(e);
      const f = id ? layoutNow()?.fixtures?.find((o) => o.id === id) : undefined;
      const p = f && floorAt(e);
      if (!f || !p) return false;
      drag = { id: f.id, offX: f.x - p.x, offZ: f.z - p.z, startX: f.x, startZ: f.z, x: f.x, z: f.z, problem: null };
      ctx.setSelection({ kind: 'fixture', id: f.id });
      renderer.domElement.style.cursor = 'grabbing';
      return true;
    },
    pointerMove(e) {
      if (!drag) return false;
      const layout = layoutNow();
      const f = layout?.fixtures?.find((o) => o.id === drag!.id);
      const g = groups.get(drag.id);
      const p = floorAt(e);
      if (!layout || !f || !g || !p) return true;
      const step = stepOf(f);
      const x = snap(p.x + drag.offX, step);
      const z = snap(p.z + drag.offZ, step);
      if (x === drag.x && z === drag.z && foot.visible) return true;
      drag.x = x;
      drag.z = z;
      g.position.set(x, 0, z);
      const moved = { ...f, x, z };
      drag.problem = fixtureProblem(layout, moved);
      const b = fixtureBox(moved);
      foot.scale.set(b.maxX - b.minX + 0.2, 1, b.maxZ - b.minZ + 0.2);
      foot.position.set(x, 0.015, z);
      footMat.color.set(drag.problem ? SCENE_COLORS.bad : SCENE_COLORS.ok);
      foot.visible = true;
      outline.visible = outlineFloor.visible = false;
      const s = scene.toScreen(new THREE.Vector3(x, 0, b.maxZ));
      latest.current.setNote({ x: s.x, y: s.y, problem: drag.problem });
      return true;
    },
    pointerUp(e) {
      const start = down;
      down = null;
      if (drag) {
        const { id, x, z, startX, startZ, problem } = drag;
        const moved = Math.abs(x - startX) > 0.001 || Math.abs(z - startZ) > 0.001;
        if (!moved) {
          endDrag(true);
          return true;
        }
        const layout = layoutNow();
        if (problem || !layout) {
          endDrag(true);
          return true;
        }
        const ok = latest.current.ctx.apply(moveFixture(layout, id, x, z));
        endDrag(!ok);
        return true;
      }
      if (!start || !plainLeft(e) || Math.hypot(e.clientX - start.x, e.clientY - start.y) > CLICK_PX) return false;
      const { ctx } = latest.current;
      if (ctx.editing && getTool().kind !== 'select') return false;
      const id = hitFixture(e);
      if (!id) return false;
      ctx.setSelection({ kind: 'fixture', id });
      return true;
    },
    dispose() {
      endDrag(true);
      clear();
      root3.remove(root, outline, outlineFloor, foot);
      hitMat.dispose();
      footMat.dispose();
      (outline.material as THREE.Material).dispose();
      kit.dispose();
    },
  };
}

/* ── Side panel ────────────────────────────────────────────────────────── */

function LabelField({ fixture, onCommit }: { fixture: Fixture; onCommit: (v: string) => void }) {
  const [v, setV] = useState(fixture.label ?? '');
  useEffect(() => setV(fixture.label ?? ''), [fixture.id, fixture.label]);
  const commit = () => {
    if (v.trim() !== (fixture.label ?? '')) onCommit(v);
  };
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={`fx-label-${fixture.id}`} className="text-[13px] font-medium text-ink-2">
        {fixture.kind === 'sign' ? 'הכיתוב על השלט' : 'שם'}
      </label>
      <Input
        id={`fx-label-${fixture.id}`}
        value={v}
        maxLength={40}
        placeholder={FIXTURE_CATALOG[fixture.kind].name}
        onChange={(e) => setV(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            commit();
          } else if (e.key === 'Escape') setV(fixture.label ?? '');
        }}
      />
    </div>
  );
}

function FixturePanel({ ctx, fixture }: { ctx: LabCtx; fixture: Fixture }) {
  const cat = FIXTURE_CATALOG[fixture.kind];
  const layout = ctx.layout!;
  const close = () => ctx.setSelection(null);
  const combined = Boolean(layout.sites);
  return (
    <section className="rounded-m border border-line bg-paper" aria-label={fixtureName(fixture)}>
      <div className="flex items-start justify-between gap-3 border-b border-line px-4 py-3">
        <div className="min-w-0">
          <h2 className="truncate text-title-m font-semibold text-ink">{fixtureName(fixture)}</h2>
          <p className="text-[13px] text-ink-2">
            {cat.name} · <span dir="ltr" className="tnum" data-testid="fixture-size">{sizeText(fixture)}</span> מ׳
          </p>
        </div>
        <IconButton label="סגור וחזור לסקירה" size="s" onClick={close}>
          <X className="size-4" />
        </IconButton>
      </div>
      <div className="flex flex-col gap-4 px-4 py-4">
        {ctx.editing ? (
          <>
            {cat.labelled && (
              <LabelField fixture={fixture} onCommit={(v) => ctx.apply(relabelFixture(layout, fixture.id, v))} />
            )}
            <p className="text-[13px] text-ink-2">גררו במפה כדי להזיז. R לסיבוב, חצים להזזה עדינה, Delete להסרה.</p>
            <div className="flex flex-wrap gap-2">
              <Button size="s" icon={<RotateCw className="size-3.5" />} onClick={() => ctx.apply(rotateFixture(layout, fixture.id))}>
                סובב 90°
              </Button>
              <Button
                size="s"
                variant="danger"
                icon={<Trash2 className="size-3.5" />}
                onClick={() => ctx.apply(removeFixture(layout, fixture.id)) && ctx.setSelection(null)}
              >
                הסר
              </Button>
            </div>
          </>
        ) : combined ? (
          <p className="text-[13px] text-ink-2">כדי להזיז, פתחו את המחסן הזה ועברו לעריכת הפריסה.</p>
        ) : (
          <div className="flex flex-col items-start gap-2">
            <p className="text-[13px] text-ink-2">כדי להזיז, עברו לעריכת הפריסה</p>
            <Button size="s" icon={<Pencil className="size-3.5" />} onClick={ctx.startEdit}>
              ערוך פריסה
            </Button>
          </div>
        )}
      </div>
    </section>
  );
}

/** A quiet list of the layout's furniture: a keyboard path to select one and fly to it. */
function FixtureList({ ctx, list }: { ctx: LabCtx; list: Fixture[] }) {
  const go = (f: Fixture) => {
    ctx.setSelection({ kind: 'fixture', id: f.id });
    const scene = ctx.scene;
    if (!scene) return;
    const { camera, controls } = scene.three;
    const target = new THREE.Vector3(f.x, 0, f.z);
    const off = camera.position.clone().sub(controls.target);
    off.setLength(Math.min(off.length(), 24));
    scene.fly(target.clone().add(off), target);
  };
  return (
    <section className="rounded-m border border-line bg-paper px-4 py-3" aria-label="ריהוט וציוני דרך">
      <div className="mb-2 flex items-baseline justify-between text-[13px] font-medium text-ink-2">
        <span>ריהוט וציוני דרך</span>
        <span className="tnum text-ink-3">{list.length}</span>
      </div>
      <ul className="flex max-h-[130px] flex-wrap gap-1.5 overflow-y-auto">
        {list.map((f) => (
          <li key={f.id}>
            <button type="button" className="wh-fixture-chip" onClick={() => go(f)}>
              <span className="wh-fixture-dot" style={{ background: FIXTURE_CATALOG[f.kind].color }} aria-hidden />
              {fixtureName(f)}
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Build module "furniture": 3D fixtures, picking, moving and the fixture side panel. */
export function useFurniture(ctx: LabCtx): LabOutput {
  const [note, setNote] = useState<DragNote | null>(null);
  useSceneExt<State>(ctx.scene, true, { ctx, setNote }, makeExt);

  const sel = ctx.selection?.kind === 'fixture' ? ctx.selection.id : null;
  const list = ctx.layout?.fixtures ?? [];
  const fixture = sel ? list.find((f) => f.id === sel) : undefined;

  // A removed (or undone) fixture closes its panel.
  const { setSelection } = ctx;
  const missing = sel !== null && ctx.layout !== null && !fixture;
  useEffect(() => {
    if (missing) setSelection(null);
  }, [missing, setSelection]);

  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const layout = ctx.layout;
    if (!ctx.editing || !fixture || !layout) return false;
    if (e.ctrlKey || e.metaKey || e.altKey) return false;
    const step = stepOf(fixture);
    const d: Record<string, [number, number]> = {
      ArrowLeft: [-step, 0],
      ArrowRight: [step, 0],
      ArrowUp: [0, -step],
      ArrowDown: [0, step],
    };
    const move = d[e.key];
    if (move) {
      e.preventDefault();
      ctx.apply(moveFixture(layout, fixture.id, fixture.x + move[0], fixture.z + move[1]));
      return true;
    }
    if (e.code === 'KeyR' || e.key.toLowerCase() === 'r') {
      ctx.apply(rotateFixture(layout, fixture.id));
      return true;
    }
    if (e.key === 'Delete' || e.key === 'Backspace') {
      e.preventDefault();
      if (ctx.apply(removeFixture(layout, fixture.id))) ctx.setSelection(null);
      return true;
    }
    if (e.key === 'Escape') {
      ctx.setSelection(null);
      return true;
    }
    return false;
  };

  return {
    onKey,
    aside: fixture ? <FixturePanel ctx={ctx} fixture={fixture} /> : undefined,
    panelTab: list.length
      ? { id: 'furniture', label: 'ריהוט', icon: Armchair, badge: list.length, tone: 'quiet', content: <FixtureList ctx={ctx} list={list} /> }
      : undefined,
    overlay: note?.problem ? (
      <div className="wh-fixture-note" role="status" style={{ left: note.x, top: note.y }}>
        {note.problem}
      </div>
    ) : undefined,
  };
}
