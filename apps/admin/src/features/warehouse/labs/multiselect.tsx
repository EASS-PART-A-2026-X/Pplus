import {
  AlignCenterHorizontal,
  AlignCenterVertical,
  AlignEndHorizontal,
  AlignEndVertical,
  AlignHorizontalDistributeCenter,
  AlignStartHorizontal,
  AlignStartVertical,
  AlignVerticalDistributeCenter,
  Pencil,
  RotateCw,
  Scan,
  SquareDashedMousePointer,
  Trash2,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import * as THREE from 'three';
import { BidiText } from '@/components/bidi';
import { Button, IconButton } from '@/components/ui';
import { cx } from '@/lib/cx';
import { fmtCells, fmtNum, fmtQty } from '@/lib/format';
import {
  BAY_W,
  LEVEL_H,
  RACK_D,
  SNAP,
  fillOf,
  footprint,
  parseSlotKey,
  type Item,
  type Layout,
  type Rack,
  type StockMap,
} from '../model';
import { SCENE_COLORS, type Selection, type WarehouseScene } from '../scene';
import { alignRacks, distributeRacks, dragRacks, moveRacks, removeRacks, rotateRacks, type AlignEdge } from '../tools';
import { getTool } from '../build/tool';
import type { LabCtx, LabOutput } from './registry';
import { useSceneExt } from './use-scene-ext';

/*
 * Multi-select: several racks at once, in the map and in edit mode, with mouse, keyboard or touch.
 *  - Mouse: Shift/Ctrl+click toggles a rack, Shift+drag on the floor draws a box, Ctrl+A takes all.
 *  - Touch (and mouse): the "בחירה מרובה" button under the zoom controls, or a long press on a
 *    rack, turns on select mode: taps toggle racks, a one-finger drag draws a box, two fingers still
 *    pan and zoom the map.
 * The side panel then shows the group (cells, fill, the products in it). In edit mode the group
 * moves, rotates, aligns, spreads and is removed as one; dragging any selected rack carries the rest.
 */

interface Live {
  sel: string[];
  layout: Layout | null;
  editing: boolean;
  mode: boolean;
  selection: Selection;
  commit: (ids: string[]) => void;
  enterMode: () => void;
}

const rackHeight = (r: Rack) => (r.kind === 'rack' ? r.levels * LEVEL_H + 0.15 : r.levels * 1.05);

function makeExt(scene: WarehouseScene, latest: { current: Live }, box: { current: HTMLDivElement | null }) {
  const outlines = new THREE.Group();
  outlines.name = 'multiselect';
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
  // A finger on a rack toggles it on release, if it stayed put (a tap); moving draws a box instead,
  // and a second finger (a pinch) drops it.
  let pending: { id: string; x: number; y: number } | null = null;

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

  /**
   * Adds a rack to the group, or takes it out. What was selected on its own (a rack, or a slot's
   * rack) joins as the first one.
   */
  const toggle = (id: string) => {
    const live = latest.current;
    const s = live.selection;
    const current = s?.kind === 'rack' ? s.id : s?.kind === 'slot' ? s.ref.rackId : null;
    let next: string[];
    if (live.sel.includes(id)) next = live.sel.filter((x) => x !== id);
    else if (live.sel.length === 0 && current && current !== id) next = [current, id];
    else next = [...live.sel, id];
    live.commit(next);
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
      const { sel, editing } = latest.current;
      return editing && sel.length >= 2 && sel.includes(leadId) ? sel : undefined;
    },
    dragMove(rack: Rack) {
      if (drag) return;
      const { sel, layout, editing } = latest.current;
      if (!editing || !layout || sel.length < 2 || !sel.includes(rack.id)) return;
      const ids = new Set(sel);
      drag = { lead: rack.id, start: new Map(layout.racks.filter((r) => ids.has(r.id)).map((r) => [r.id, { x: r.x, z: r.z }])) };
    },
    dragEnd() {
      if (!drag) return;
      // The page applies (or refuses) the move after this; if no rebuild follows, put the followers back.
      resetAt = { at: performance.now() + 120, start: drag.start };
      drag = null;
    },
    pointerDown(e: PointerEvent, pick: { rackId: string | null; ref?: unknown }) {
      const live = latest.current;
      const additive = e.shiftKey || e.ctrlKey || e.metaKey;
      if (!live.layout || !(additive || live.mode)) return false;
      // Ctrl/Cmd+click on a cell chooses cells, not racks (labs/cells.ts), outside select mode.
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && pick.ref && !live.editing && !live.mode) return false;
      // A build tool in hand (placing, drawing, the brush) owns the click, Shift included.
      if (live.editing && getTool().kind !== 'select') return false;
      // In edit mode with select mode on, a press on a rack that is already in the group drags the
      // group (the core handles it); every other press toggles or draws a box.
      if (!additive && live.editing && pick.rackId && live.sel.length >= 2 && live.sel.includes(pick.rackId) && e.pointerType !== 'touch')
        return false;
      claimed = true;
      if (pick.rackId && e.pointerType === 'touch') {
        const p = local(e);
        pending = { id: pick.rackId, x: p.x, y: p.y };
        return true;
      }
      if (pick.rackId) {
        toggle(pick.rackId);
        return true;
      }
      boxStart = local(e);
      boxEnd = boxStart;
      paintBox();
      return true;
    },
    pointerMove(e: PointerEvent) {
      if (pending) {
        const p = local(e);
        if (Math.hypot(p.x - pending.x, p.y - pending.y) < 10) return true;
        boxStart = { x: pending.x, y: pending.y };
        pending = null;
      }
      if (!boxStart) return false;
      boxEnd = local(e);
      paintBox();
      return true;
    },
    pointerUp(e: PointerEvent) {
      if (!claimed) return false;
      claimed = false;
      if (pending) {
        const id = pending.id;
        pending = null;
        toggle(id);
        return true;
      }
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
          // A box adds to the group, as in a strategy game.
          if (hit.length) live.commit([...live.sel, ...hit.filter((id) => !live.sel.includes(id))]);
        }
      }
      return true;
    },
    pointerCancel() {
      // A second finger: this was the start of a pinch, not a box.
      claimed = false;
      pending = null;
      boxStart = boxEnd = null;
      paintBox();
    },
    longPress(pick: { rackId: string | null }) {
      if (!pick.rackId || !latest.current.layout) return false;
      if (latest.current.editing && getTool().kind !== 'select') return false;
      latest.current.enterMode();
      toggle(pick.rackId);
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

export function useMultiselect(ctx: LabCtx): LabOutput {
  const [sel, setSel] = useState<string[]>([]);
  const [mode, setMode] = useState(false);
  const box = useRef<HTMLDivElement | null>(null);
  const { layout, selection, setSelection, apply, editing } = ctx;

  const commit = (ids: string[]) => {
    setSel(ids);
    if (ids.length) setSelection({ kind: 'rack', id: ids[0]! });
  };
  const clearAll = () => {
    setSel([]);
    setSelection(null);
  };

  useSceneExt<Live>(
    ctx.scene,
    true,
    { sel, layout, editing, mode, selection, commit, enterMode: () => setMode(true) },
    (scene, latest) => makeExt(scene, latest, box),
  );

  // Racks that no longer exist drop out (undo, delete, another warehouse).
  useEffect(() => {
    if (!layout) return;
    setSel((s) => {
      const next = s.filter((id) => layout.racks.some((r) => r.id === id));
      return next.length === s.length ? s : next;
    });
  }, [layout]);

  // Outside select mode, a plain click elsewhere (another rack, a slot, the floor) ends the group.
  useEffect(() => {
    if (!sel.length || mode) return;
    if (selection?.kind === 'rack' && sel.includes(selection.id)) return;
    setSel([]);
  }, [selection, sel, mode]);

  const ids = sel;
  const many = ids.length >= 2;
  const racks = useMemo(() => (layout ? layout.racks.filter((r) => ids.includes(r.id)) : []), [layout, ids]);

  const onKey: LabOutput['onKey'] = (e) => {
    if (!layout) return false;
    const mod = e.ctrlKey || e.metaKey;
    if (mod && !e.altKey && e.key.toLowerCase() === 'a') {
      e.preventDefault();
      commit(layout.racks.map((r) => r.id));
      return true;
    }
    if (e.key === 'Escape') {
      if (mode) {
        setMode(false);
        if (!ids.length) return true;
      }
      if (!ids.length) return false;
      setSel([]);
      return true;
    }
    if (!editing || !many || mod || e.altKey) return false;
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
      if (apply(removeRacks(layout, ids))) clearAll();
      return true;
    }
    return false;
  };

  const inSet = (id: string) => editing && many && ids.includes(id);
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
  const rotate = () => layout && apply(rotateRacks(layout, ids));
  const remove = () => layout && apply(removeRacks(layout, ids)) && clearAll();
  const frame = () => {
    if (!racks.length) return;
    const fps = racks.map(footprint);
    ctx.scene?.focusArea(
      Math.min(...fps.map((f) => f.minX)) - 1,
      Math.min(...fps.map((f) => f.minZ)) - 1,
      Math.max(...fps.map((f) => f.maxX)) + 1,
      Math.max(...fps.map((f) => f.maxZ)) + 1,
    );
  };

  const alignButtons = (
    <>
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
    </>
  );

  // The camera looks from +z: screen-left is −x, screen-top is −z.
  const editToolbar =
    editing && many ? (
      <div
        role="group"
        aria-label="פעולות על המדפים שנבחרו"
        className="flex h-10 items-center gap-0.5 rounded-s border border-control bg-paper ps-3 pe-0.5"
      >
        <span className="me-1.5 text-[13px] font-medium whitespace-nowrap text-ink">
          <span className="tnum">{ids.length}</span> מדפים נבחרו
        </span>
        {alignButtons}
        <IconButton size="s" label="נקה בחירה מרובה" onClick={() => setSel([])}>
          <X className="size-4" aria-hidden />
        </IconButton>
      </div>
    ) : undefined;

  const mapControl = (
    <IconButton
      label={mode ? 'סיים בחירה מרובה' : 'בחירה מרובה'}
      aria-pressed={mode}
      onClick={() => setMode((m) => !m)}
      className={cx(mode && 'bg-ink text-on-accent hover:bg-ink hover:text-on-accent')}
      data-guide="wh-multi"
    >
      <SquareDashedMousePointer className="size-[18px]" />
    </IconButton>
  );

  const overlay = (
    <>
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
      {mode && (
        <div role="status" aria-label="מצב בחירה מרובה" className="wh-ms-chip wh-float">
          <SquareDashedMousePointer className="size-4 shrink-0 text-focus" aria-hidden />
          <span className="min-w-0 truncate">
            {ids.length === 1 ? (
              'מדף אחד נבחר'
            ) : ids.length ? (
              <>
                <span className="tnum font-semibold">{fmtNum(ids.length)}</span> מדפים נבחרו
              </>
            ) : (
              'הקישו על מדפים או גררו מסגרת'
            )}
          </span>
          {ids.length > 0 && (
            <button type="button" className="wh-ms-chip-btn" onClick={() => setSel([])}>
              נקה
            </button>
          )}
          <button type="button" className="wh-ms-chip-btn is-primary" onClick={() => setMode(false)}>
            סיום
          </button>
        </div>
      )}
    </>
  );

  const aside =
    many && layout ? (
      <GroupPanel
        layout={layout}
        stock={ctx.stock}
        racks={racks}
        itemById={ctx.itemById}
        editing={editing}
        onClear={clearAll}
        onRemoveOne={(id) => setSel((s) => s.filter((x) => x !== id))}
        onFocusRack={(id) => ctx.scene?.focusRack(id)}
        onFrame={frame}
        onEdit={ctx.startEdit}
        onRotate={rotate}
        onDelete={remove}
        align={alignButtons}
      />
    ) : undefined;

  return { onKey, editToolbar, overlay, dragValidate, dragEnd, mapControl, aside };
}

