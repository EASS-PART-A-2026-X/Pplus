import { Crosshair, Eraser, GripVertical, MousePointerClick, PackagePlus, Paintbrush, Search, Sparkles, X } from 'lucide-react';
import { useEffect, useMemo, useState, type DragEvent } from 'react';
import { toast } from 'sonner';
import * as THREE from 'three';
import { useRecentMoves } from '@/api/hooks';
import { BidiText } from '@/components/bidi';
import { ItemPicker } from '@/components/item-picker';
import { Button, IconButton, Input } from '@/components/ui';
import { cx } from '@/lib/cx';
import { fmtQty } from '@/lib/format';
import type { LabCtx, LabOutput } from '../labs/registry';
import { useSceneExt } from '../labs/use-scene-ext';
import { KRAFT } from '../looks';
import { LEVEL_H, matchItems, parseSlotKey, slotCode, slotKey, type Item, type Layout, type SlotRef } from '../model';
import type { SceneExt, WarehouseScene } from '../scene';
import { pickHeat } from '../tools';
import { fillFrom, lineKeys, paintSlots, slotsNeeded, suggestSlots } from './brush-logic';
import { getTool, setTool, useTool } from './tool';
import './brush.css';

/*
 * Build module "brush": put products into slots the way a building game paints tiles.
 *   - Brush (tool `brush`): pick a product, then press and drag across slots. The stroke is
 *     previewed slot by slot and applied once on release, so Ctrl+Z undoes the whole stroke.
 *     Shift+drag paints a straight run along one level. Taken slots preview in amber (replaced).
 *   - Eraser (tool `eraser`): the same stroke, clearing assignments.
 *   - Suggestions: with a product on the brush, the free slots that suit it (brush-logic
 *     suggestSlots: fast movers near the docks and low, slow ones far and high) pulse softly;
 *     one button paints them all.
 *   - "מוצרים לשיבוץ": products with stock but no slot here, draggable onto the map (HTML5 drag
 *     and drop; a drop fills the neighbouring free bays up to the need) or arming the brush.
 * Edit mode only. Pointer events are consumed only while the brush or the eraser is active.
 */

const ITEM_MIME = 'application/x-pplus-item';
const RECENT_KEY = 'pplus.warehouse.brush.recent.v1';
const AMBER = 0xb9770e;
const ERASE = 0xb5463c;
const FOCUS = 0x1f5eff;

/** The product being dragged from the list (dataTransfer is unreadable during dragover). */
let draggingItem: string | null = null;

function readRecent(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(RECENT_KEY) ?? '[]') as unknown;
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').slice(0, 5) : [];
  } catch {
    return [];
  }
}

function writeRecent(ids: string[]) {
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify(ids));
  } catch {
    /* private window: the list still works for this visit */
  }
}

const cellsText = (n: number) => (n === 1 ? 'תא אחד' : `${n} תאים`);

/* ── Scene extension: previews, suggestions, strokes, drops ─────────────── */

type Mode = 'brush' | 'eraser' | null;

interface Tip {
  x: number;
  y: number;
  code: string;
  text: string;
  warn: string | null;
}

interface State {
  mode: Mode;
  item: Item | null;
  layout: Layout | null;
  itemById: Map<string, Item>;
  suggestions: readonly string[];
  setTip: (t: Tip | null) => void;
  commit: (keys: string[]) => void;
  drop: (keys: string[], itemId: string) => void;
}

