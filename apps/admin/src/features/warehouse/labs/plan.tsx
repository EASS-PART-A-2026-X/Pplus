import { Layers } from 'lucide-react';
import { useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { Modal, ModalClose } from '@/components/overlay';
import { Button, Chip } from '@/components/ui';
import { LEVEL_H, distribute, footprint, type Rack } from '../model';
import type { SceneExt, WarehouseScene } from '../scene';
import { planDiff, type PlanDiff } from '../tools';
import type { LabCtx, LabOutput } from './registry';
import { useSceneExt } from './use-scene-ext';

/*
 * Lab "plan": a blueprint layer over an edit session. Compares the layout as it is now with the
 * layout at edit start (tools.planDiff) and
 *   - draws it on the floor: removed racks as red boxes at their old place, moved racks as a grey
 *     ghost with an arrow to the new place, added racks as a green floor outline, resized racks
 *     as an amber box (toggle "הצג שינויים" in the edit toolbar, with a count);
 *   - shows a summary before saving, including how many stocked pallets would have to move.
 */

const RED = 0xa32d2d;
const GREY = 0x4a5660;
const GREEN = 0x0f6e56;
const AMBER = 0xb9770e;

const rackHeight = (r: Rack) => (r.kind === 'rack' ? r.levels * LEVEL_H + 0.15 : Math.max(0.3, r.levels * 1.05));

function makeExt(scene: WarehouseScene, latest: { current: PlanDiff | null }): SceneExt {
  const root = new THREE.Group();
  root.name = 'lab-plan';
  scene.three.scene.add(root);
  const unitEdges = new THREE.EdgesGeometry(new THREE.BoxGeometry(1, 1, 1));
  const lineMat = (color: number, opacity = 1) =>
    new THREE.LineBasicMaterial({ color, transparent: opacity < 1, opacity, depthWrite: false });
  const mats = {
    removed: lineMat(RED),
    ghost: lineMat(GREY, 0.65),
    arrow: lineMat(GREY, 0.9),
    added: lineMat(GREEN),
    resized: lineMat(AMBER),
  };
  const fillMat = new THREE.MeshBasicMaterial({ color: RED, transparent: true, opacity: 0.1, depthWrite: false });
  const plane = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
  let drawn: PlanDiff | null | undefined;

  const clear = () => {
    for (const o of [...root.children]) {
      root.remove(o);
      if (o instanceof THREE.LineSegments && o.geometry !== unitEdges) o.geometry.dispose();
    }
  };

  /** An outline box around a rack's footprint, `h` tall (0 = a rectangle on the floor). */
  const box = (r: Rack, mat: THREE.LineBasicMaterial, h: number, pad = 0.06) => {
    const fp = footprint(r);
    if (h <= 0) {
      const y = 0.03;
      const [a, b, c, d] = [fp.minX - pad, fp.maxX + pad, fp.minZ - pad, fp.maxZ + pad];
      const pts = [a, y, c, b, y, c, b, y, c, b, y, d, b, y, d, a, y, d, a, y, d, a, y, c];
      root.add(new THREE.LineSegments(new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(pts, 3)), mat));
      return;
    }
    const e = new THREE.LineSegments(unitEdges, mat);
    e.scale.set(fp.maxX - fp.minX + pad * 2, h, fp.maxZ - fp.minZ + pad * 2);
    e.position.set((fp.minX + fp.maxX) / 2, h / 2 + 0.01, (fp.minZ + fp.maxZ) / 2);
    root.add(e);
  };

  const arrow = (from: Rack, to: Rack) => {
    const dx = to.x - from.x;
    const dz = to.z - from.z;
    const len = Math.hypot(dx, dz);
    if (len < 0.05) return; // rotated in place: the ghost box says enough
    const y = 0.05;
    const ux = dx / len;
    const uz = dz / len;
    const head = Math.min(0.6, len * 0.4);
    const bx = to.x - ux * head;
    const bz = to.z - uz * head;
    const px = -uz * head * 0.55;
    const pz = ux * head * 0.55;
    const pts = [from.x, y, from.z, to.x, y, to.z, to.x, y, to.z, bx + px, y, bz + pz, to.x, y, to.z, bx - px, y, bz - pz];
    const l = new THREE.LineSegments(new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(pts, 3)), mats.arrow);
    l.renderOrder = 12;
    root.add(l);
  };

  const draw = (d: PlanDiff | null) => {
    clear();
    if (!d) return;
    for (const r of d.removed) {
      box(r, mats.removed, rackHeight(r));
      const fp = footprint(r);
      const m = new THREE.Mesh(plane, fillMat);
      m.position.set((fp.minX + fp.maxX) / 2, 0.02, (fp.minZ + fp.maxZ) / 2);
      m.scale.set(fp.maxX - fp.minX, 1, fp.maxZ - fp.minZ);
      root.add(m);
    }
    for (const { from, to } of d.moved) {
      box(from, mats.ghost, rackHeight(from));
      arrow(from, to);
    }
    for (const r of d.added) box(r, mats.added, 0, 0.1);
    for (const { to } of d.resized) box(to, mats.resized, rackHeight(to), 0.1);
  };

  return {
    frame() {
      if (drawn === latest.current) return;
      drawn = latest.current;
      draw(drawn);
    },
    dispose() {
      clear();
      scene.three.scene.remove(root);
      unitEdges.dispose();
      plane.dispose();
      fillMat.dispose();
      Object.values(mats).forEach((m) => m.dispose());
    },
  };
}

