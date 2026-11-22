import { Check, Eraser, PackagePlus, SquareDashedMousePointer, X } from 'lucide-react';
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { ItemPicker } from '@/components/item-picker';
import { IconButton } from '@/components/ui';
import { cx } from '@/lib/cx';
import { fmtNum } from '@/lib/format';
import { parseSlotKey, slotCode, slotKey, type Layout, type Rack, type SlotRef, type StockMap } from './model';

/*
 * The rack's front view (levels top to bottom, bays left to right, as you face it from the aisle),
 * where several cells can be chosen at once and filled with one product:
 *  - drag across cells (mouse or finger) to take the rectangle between them;
 *  - Shift/Ctrl+click adds or removes one cell;
 *  - the select button turns taps into add/remove (for touch).
 * A plain click still opens one cell. The bar under the grid fills or clears the chosen cells in
 * one undoable step; outside edit mode it enters edit mode first.
 */

export function CellPicker({
  layout,
  stock,
  rack,
  selected,
  highlightId,
  editing,
  onSelect,
  onStartEdit,
  onFill,
  readOnly = false,
  picked,
  setPicked,
}: {
  /** The chosen cells (slot keys), kept by the page so the map shows and edits the same set. */
  picked: Set<string>;
  setPicked: (next: Set<string> | ((p: Set<string>) => Set<string>)) => void;
  layout: Layout;
  stock: StockMap;
  rack: Rack;
  /** The one cell open in the panel, if any. */
  selected?: SlotRef;
  highlightId: string | null;
  editing: boolean;
  onSelect: (ref: SlotRef) => void;
  onStartEdit: () => void;
  /** Gives the cells one product (null clears them); false when refused. */
  onFill: (refs: SlotRef[], itemId: string | null) => boolean;
  /** Look only (a phone, roadmap WH-6): a tap opens a cell; no choosing several, no filling. */
  readOnly?: boolean;
}) {
  const [mode, setMode] = useState(false);
  const drag = useRef<{ from: SlotRef; to: SlotRef; additive: boolean; moved: boolean; pointer: number } | null>(null);
  const [preview, setPreview] = useState<Set<string> | null>(null);

  // The chosen cells may span racks (Ctrl+click on the map), so a different rack keeps them.
  useEffect(() => setMode(false), [rack.id]);

  const levels = Array.from({ length: rack.levels }, (_, i) => rack.levels - i);
  const bays = Array.from({ length: rack.bays }, (_, i) => i + 1);
  const refOf = (level: number, bay: number): SlotRef => ({ rackId: rack.id, level, bay });

  const rect = (a: SlotRef, b: SlotRef) => {
    const out = new Set<string>();
    for (let l = Math.min(a.level, b.level); l <= Math.max(a.level, b.level); l++)
      for (let x = Math.min(a.bay, b.bay); x <= Math.max(a.bay, b.bay); x++) out.add(slotKey(refOf(l, x)));
    return out;
  };

  const cellAt = (x: number, y: number): SlotRef | null => {
    const el = document.elementFromPoint(x, y)?.closest<HTMLElement>('[data-cell]');
    if (!el || el.dataset.rack !== rack.id) return null;
    return refOf(Number(el.dataset.level), Number(el.dataset.bay));
  };

  const toggle = (key: string) =>
    setPicked((p) => {
      const n = new Set(p);
      // The cell open in the panel joins as the first one.
      if (!n.size && selected && slotKey(selected) !== key && selected.rackId === rack.id) n.add(slotKey(selected));
      if (n.has(key)) n.delete(key);
      else n.add(key);
      return n;
    });

  const onDown = (e: ReactPointerEvent<HTMLButtonElement>, ref: SlotRef) => {
    if (e.button !== 0) return;
    if (readOnly) {
      drag.current = { from: ref, to: ref, additive: false, moved: false, pointer: e.pointerId };
      return;
    }
    drag.current = { from: ref, to: ref, additive: e.shiftKey || e.ctrlKey || e.metaKey || mode, moved: false, pointer: e.pointerId };
    // Touch keeps scrolling the grid sideways unless select mode is on.
    if (e.pointerType !== 'touch' || mode) e.currentTarget.releasePointerCapture?.(e.pointerId);
  };
  useEffect(() => {
    const move = (e: PointerEvent) => {
      const d = drag.current;
      if (!d || e.pointerId !== d.pointer) return;
      const at = cellAt(e.clientX, e.clientY);
      if (readOnly || !at || slotKey(at) === slotKey(d.to)) return;
      d.to = at;
      d.moved = true;
      setPreview(rect(d.from, d.to));
    };
    const up = (e: PointerEvent) => {
      const d = drag.current;
      if (!d || e.pointerId !== d.pointer) return;
      drag.current = null;
      setPreview(null);
      if (d.moved) {
        const r = rect(d.from, d.to);
        setPicked((p) => (d.additive ? new Set([...p, ...r]) : r));
        return;
      }
      if (d.additive) toggle(slotKey(d.from));
      else if (picked.size) setPicked(new Set());
      else onSelect(d.from);
    };
    // The browser took the touch (a sideways scroll of the grid): nothing was chosen.
    const cancel = () => {
      drag.current = null;
      setPreview(null);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', cancel);
    return () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', cancel);
    };
  });

  const refs = [...picked].flatMap((k) => parseSlotKey(k) ?? []);
  const fill = (itemId: string | null) => {
    if (!editing) onStartEdit();
    if (onFill(refs, itemId)) {
      setPicked(new Set());
      setMode(false);
    }
  };
  const shown = preview ?? picked;

  return (
    <div>
      <div className="mb-1.5 flex items-center justify-between gap-2">
        <span className="text-[13px] font-medium text-ink-2">חזית המדף</span>
        {!readOnly && (
        <IconButton
          size="s"
          label={mode ? 'סיים בחירת תאים' : 'בחירת כמה תאים'}
          aria-pressed={mode}
          onClick={() => setMode((m) => !m)}
          className={cx(mode && 'bg-ink text-on-accent hover:bg-ink hover:text-on-accent')}
        >
          <SquareDashedMousePointer className="size-4" />
        </IconButton>
        )}
      </div>
      <div className={cx('overflow-x-auto', mode && 'touch-none')} dir="ltr">
        <table className="border-separate border-spacing-1 select-none" aria-label={`תאי המדף ${rack.code}`} aria-multiselectable>
          <tbody>
            {levels.map((level) => (
              <tr key={level}>
                <th scope="row" className="tnum pe-1 text-[12px] font-medium text-ink-2">
                  {level}
                </th>
                {bays.map((bay) => {
                  const ref = refOf(level, bay);
                  const key = slotKey(ref);
                  const itemId = layout.assign[key];
                  const st = stock[key];
                  const isSel = !picked.size && selected && slotKey(selected) === key;
                  const isPicked = shown.has(key);
                  const ratio = st ? Math.min(1, st.qty / st.capacity) : 0;
                  const state = st ? `≈ ${fmtNum(st.qty)}` : itemId ? 'שמור למוצר, אין במלאי' : 'פנוי';
                  return (
                    <td key={bay} className="p-0">
                      <button
                        type="button"
                        data-cell=""
                        data-rack={rack.id}
                        data-level={level}
                        data-bay={bay}
                        onPointerDown={(e) => onDown(e, ref)}
                        onKeyDown={(e) => {
                          if (e.key !== 'Enter' && e.key !== ' ') return;
                          e.preventDefault();
                          if (!readOnly && (e.shiftKey || e.ctrlKey || e.metaKey || mode)) toggle(key);
                          else onSelect(ref);
                        }}
                        aria-label={`תא ${slotCode(rack, level, bay)}: ${state}`}
                        aria-pressed={Boolean(isSel) || isPicked}
                        className={cx(
                          'tnum relative flex h-9 w-9 items-end justify-center overflow-hidden rounded-s border text-[11px] font-medium transition-colors',
                          isPicked
                            ? 'border-focus bg-focus/10 ring-2 ring-focus'
                            : isSel
                              ? 'border-focus ring-2 ring-focus'
                              : 'border-line-strong hover:border-ink',
                          !itemId && !isPicked && 'border-dashed bg-paper',
                          itemId && !st && !isPicked && 'border-signal bg-signal-tint',
                          highlightId && itemId !== highlightId && !isPicked && 'opacity-40',
                        )}
                      >
                        {st && (
                          <span
                            className="absolute inset-x-0 bottom-0 bg-bag"
                            style={{ height: `${Math.max(12, ratio * 100)}%`, opacity: 0.25 + ratio * 0.6 }}
                            aria-hidden
                          />
                        )}
                        {st && <span className={cx('relative pb-0.5', ratio > 0.55 ? 'text-on-accent' : 'text-ink')}>{fmtNum(st.qty)}</span>}
                        {isPicked && (
                          <span className="absolute top-0.5 right-0.5 flex size-3.5 items-center justify-center rounded-full bg-focus text-on-accent" aria-hidden>
                            <Check className="size-2.5" strokeWidth={3} />
                          </span>
                        )}
                      </button>
                    </td>
                  );
                })}
              </tr>
            ))}
            <tr>
              <td />
              {bays.map((bay) => (
                <th key={bay} scope="col" className="tnum text-[12px] font-medium text-ink-2">
                  {bay}
                </th>
              ))}
            </tr>
          </tbody>
        </table>
      </div>

      {picked.size > 0 ? (
        <div role="group" aria-label="התאים שנבחרו" className="mt-2 flex flex-col gap-2 rounded-m border border-focus/40 bg-focus/5 p-2.5">
          <div className="flex items-center gap-2">
            <span className="flex size-7 items-center justify-center rounded-full bg-focus text-on-accent" aria-hidden>
              <Check className="size-4" strokeWidth={2.5} />
            </span>
            <span className="flex-1 text-[14px] font-semibold text-ink">
              {picked.size === 1 ? 'תא אחד נבחר' : <><span className="tnum">{fmtNum(picked.size)}</span> תאים נבחרו</>}
            </span>
            <IconButton size="s" label="פנה את התאים שנבחרו" onClick={() => fill(null)}>
              <Eraser className="size-4" />
            </IconButton>
            <IconButton size="s" label="בטל את בחירת התאים" onClick={() => setPicked(new Set())}>
              <X className="size-4" />
            </IconButton>
          </div>
          <div className="flex items-center gap-2">
            <PackagePlus className="size-4 shrink-0 text-ink-2" aria-hidden />
            <div className="min-w-0 flex-1">
              <ItemPicker value={null} onChange={(it) => fill(it.id)} label="מוצר למילוי התאים" />
            </div>
          </div>
        </div>
      ) : readOnly ? null : (
        <p className="mt-1 text-[12px] text-ink-3">גררו על כמה תאים כדי לבחור אותם יחד</p>
      )}
    </div>
  );
}