/* ── The group in the side panel ───────────────────────────────────────── */

function GroupPanel({
  layout,
  stock,
  racks,
  itemById,
  editing,
  onClear,
  onRemoveOne,
  onFocusRack,
  onFrame,
  onEdit,
  onRotate,
  onDelete,
  align,
}: {
  layout: Layout;
  stock: StockMap;
  racks: Rack[];
  itemById: Map<string, Item>;
  editing: boolean;
  onClear: () => void;
  onRemoveOne: (id: string) => void;
  onFocusRack: (id: string) => void;
  onFrame: () => void;
  onEdit: () => void;
  onRotate: () => void;
  onDelete: () => void;
  align: ReactNode;
}) {
  const fill = fillOf(layout, stock, racks);
  // Every product kept in the group: its cells and what the ledger says is in them.
  const products = useMemo(() => {
    const ids = new Set(racks.map((r) => r.id));
    const by = new Map<string, { item: Item; slots: number; qty: number }>();
    for (const [key, itemId] of Object.entries(layout.assign)) {
      const ref = parseSlotKey(key);
      if (!ref || !ids.has(ref.rackId)) continue;
      const item = itemById.get(itemId);
      if (!item) continue;
      const row = by.get(itemId) ?? { item, slots: 0, qty: 0 };
      row.slots += 1;
      row.qty += stock[key]?.qty ?? 0;
      by.set(itemId, row);
    }
    return [...by.values()].sort((a, b) => b.slots - a.slots);
  }, [layout, racks, itemById, stock]);

  return (
    <section aria-label="המדפים שנבחרו" className="rounded-m border border-line bg-paper">
      <div className="flex items-start justify-between gap-3 border-b border-line px-4 py-3">
        <div className="min-w-0">
          <h2 className="text-title-m font-semibold text-ink">
            <span className="tnum">{fmtNum(racks.length)}</span> מדפים נבחרו
          </h2>
          <p className="text-[13px] text-ink-2">
            {editing ? 'גררו אחד מהם כדי להזיז את כולם' : 'לחיצה ארוכה על מדף (או Shift+לחיצה) מוסיפה ומוציאה מדפים'}
          </p>
        </div>
        <IconButton label="נקה את הבחירה" size="s" onClick={onClear}>
          <X className="size-4" />
        </IconButton>
      </div>

      <div className="grid grid-cols-3 divide-x divide-line border-b border-line rtl:divide-x-reverse">
        {(
          [
            ['תאים תפוסים', `${fmtNum(fill.occupied)}/${fmtNum(fill.slots)}`],
            ['תפוסה', `${Math.round(fill.ratio * 100)}%`],
            ['מוצרים', fmtNum(products.length)],
          ] as const
        ).map(([label, value]) => (
          <div key={label} className="px-4 py-3">
            <div className="text-[13px] text-ink-2">{label}</div>
            <div className="tnum text-title-m font-semibold text-ink">{value}</div>
          </div>
        ))}
      </div>

      <ul aria-label="המדפים בבחירה" className="flex flex-wrap gap-1.5 border-b border-line px-4 py-3">
        {racks.map((r) => (
          <li key={r.id} className="flex h-9 items-center rounded-s border border-control">
            <button
              type="button"
              onClick={() => onFocusRack(r.id)}
              className="ltr tnum h-full rounded-s px-2.5 text-[13px] font-medium text-ink hover:bg-mist"
            >
              {r.code}
            </button>
            <button
              type="button"
              aria-label={`הוצא את ${r.code} מהבחירה`}
              onClick={() => onRemoveOne(r.id)}
              className="flex h-full w-8 items-center justify-center rounded-s text-ink-3 hover:bg-mist hover:text-ink"
            >
              <X className="size-3.5" aria-hidden />
            </button>
          </li>
        ))}
      </ul>

      <div className="flex flex-wrap gap-2 border-b border-line px-4 py-3">
        <Button size="s" variant="quiet" icon={<Scan className="size-4" />} onClick={onFrame}>
          הצג את כולם
        </Button>
        {editing ? (
          <>
            <Button size="s" icon={<RotateCw className="size-4" />} onClick={onRotate}>
              סובב
            </Button>
            <Button size="s" variant="quiet" icon={<Trash2 className="size-4" />} onClick={onDelete}>
              הסר
            </Button>
          </>
        ) : (
          <Button size="s" icon={<Pencil className="size-4" />} onClick={onEdit}>
            ערוך את המדפים
          </Button>
        )}
      </div>
      {editing && (
        <div role="group" aria-label="יישור ופיזור" className="flex flex-wrap items-center gap-0.5 border-b border-line px-3 py-2">
          {align}
        </div>
      )}

      <h3 className="px-4 pt-3 pb-1 text-title-s font-semibold">מה יש בהם</h3>
      {products.length === 0 ? (
        <p className="px-4 pb-3 text-[13px] text-ink-2">אין מוצרים משובצים במדפים האלה.</p>
      ) : (
        <ul>
          {products.slice(0, 15).map(({ item, slots, qty }) => (
            <li key={item.id} className="flex min-h-11 items-center gap-3 border-t border-line px-4 first:border-t-0">
              <span className="min-w-0 flex-1 truncate text-[14px]">
                <BidiText text={item.name} />
              </span>
              <span className="tnum shrink-0 text-[13px] text-ink-2">
                {qty ? `≈ ${fmtQty(qty, item.unit, true)}` : 'אין במלאי'} · {fmtCells(slots)}
              </span>
            </li>
          ))}
          {products.length > 15 && (
            <li className="border-t border-line px-4 py-2.5 text-[13px] text-ink-2">ועוד {products.length - 15} מוצרים</li>
          )}
        </ul>
      )}
    </section>
  );
}
