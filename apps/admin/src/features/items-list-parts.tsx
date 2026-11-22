import * as D from '@radix-ui/react-dialog';
import * as P from '@radix-ui/react-popover';
import { BookmarkPlus, Check, Columns3, Search, SlidersHorizontal, X } from 'lucide-react';
import { useMemo, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react';
import type { Category } from '@/api/client';
import { Drawer } from '@/components/overlay';
import { Button, FilterChip, IconButton, Input } from '@/components/ui';
import { cx } from '@/lib/cx';
import { clampWidth, OPTIONAL_COLUMNS, type OptionalColumn, type SavedView } from '@/lib/items-view';
import { normalizeSearch } from '@/lib/table';

/* Pieces of the items list (ITM-1…7) that DataTable leaves to the page. */

const triggerClass = (on: boolean) =>
  cx(
    'inline-flex h-8 items-center gap-1.5 rounded-s border px-3 text-[13px] font-medium whitespace-nowrap transition-colors',
    on ? 'border-ink bg-ink text-on-accent' : 'border-control bg-paper text-ink hover:bg-mist',
  );

/** "עמודות": which optional columns show (ITM-2). The name and "זמין" always do. */
export function ColumnPicker({
  value,
  onChange,
}: {
  value: Record<OptionalColumn, boolean>;
  onChange: (next: Record<OptionalColumn, boolean>) => void;
}) {
  return (
    <P.Root>
      <P.Trigger asChild>
        <button type="button" className={triggerClass(false)}>
          <Columns3 className="size-3.5" aria-hidden />
          עמודות
        </button>
      </P.Trigger>
      <P.Portal>
        <P.Content
          align="end"
          sideOffset={6}
          collisionPadding={12}
          aria-label="עמודות בטבלה"
          className="anim-pop z-50 w-60 rounded-m border border-line bg-paper p-2 shadow-float"
        >
          <p className="px-2 pt-1 pb-2 text-[12.5px] text-ink-2">מוצר וזמין מוצגים תמיד. עמודות נוספות מופיעות כשיש מקום.</p>
          <ul className="flex flex-col">
            {OPTIONAL_COLUMNS.map((c) => (
              <li key={c.id}>
                <label className="flex h-9 cursor-pointer items-center gap-2.5 rounded-s px-2 text-[14px] hover:bg-mist">
                  <input
                    type="checkbox"
                    className="size-4 accent-bag"
                    checked={value[c.id]}
                    onChange={(e) => onChange({ ...value, [c.id]: e.target.checked })}
                  />
                  {c.label}
                </label>
              </li>
            ))}
          </ul>
        </P.Content>
      </P.Portal>
    </P.Root>
  );
}

/** "שמור תצוגה": names the current filters and sort as a chip (ITM-6). */
export function SaveViewButton({ suggest, onSave }: { suggest: string; onSave: (name: string) => void }) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  return (
    <P.Root
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (o) setName(suggest);
      }}
    >
      <P.Trigger asChild>
        <button type="button" className={triggerClass(false)}>
          <BookmarkPlus className="size-3.5" aria-hidden />
          שמור תצוגה
        </button>
      </P.Trigger>
      <P.Portal>
        <P.Content
          align="end"
          sideOffset={6}
          collisionPadding={12}
          className="anim-pop z-50 w-[min(320px,calc(100vw-24px))] rounded-m border border-line bg-paper p-4 shadow-float"
        >
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (!name.trim()) return;
              onSave(name);
              setOpen(false);
            }}
            className="flex flex-col gap-3"
          >
            <label htmlFor="view-name" className="text-[13px] font-medium text-ink-2">
              שם התצוגה
            </label>
            <Input id="view-name" autoFocus value={name} onChange={(e) => setName(e.target.value)} maxLength={60} />
            <p className="text-[12.5px] text-ink-3">נשמר במכשיר הזה. הסינון, החיפוש והמיון יחזרו בלחיצה על הצ׳יפ.</p>
            <div className="flex flex-row-reverse gap-2">
              <Button type="submit" variant="primary" size="s" disabled={!name.trim()}>
                שמור
              </Button>
              <P.Close asChild>
                <Button type="button" variant="quiet" size="s">
                  ביטול
                </Button>
              </P.Close>
            </div>
          </form>
        </P.Content>
      </P.Portal>
    </P.Root>
  );
}

/** Saved views as one scrolling row of chips, each removable. */
export function SavedViews({
  views,
  activeId,
  onApply,
  onRemove,
}: {
  views: SavedView[];
  activeId: string | null;
  onApply: (v: SavedView) => void;
  onRemove: (v: SavedView) => void;
}) {
  if (!views.length) return null;
  return (
    <div
      role="group"
      aria-label="תצוגות שמורות"
      className="-mx-4 mb-3 flex max-w-[calc(100%+2rem)] items-center gap-2 overflow-x-auto px-4 sm:mx-0 sm:max-w-none sm:flex-wrap sm:overflow-visible sm:px-0"
    >
      <span className="shrink-0 text-[12.5px] text-ink-2">תצוגות:</span>
      {views.map((v) => (
        <span key={v.id} className="inline-flex shrink-0 items-center gap-0.5">
          <FilterChip active={v.id === activeId} onClick={() => onApply(v)}>
            {v.name}
          </FilterChip>
          <button
            type="button"
            aria-label={`מחק תצוגה: ${v.name}`}
            title="מחק תצוגה"
            onClick={() => onRemove(v)}
            className="inline-flex size-7 items-center justify-center rounded-s text-ink-3 transition-colors hover:bg-mist hover:text-ink"
          >
            <X className="size-3.5" aria-hidden />
          </button>
        </span>
      ))}
    </div>
  );
}