const racks = (n: number) => (n === 1 ? 'מדף אחד' : `${n} מדפים`);
const slots = (n: number) => (n === 1 ? 'תא אחד' : `${n} תאים`);
const changesLabel = (n: number) => (n === 1 ? 'שינוי אחד' : `${n} שינויים`);

/** Lab "plan": what the edit session changes, on the floor and in a summary before saving. */
export function usePlan(ctx: LabCtx, on: boolean): LabOutput {
  const { editStart, layout, items, editing } = ctx;
  const active = on && editing && editStart !== null && layout !== null;
  const diff = useMemo(
    () => (active && editStart && layout ? planDiff(editStart, layout, distribute(editStart, items)) : null),
    [active, editStart, layout, items],
  );
  const [show, setShow] = useState(true);
  const [ask, setAsk] = useState(false);
  const saveRef = useRef<(() => void) | null>(null);
  useSceneExt(ctx.scene, active && show, diff, makeExt);

  if (!active || !diff) return {};

  const rows: [string, string][] = (
    [
      ['נוספו', diff.added.length, racks],
      ['הוסרו', diff.removed.length, racks],
      ['הוזזו', diff.moved.length, racks],
      ['שונה גודל', diff.resized.length, racks],
      ['שיבוצים שהשתנו', diff.reassigned.length, slots],
    ] as const
  )
    .filter(([, n]) => n > 0)
    .map(([label, n, fmt]) => [label, fmt(n)]);
  const stockN = diff.stockSlots.length;

  return {
    editToolbar: (
      <>
        <span className="inline-flex items-center gap-1.5">
          <Button
            variant="quiet"
            aria-pressed={show}
            title="הצגת מה השתנה מאז תחילת העריכה"
            icon={<Layers className="size-4" />}
            onClick={() => setShow((s) => !s)}
            className="aria-pressed:bg-mist aria-pressed:text-ink"
          >
            הצג שינויים
          </Button>
          <span data-testid="plan-count" aria-live="polite">
            <Chip tone={diff.count ? (stockN ? 'signal' : 'bag') : 'neutral'}>{diff.count ? changesLabel(diff.count) : 'אין שינויים'}</Chip>
          </span>
        </span>
        <Modal open={ask} onOpenChange={setAsk} title="סיכום שינויים בפריסה" width={460}>
          <dl className="divide-y divide-line text-[15px]">
            {rows.map(([label, value]) => (
              <div key={label} className="flex items-baseline justify-between gap-4 py-2">
                <dt className="text-ink-2">{label}</dt>
                <dd className="tnum font-medium text-ink">{value}</dd>
              </div>
            ))}
          </dl>
          {stockN > 0 && (
            <p role="note" className="mt-3 rounded-s bg-signal-tint px-3 py-2 text-[14px] text-signal">
              {stockN === 1 ? 'משטח אחד עם סחורה יצטרך לזוז פיזית' : `${stockN} משטחים עם סחורה יצטרכו לזוז פיזית`}
            </p>
          )}
          <div className="mt-6 flex flex-row-reverse flex-wrap justify-start gap-2">
            <Button
              variant="primary"
              onClick={() => {
                setAsk(false);
                saveRef.current?.();
                saveRef.current = null;
              }}
            >
              שמור פריסה
            </Button>
            <ModalClose asChild>
              <Button variant="quiet">חזרה לעריכה</Button>
            </ModalClose>
          </div>
        </Modal>
      </>
    ),
    interceptSave: (save) => {
      if (diff.count === 0) return false;
      saveRef.current = save;
      setAsk(true);
      return true;
    },
  };
}