function makeExt(scene: WarehouseScene, latest: { current: State }): SceneExt {
  const { renderer } = scene.three;
  const canvas = renderer.domElement;
  const stage = canvas.closest<HTMLElement>('.wh-stage');
  const root = new THREE.Group();
  root.name = 'build-brush';
  const previewG = new THREE.Group();
  const suggestG = new THREE.Group();
  root.add(previewG, suggestG);
  scene.three.scene.add(root);

  const box = new THREE.BoxGeometry(1, 1, 1);
  const edges = new THREE.EdgesGeometry(box);
  const fills = new Map<number, THREE.MeshBasicMaterial>();
  const lines = new Map<number, THREE.LineBasicMaterial>();
  const fillMat = (c: number) => {
    let m = fills.get(c);
    if (!m) fills.set(c, (m = new THREE.MeshBasicMaterial({ color: c, transparent: true, opacity: 0.62, depthWrite: false })));
    return m;
  };
  const lineMat = (c: number) => {
    let m = lines.get(c);
    if (!m) lines.set(c, (m = new THREE.LineBasicMaterial({ color: c, transparent: true, depthTest: false })));
    return m;
  };
  const pulseFill = new THREE.MeshBasicMaterial({ color: FOCUS, transparent: true, opacity: 0.1, depthWrite: false });
  const pulseLine = new THREE.LineBasicMaterial({ color: FOCUS, transparent: true, opacity: 0.85, depthTest: false });

  /** The whole cell of a slot (not the product's height), in world space. */
  const cell = (ref: SlotRef) => {
    const m = scene.slotObject(ref);
    const layout = latest.current.layout;
    const rack = layout?.racks.find((r) => r.id === ref.rackId);
    if (!m || !m.parent || !rack) return null;
    const h = rack.kind === 'floor' ? 0.95 : LEVEL_H - 0.3;
    const baseY = (m.userData as { baseY: number }).baseY;
    m.parent.updateWorldMatrix(true, false);
    const pos = m.parent.localToWorld(new THREE.Vector3(m.position.x, baseY + h / 2, 0));
    return { pos, rotY: m.parent.rotation.y, h, rack };
  };

  const addCell = (group: THREE.Group, ref: SlotRef, fill: THREE.Material, line: THREE.Material, pad: number) => {
    const c = cell(ref);
    if (!c) return;
    const mesh = new THREE.Mesh(box, fill);
    mesh.position.copy(c.pos);
    mesh.rotation.y = c.rotY;
    mesh.scale.set(1.35 - 0.12 + pad, c.h + pad, 1.1 - 0.1 + pad);
    mesh.renderOrder = 12;
    const outline = new THREE.LineSegments(edges, line);
    outline.renderOrder = 13;
    mesh.add(outline);
    group.add(mesh);
  };

  /** Draws the stroke (or hover, or drop) preview: product colour, amber where it replaces, red for the eraser. */
  let drawnPreview = '';
  const preview = (keys: readonly string[], mode: 'brush' | 'eraser', itemId: string | null) => {
    const sig = `${mode}|${itemId}|${keys.join(',')}`;
    if (sig === drawnPreview) return;
    drawnPreview = sig;
    previewG.clear();
    const s = latest.current;
    const item = itemId ? s.itemById.get(itemId) : undefined;
    const color = new THREE.Color(item?.color ?? KRAFT).getHex();
    for (const k of keys) {
      const ref = parseSlotKey(k);
      if (!ref) continue;
      const cur = s.layout?.assign[k];
      if (mode === 'eraser') addCell(previewG, ref, fillMat(ERASE), lineMat(ERASE), cur ? 0.06 : 0.02);
      else if (cur && cur !== itemId) addCell(previewG, ref, fillMat(AMBER), lineMat(AMBER), 0.06);
      else addCell(previewG, ref, fillMat(color), lineMat(0x16202a), 0.04);
    }
  };
  const clearPreview = () => {
    drawnPreview = '';
    previewG.clear();
  };

  let drawnSuggest: readonly string[] | null = null;
  const drawSuggestions = (force = false) => {
    const list = latest.current.mode === 'brush' ? latest.current.suggestions : [];
    if (!force && list === drawnSuggest) return;
    drawnSuggest = list;
    suggestG.clear();
    for (const k of list) {
      const ref = parseSlotKey(k);
      if (ref) addCell(suggestG, ref, pulseFill, pulseLine, 0.1);
    }
  };

  const tipFor = (clientX: number, clientY: number, keys: readonly string[], mode: 'brush' | 'eraser', itemId: string | null, extra?: string): Tip | null => {
    const s = latest.current;
    const last = keys[keys.length - 1];
    const ref = last ? parseSlotKey(last) : null;
    const rack = ref && s.layout?.racks.find((r) => r.id === ref.rackId);
    if (!ref || !rack || !s.layout) return null;
    const rect = (stage ?? canvas).getBoundingClientRect();
    const code = slotCode(rack, ref.level, ref.bay);
    const cur = s.layout.assign[slotKey(ref)];
    const other = cur ? s.itemById.get(cur) : undefined;
    const item = itemId ? s.itemById.get(itemId) : undefined;
    let text: string;
    let warn: string | null = null;
    if (mode === 'eraser') text = other ? `ינוקה: ${other.name}` : 'תא פנוי';
    else {
      text = item?.name ?? '';
      if (cur && cur !== itemId) warn = `יחליף את ${other?.name ?? 'המוצר שבתא'}`;
    }
    if (keys.length > 1) text = `${text} · ${cellsText(keys.length)}`;
    if (extra) text = `${text} · ${extra}`;
    return { x: clientX - rect.left, y: clientY - rect.top, code, text, warn };
  };

  let lastTip = '';
  const showTip = (t: Tip | null) => {
    const sig = t ? `${t.code}|${t.text}|${t.warn}|${Math.round(t.x / 4)}|${Math.round(t.y / 4)}` : '';
    if (sig === lastTip) return;
    lastTip = sig;
    latest.current.setTip(t);
  };

  /* Strokes */
  let stroke: { anchor: SlotRef | null; keys: string[]; line: boolean; x: number; y: number } | null = null;

  const refAt = (x: number, y: number) => scene.pickAt(x, y).ref;

  const extend = (x: number, y: number) => {
    if (!stroke || !latest.current.layout) return;
    const layout = latest.current.layout;
    if (stroke.line) {
      const ref = refAt(x, y);
      if (!stroke.anchor) stroke.anchor = ref;
      if (stroke.anchor) stroke.keys = lineKeys(layout, stroke.anchor, ref ?? null);
    } else {
      // Sample the segment since the last event, so a quick flick does not skip slots.
      const steps = Math.max(1, Math.ceil(Math.hypot(x - stroke.x, y - stroke.y) / 6));
      for (let i = 1; i <= steps; i++) {
        const ref = refAt(stroke.x + ((x - stroke.x) * i) / steps, stroke.y + ((y - stroke.y) * i) / steps);
        if (!ref) continue;
        stroke.anchor ??= ref;
        const k = slotKey(ref);
        if (!stroke.keys.includes(k)) stroke.keys.push(k);
      }
    }
    stroke.x = x;
    stroke.y = y;
  };

  const modeNow = (): 'brush' | 'eraser' | null => (scene.current.editing ? latest.current.mode : null);

  const onLeave = () => {
    if (stroke) return;
    clearPreview();
    showTip(null);
  };
  canvas.addEventListener('pointerleave', onLeave);

  /* Drag and drop from the list */
  const dropKeys = (x: number, y: number, itemId: string) => {
    const s = latest.current;
    const item = s.itemById.get(itemId);
    const ref = refAt(x, y);
    if (!ref || !s.layout || !item) return [];
    return fillFrom(s.layout, ref, slotsNeeded(s.layout, item));
  };
  const onDragOver = (e: globalThis.DragEvent) => {
    const id = draggingItem;
    if (!id || !e.dataTransfer?.types.includes(ITEM_MIME) || !scene.current.editing) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
    const keys = dropKeys(e.clientX, e.clientY, id);
    if (!keys.length) {
      clearPreview();
      showTip(null);
      return;
    }
    preview(keys, 'brush', id);
    const t = tipFor(e.clientX, e.clientY, keys.slice(0, 1), 'brush', id, keys.length > 1 ? `ישובץ ל-${cellsText(keys.length)}` : undefined);
    showTip(t);
  };
  const onDragLeave = (e: globalThis.DragEvent) => {
    if (stage && e.relatedTarget instanceof Node && stage.contains(e.relatedTarget)) return;
    clearPreview();
    showTip(null);
  };
  const onDrop = (e: globalThis.DragEvent) => {
    const id = draggingItem ?? e.dataTransfer?.getData(ITEM_MIME) ?? null;
    if (!id || !scene.current.editing) return;
    e.preventDefault();
    const keys = dropKeys(e.clientX, e.clientY, id);
    clearPreview();
    showTip(null);
    draggingItem = null;
    if (keys.length) latest.current.drop(keys, id);
    else toast.message('שחררו את המוצר מעל תא במדף');
  };
  stage?.addEventListener('dragover', onDragOver);
  stage?.addEventListener('dragleave', onDragLeave);
  stage?.addEventListener('drop', onDrop);

  return {
    afterBuild() {
      // Racks were rebuilt: slot positions may have changed.
      drawnPreview = '';
      drawSuggestions(true);
    },
    frame(now) {
      drawSuggestions();
      if (suggestG.children.length) {
        const k = scene.motionOk ? 0.5 + 0.5 * Math.sin(now / 320) : 0.6;
        pulseLine.opacity = 0.35 + 0.6 * k;
        pulseFill.opacity = 0.05 + 0.12 * k;
      }
      if (!modeNow() && !draggingItem && previewG.children.length && !stroke) clearPreview();
    },
    pointerDown(e, pick) {
      const mode = modeNow();
      if (!mode || !pick.rackId) return false;
      const s = latest.current;
      if (mode === 'brush' && !s.item) {
        toast.message('בחרו קודם מוצר למברשת');
        return true;
      }
      stroke = { anchor: pick.ref, keys: pick.ref ? [slotKey(pick.ref)] : [], line: e.shiftKey, x: e.clientX, y: e.clientY };
      preview(stroke.keys, mode, s.item?.id ?? null);
      showTip(tipFor(e.clientX, e.clientY, stroke.keys, mode, s.item?.id ?? null));
      return true;
    },
    pointerMove(e) {
      const mode = modeNow();
      if (!mode) return false;
      const itemId = latest.current.item?.id ?? null;
      if (stroke) {
        extend(e.clientX, e.clientY);
        preview(stroke.keys, mode, itemId);
        showTip(tipFor(e.clientX, e.clientY, stroke.keys, mode, itemId));
        return true;
      }
      if (e.buttons) return false; // an orbit that started off the racks
      const ref = refAt(e.clientX, e.clientY);
      canvas.style.cursor = ref ? 'crosshair' : '';
      if (!ref || (mode === 'brush' && !itemId)) {
        clearPreview();
        showTip(null);
        return true;
      }
      const keys = [slotKey(ref)];
      preview(keys, mode, itemId);
      showTip(tipFor(e.clientX, e.clientY, keys, mode, itemId));
      return true;
    },
    pointerUp() {
      if (!stroke) return false;
      const keys = stroke.keys;
      stroke = null;
      clearPreview();
      showTip(null);
      if (keys.length) latest.current.commit(keys);
      return true;
    },
    dispose() {
      canvas.removeEventListener('pointerleave', onLeave);
      stage?.removeEventListener('dragover', onDragOver);
      stage?.removeEventListener('dragleave', onDragLeave);
      stage?.removeEventListener('drop', onDrop);
      canvas.style.cursor = '';
      scene.three.scene.remove(root);
      box.dispose();
      edges.dispose();
      for (const m of [...fills.values(), ...lines.values(), pulseFill, pulseLine]) m.dispose();
      latest.current.setTip(null);
    },
  };
}