/** Category choice as a searchable list: the "סינון" popover (> 6 categories) and the phone sheet. */
export function CategoryList({
  categories,
  value,
  onChange,
  counts,
}: {
  categories: Category[];
  value: string;
  onChange: (id: string | null) => void;
  counts?: Map<string, number>;
}) {
  const [q, setQ] = useState('');
  const hits = useMemo(() => {
    const t = normalizeSearch(q);
    return t ? categories.filter((c) => normalizeSearch(c.name_he).includes(t)) : categories;
  }, [categories, q]);
  return (
    <div className="flex flex-col gap-2">
      {categories.length > 6 && (
        <div className="relative">
          <Search className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-ink-2" aria-hidden />
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="חיפוש קטגוריה" aria-label="חיפוש קטגוריה" className="ps-9" />
        </div>
      )}
      <div role="radiogroup" aria-label="קטגוריה" className="flex max-h-[50dvh] flex-col overflow-y-auto">
        {[{ id: '', name_he: 'כל הקטגוריות' }, ...hits].map((c) => {
          const on = value === c.id;
          return (
            <button
              key={c.id || 'all'}
              type="button"
              role="radio"
              aria-checked={on}
              onClick={() => onChange(c.id || null)}
              className={cx(
                'flex h-11 items-center gap-3 rounded-s px-3 text-start text-[14px] transition-colors',
                on ? 'bg-bag-tint font-medium text-bag' : 'text-ink hover:bg-mist',
              )}
            >
              <span className="flex-1">{c.name_he}</span>
              {c.id && counts?.get(c.id) !== undefined && <span className="tnum text-[12.5px] text-ink-3">{counts.get(c.id)}</span>}
              {on && <Check className="size-4" aria-hidden />}
            </button>
          );
        })}
        {!hits.length && <p className="px-3 py-2 text-[13px] text-ink-2">אין קטגוריה בשם הזה.</p>}
      </div>
    </div>
  );
}

/** The phone's "סינון" button: a bottom sheet with the category list (ITM-7). */
export function FilterSheetButton({ active, children, label = 'סינון' }: { active: number; children: (close: () => void) => ReactNode; label?: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <IconButton
        label={active ? `${label} (${active} פעיל)` : label}
        size="s"
        onClick={() => setOpen(true)}
        className={cx('relative', active > 0 && 'text-bag')}
      >
        <SlidersHorizontal className="size-4" aria-hidden />
        {active > 0 && <span aria-hidden className="absolute top-1 end-1 size-2 rounded-full bg-bag" />}
      </IconButton>
      <Drawer open={open} onOpenChange={setOpen} title={label}>
        {children(() => setOpen(false))}
      </Drawer>
    </>
  );
}

/** Below 1280 px the preview slides over the content instead of taking a column (ITM-1). */
export function PreviewDrawer({ open, onClose, children }: { open: boolean; onClose: () => void; children: ReactNode }) {
  return (
    <D.Root open={open} onOpenChange={(o) => !o && onClose()}>
      <D.Portal>
        <D.Overlay className="anim-fade fixed inset-0 z-40 bg-ink/20" />
        <D.Content
          aria-describedby={undefined}
          className="anim-drawer fixed inset-y-0 end-0 z-50 flex w-[400px] max-w-[100vw] flex-col bg-paper shadow-float outline-none"
        >
          <D.Title className="sr-only">תצוגה מקדימה של המוצר</D.Title>
          {children}
        </D.Content>
      </D.Portal>
    </D.Root>
  );
}

/**
 * The drag handle on the pane's inner edge: drag or use the arrow keys to resize (340–640 px).
 * In RTL the pane sits on the left, so dragging right widens it.
 */
export function ResizeHandle({ width, onChange }: { width: number; onChange: (w: number) => void }) {
  const start = useRef<{ x: number; w: number } | null>(null);
  const rtl = () => getComputedStyle(document.documentElement).direction === 'rtl';
  const onDown = (e: PointerEvent<HTMLDivElement>) => {
    start.current = { x: e.clientX, w: width };
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const onMove = (e: PointerEvent<HTMLDivElement>) => {
    if (!start.current) return;
    const dx = e.clientX - start.current.x;
    onChange(clampWidth(start.current.w + (rtl() ? dx : -dx)));
  };
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = e.shiftKey ? 48 : 16;
    // The arrow pointing away from the table widens the pane.
    const wider = rtl() ? 'ArrowLeft' : 'ArrowRight';
    const narrower = rtl() ? 'ArrowRight' : 'ArrowLeft';
    if (e.key === wider) onChange(clampWidth(width + step));
    else if (e.key === narrower) onChange(clampWidth(width - step));
    else return;
    e.preventDefault();
  };
  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label="רוחב התצוגה המקדימה"
      aria-valuenow={width}
      aria-valuemin={340}
      aria-valuemax={640}
      tabIndex={0}
      onPointerDown={onDown}
      onPointerMove={onMove}
      onPointerUp={() => (start.current = null)}
      onPointerCancel={() => (start.current = null)}
      onKeyDown={onKey}
      onDoubleClick={() => onChange(400)}
      title="גרור לשינוי הרוחב · לחיצה כפולה מחזירה ל-400"
      className="group absolute inset-y-0 -start-3 z-10 flex w-3 cursor-col-resize touch-none items-center justify-center outline-none"
    >
      <span className="h-10 w-1 rounded-full bg-line-strong opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100" />
    </div>
  );
}