/* ── The module ─────────────────────────────────────────────────────────── */

export function useBrush(ctx: LabCtx): LabOutput {
  const { scene, layout, editing, items, itemById, stock, apply } = ctx;
  const tool = useTool();
  const mode: Mode = !editing ? null : tool.kind === 'brush' ? 'brush' : tool.kind === 'eraser' ? 'eraser' : null;
  const itemId = tool.kind === 'brush' ? tool.itemId : null;
  const item = (itemId && itemById.get(itemId)) || null;
  const [tip, setTip] = useState<Tip | null>(null);
  const [recent, setRecent] = useState<string[]>(readRecent);

  const movesQ = useRecentMoves(30, undefined, mode === 'brush');
  const heat = useMemo(() => (movesQ.data ? pickHeat(movesQ.data).heat : null), [movesQ.data]);

  const need = item && layout ? slotsNeeded(layout, item) : 0;
  const suggestions = useMemo(
    () => (mode === 'brush' && item && layout ? suggestSlots(layout, item, stock, heat, need) : []),
    [mode, item, layout, stock, heat, need],
  );

  const placedCount = useMemo(() => (item && layout ? Object.values(layout.assign).filter((id) => id === item.id).length : 0), [item, layout]);
  // Products with stock and no slot in this warehouse.
  const unplaced = useMemo(() => {
    if (!layout) return [];
    const placed = new Set(Object.values(layout.assign));
    return items.filter((i) => i.onHand > 0 && !placed.has(i.id)).sort((a, b) => a.sku.localeCompare(b.sku));
  }, [items, layout]);

  useEffect(() => {
    if (!mode) setTip(null);
  }, [mode]);

  const remember = (id: string) => {
    setRecent((r) => {
      const next = [id, ...r.filter((x) => x !== id)].slice(0, 5);
      writeRecent(next);
      return next;
    });
  };

  const arm = (id: string | null) => setTool({ kind: 'brush', itemId: id });

  const commit = (keys: string[]) => {
    if (!layout) return;
    const t = getTool();
    if (t.kind === 'eraser') apply(paintSlots(layout, keys, null));
    else if (t.kind === 'brush' && t.itemId && apply(paintSlots(layout, keys, t.itemId))) remember(t.itemId);
  };
  const drop = (keys: string[], id: string) => {
    if (!layout) return;
    const r = paintSlots(layout, keys, id);
    if (apply(r)) {
      remember(id);
      toast.success(keys.length === 1 ? 'שובץ לתא אחד' : `שובץ ל-${keys.length} תאים`);
    }
  };
  const paintSuggested = () => {
    if (!layout || !item) return;
    if (!suggestions.length) {
      toast.error('אין תאים פנויים במחסן. הוסיפו מדף או פנו תאים.');
      return;
    }
    if (apply(paintSlots(layout, [...suggestions], item.id))) {
      remember(item.id);
      toast.success(suggestions.length === 1 ? 'שובץ לתא אחד' : `שובץ ל-${suggestions.length} תאים`);
    }
  };

  useSceneExt<State>(
    scene,
    editing,
    { mode, item, layout, itemById, suggestions, setTip, commit, drop },
    makeExt,
  );

  if (!editing) return {};

  const onKey: LabOutput['onKey'] = (e) => {
    if (e.key === 'Escape' && mode) {
      setTool({ kind: 'select' });
      return true;
    }
    return false;
  };

  const quick = (ids: string[], title: string) => {
    const list = ids.map((id) => itemById.get(id)).filter((i): i is Item => !!i);
    if (!list.length) return null;
    return (
      <div className="mt-2">
        <div className="mb-1 text-[12px] text-ink-3">{title}</div>
        <div className="flex flex-wrap gap-1.5">
          {list.map((i) => (
            <button key={i.id} type="button" className="wh-brush-chip" onClick={() => arm(i.id)} title={i.name}>
              <span className="wh-brush-swatch" style={{ background: i.color ?? KRAFT }} aria-hidden />
              <span className="ltr tnum">{i.sku}</span>
            </button>
          ))}
        </div>
      </div>
    );
  };

  const close = (
    <IconButton label="סגור את המברשת" size="s" onClick={() => setTool({ kind: 'select' })}>
      <X className="size-4" />
    </IconButton>
  );

  const chooser =
    mode === 'brush' ? (
      item ? (
        <div className="wh-float wh-brush-card" role="group" aria-label="מברשת מוצרים">
          <div className="flex items-center gap-2">
            <span className="wh-brush-swatch size-4" style={{ background: item.color ?? KRAFT }} aria-hidden />
            <div className="min-w-0 flex-1">
              <div className="truncate text-[14px] font-medium text-ink">
                מברשת: <BidiText text={item.name} />
              </div>
              <div className="tnum text-[12px] text-ink-2">
                <span className="ltr">{item.sku}</span> · {placedCount ? `משובץ ב${placedCount === 1 ? 'תא אחד' : `-${placedCount} תאים`}` : 'עוד לא משובץ כאן'}
                {item.onHand > 0 && <> · במלאי {fmtQty(item.onHand, item.unit, true)}</>}
              </div>
            </div>
            <Button size="s" variant="quiet" onClick={() => arm(null)}>
              החלף
            </Button>
            {close}
          </div>
          <div className="mt-2 flex flex-wrap gap-2">
            <Button size="s" variant="primary" icon={<Sparkles className="size-3.5" aria-hidden />} onClick={paintSuggested} disabled={!suggestions.length}>
              שבץ במקומות המומלצים ({suggestions.length})
            </Button>
            <Button size="s" icon={<Eraser className="size-3.5" aria-hidden />} onClick={() => setTool({ kind: 'eraser' })}>
              מחק
            </Button>
          </div>
          <p className="mt-2 text-[12px] text-ink-2">גררו על תאים כדי לצבוע · Shift+גרירה — קו ישר בקומה · Ctrl+Z מבטל משיכה שלמה</p>
        </div>
      ) : (
        <div className="wh-float wh-brush-card" role="group" aria-label="בחירת מוצר למברשת">
          <div className="mb-2 flex items-center gap-2">
            <Paintbrush className="size-4 text-ink-2" aria-hidden />
            <div className="flex-1 text-[14px] font-medium text-ink">מברשת מוצרים: בחרו מוצר</div>
            <Button size="s" variant="quiet" icon={<Eraser className="size-3.5" aria-hidden />} onClick={() => setTool({ kind: 'eraser' })}>
              מחק
            </Button>
            {close}
          </div>
          <ItemPicker value={null} onChange={(it) => arm(it.id)} label="מוצר למברשת" />
          {quick(
            unplaced.slice(0, 6).map((i) => i.id),
            'במלאי, בלי מקום',
          )}
          {quick(recent, 'אחרונים')}
        </div>
      )
    ) : mode === 'eraser' ? (
      <div className="wh-float wh-brush-card" role="group" aria-label="מחק שיבוצים">
        <div className="flex items-center gap-2">
          <Eraser className="size-4 text-danger" aria-hidden />
          <div className="flex-1 text-[14px] font-medium text-ink">מחק: גררו על תאים כדי לפנות אותם</div>
          <Button size="s" variant="quiet" icon={<Paintbrush className="size-3.5" aria-hidden />} onClick={() => arm(recent.find((id) => itemById.has(id)) ?? null)}>
            מברשת
          </Button>
          {close}
        </div>
      </div>
    ) : null;

  const overlay = (
    <>
      {chooser}
      {tip && (
        <div className="wh-float wh-brush-tip" style={{ left: Math.max(8, tip.x - 272), top: tip.y + 18 }} aria-hidden>
          <div className="ltr tnum text-end text-[13px] font-semibold text-ink">
            {tip.code} ←
          </div>
          {tip.text && (
            <div className="truncate text-[13px] text-ink">
              <BidiText text={tip.text} />
            </div>
          )}
          {tip.warn && <div className="text-[13px] font-medium text-signal">{tip.warn}</div>}
        </div>
      )}
    </>
  );

  return {
    onKey,
    overlay,
    panelTab: {
      id: 'place',
      label: 'שיבוץ',
      icon: PackagePlus,
      badge: unplaced.length,
      tone: 'signal',
      modes: ['edit'],
      content: <PlaceCard unplaced={unplaced} items={items} active={itemId} onArm={arm} onShow={ctx.setHighlight} />,
    },
  };
}

/* ── Side panel: products to place ──────────────────────────────────────── */

function PlaceCard({
  unplaced,
  items,
  active,
  onArm,
  onShow,
}: {
  unplaced: Item[];
  items: Item[];
  active: string | null;
  onArm: (id: string) => void;
  onShow: (id: string) => void;
}) {
  const [q, setQ] = useState('');
  const hits = q.trim() ? matchItems(items, q).slice(0, 12) : unplaced.slice(0, 12);
  const more = q.trim() ? 0 : Math.max(0, unplaced.length - 12);

  const onDragStart = (e: DragEvent<HTMLLIElement>, id: string) => {
    draggingItem = id;
    e.dataTransfer.setData(ITEM_MIME, id);
    e.dataTransfer.setData('text/plain', id);
    e.dataTransfer.effectAllowed = 'copy';
  };

  return (
    <section aria-labelledby="wh-brush-place" className="rounded-m border border-line bg-paper">
      <h2 id="wh-brush-place" className="flex min-h-11 items-center gap-2 px-3 pt-2 text-[14px] font-semibold">
        <span className="wh-ico-chip" aria-hidden>
          <PackagePlus className="size-4" />
        </span>
        מוצרים לשיבוץ
      </h2>
      {/* How to place, in two icons: drag a row onto a cell, or paint cells with the brush. */}
      <p className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 text-[12.5px] text-ink-2">
        <span className="inline-flex items-center gap-1">
          <MousePointerClick className="size-3.5" aria-hidden />
          גררו לתא
        </span>
        <span className="inline-flex items-center gap-1">
          <Paintbrush className="size-3.5" aria-hidden />
          או צבעו במברשת
        </span>
      </p>
      <div className="relative px-4 pt-2 pb-2">
        <Search className="pointer-events-none absolute start-7 top-1/2 size-4 translate-y-[-25%] text-ink-3" aria-hidden />
        <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="חיפוש כל מוצר לפי שם או מק״ט" aria-label="חיפוש מוצר לשיבוץ" className="ps-9" />
      </div>
      {hits.length === 0 ? (
        <p className="px-4 pb-3 text-[13px] text-ink-2">{q.trim() ? 'אין מוצר כזה.' : 'כל המוצרים שבמלאי משובצים במחסן הזה.'}</p>
      ) : (
        <ul aria-label="מוצרים לשיבוץ">
          {hits.map((i) => (
            <li
              key={i.id}
              draggable
              onDragStart={(e) => onDragStart(e, i.id)}
              onDragEnd={() => (draggingItem = null)}
              className={cx('wh-brush-row flex items-center gap-2 border-t border-line px-3 py-2', active === i.id && 'is-active')}
              aria-label={i.name}
            >
              <GripVertical className="size-4 shrink-0 text-ink-3" aria-hidden />
              <span className="wh-brush-swatch size-3.5" style={{ background: i.color ?? KRAFT }} aria-hidden />
              <div className="min-w-0 flex-1">
                <div className="truncate text-[14px]">
                  <BidiText text={i.name} />
                </div>
                <div className="tnum truncate text-[12px] text-ink-2">
                  <span className="ltr">{i.sku}</span>
                  {i.onHand > 0 ? <> · {fmtQty(i.onHand, i.unit, true)}</> : ' · אין במלאי'}
                </div>
              </div>
              <IconButton size="s" label={`הצג במפה: ${i.name}`} onClick={() => onShow(i.id)}>
                <Crosshair className="size-4" />
              </IconButton>
              <IconButton
                size="s"
                label={`מברשת: ${i.name}`}
                aria-pressed={active === i.id}
                className={cx('border border-control', active === i.id && 'border-ink bg-ink text-on-accent hover:bg-ink hover:text-on-accent')}
                onClick={() => onArm(i.id)}
              >
                <Paintbrush className="size-4" />
              </IconButton>
            </li>
          ))}
        </ul>
      )}
      {more > 0 && <p className="border-t border-line px-4 py-2 text-[12px] text-ink-3">ועוד {more}. חפשו כדי למצוא.</p>}
    </section>
  );
}
