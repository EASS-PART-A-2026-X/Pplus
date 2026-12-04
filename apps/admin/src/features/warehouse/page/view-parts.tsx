import { Pencil, Search, Sparkles, TriangleAlert, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router';
import { BidiText } from '@/components/bidi';
import { Button, Chip, IconButton, Kbd } from '@/components/ui';
import { matchItems, slotCode, slotKey, type Item, type Layout, type Placement, type Rack, type SlotRef, type StockMap } from '@/features/warehouse/model';
import type { ColorMode, HoverInfo } from '@/features/warehouse/scene';
import { cx } from '@/lib/cx';
import { RecentSearchList, useRecentSearches } from '@/features/warehouse/recent-searches';
import { fmtCells, fmtNum, fmtQty } from '@/lib/format';
import { Card, emptyCellText } from '@/features/warehouse/page/common';

export function MapSearch({
  items,
  plc,
  highlighted,
  onPick,
  elsewhere,
  summary,
}: {
  items: Item[];
  plc: Placement[];
  highlighted: Item | undefined;
  onPick: (id: string | null) => void;
  /** The item has slots only in another warehouse. */
  elsewhere?: { name: string; go: () => void };
  /** "3 תאים · 120 קרטון": the found cells and what is in them. */
  summary?: string;
}) {
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const hits = useMemo(() => matchItems(items, q).slice(0, 8), [items, q]);
  const slotCount = useMemo(() => new Map(plc.map((p) => [p.item.id, p.slots.length])), [plc]);
  // "Where is it?" is why most people open this screen: "/" focuses the search from anywhere, and
  // the empty field offers the last products found.
  const { recent, remember } = useRecentSearches(items);
  const showRecent = !q.trim() && recent.length > 0;
  // What the arrow keys move through: the hits, or (nothing typed) the recent list.
  const list = showRecent ? recent : hits;
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (highlighted) return;
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key !== '/' || e.ctrlKey || e.metaKey || e.altKey) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName))) return;
      if (t?.closest?.('[role=dialog],[role=menu]')) return;
      e.preventDefault();
      inputRef.current?.focus();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [highlighted]);

  if (highlighted)
    return (
      <div className="wh-float wh-search is-found flex h-12 max-w-full min-w-0 items-center gap-2 ps-3 pe-1" role="status">
        <span className="size-2.5 shrink-0 rounded-[2px] bg-focus" aria-hidden />
        <span className="min-w-0 truncate text-[14px] font-medium">
          <BidiText text={highlighted.name} />
        </span>
        {elsewhere ? (
          <button
            type="button"
            onClick={elsewhere.go}
            className="shrink-0 rounded-s px-2 py-1 text-[13px] font-medium text-bag hover:bg-bag-tint"
          >
            נמצא ב{elsewhere.name} — עבור
          </button>
        ) : (
          <span className="tnum shrink-0 text-[13px] font-medium text-ink-2">
            {summary ?? (slotCount.get(highlighted.id) ? fmtCells(slotCount.get(highlighted.id)!) : 'לא משובץ במפה')}
          </span>
        )}
        <IconButton label="נקה סימון" size="s" onClick={() => onPick(null)}>
          <X className="size-4" />
        </IconButton>
      </div>
    );

  const pick = (it: Item) => {
    remember(it.id);
    onPick(it.id);
    setQ('');
    setOpen(false);
  };
  return (
    <div className="relative w-full max-w-[420px]">
      <div className="wh-float wh-search flex h-12 items-center gap-2 px-3.5 focus-within:border-ink-2">
        <Search className="size-[18px] shrink-0 text-ink" aria-hidden />
        <input
          role="combobox"
          ref={inputRef}
          aria-expanded={open && list.length > 0}
          aria-keyshortcuts="/"
          aria-controls="wh-search-list"
          aria-label="איפה המוצר? חיפוש לפי שם או מק״ט"
          placeholder="איפה נמצא… שם מוצר או מק״ט"
          className="h-full min-w-0 flex-1 bg-transparent text-[15px] outline-none placeholder:text-ink-2"
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setOpen(true);
            setActive(0);
          }}
          onFocus={() => setOpen(true)}
          onBlur={() => setOpen(false)}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') setActive((a) => Math.min(list.length - 1, a + 1));
            else if (e.key === 'ArrowUp') setActive((a) => Math.max(0, a - 1));
            else if (e.key === 'Enter' && list[active]) pick(list[active]);
            else if (e.key === 'Escape') setOpen(false);
            else return;
            e.preventDefault();
            e.stopPropagation();
          }}
        />
        {!q && (
          <span className="shrink-0 max-md:hidden pointer-coarse:hidden" aria-hidden title="הקישו / כדי לחפש">
            <Kbd>/</Kbd>
          </span>
        )}
      </div>
      {open && showRecent && (
        <RecentSearchList items={recent} active={active} slotCount={slotCount} onPick={pick} onHover={setActive} />
      )}
      {open && q.trim() && (
        <ul
          id="wh-search-list"
          role="listbox"
          className="wh-float anim-pop absolute inset-x-0 top-[3.25rem] z-20 max-h-80 overflow-y-auto p-1"
        >
          {hits.length === 0 && <li className="px-3 py-2.5 text-[14px] text-ink-2">אין מוצר כזה בקטלוג.</li>}
          {hits.map((it, i) => (
            <li
              key={it.id}
              role="option"
              aria-selected={i === active}
              // mousedown, not click: the input's blur would close the list first.
              onMouseDown={(e) => {
                e.preventDefault();
                pick(it);
              }}
              onMouseEnter={() => setActive(i)}
              className={cx('flex cursor-pointer items-center gap-3 rounded-s px-3 py-2', i === active && 'bg-mist')}
            >
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[14px] text-ink">
                  <BidiText text={it.name} />
                </span>
                <span className="ltr block text-start text-[12.5px] text-ink-2">{it.sku}</span>
              </span>
              <span className="tnum shrink-0 text-[13px] text-ink-2">
                {slotCount.get(it.id) ? fmtCells(slotCount.get(it.id)!) : 'לא משובץ'}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** The scene's default carton shade (scene.ts, `C.kraft`), for a product with no colour chosen. */
export const KRAFT_SWATCH = '#C9A47C';
export const FILL_STEPS = ['#E3F1EC', '#A9D8C6', '#5FB597', '#24876A', '#0F6E56'];

export function Legend({
  mode,
  layout,
  editing,
  drag,
  placed = [],
}: {
  mode: ColorMode;
  layout: Layout;
  /** Who is on the floor: the products with a colour of their own get a swatch. */
  placed?: Placement[];
  editing: boolean;
  drag: { code: string; problem: string | null; note?: string | null } | null;
}) {
  const coloured = placed.filter((p) => p.item.color && p.slots.length > 0);
  if (drag)
    return (
      <div
        role="status"
        className={cx(
          'wh-float px-3 py-2 text-[13px] font-medium',
          drag.problem ? 'text-danger' : drag.note ? 'text-signal' : 'text-bag',
        )}
      >
        <span className="ltr">{drag.code}</span> · {drag.problem ?? drag.note ?? 'שחררו כדי להניח כאן'}
      </div>
    );
  if (editing)
    return (
      <div className="wh-float flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-[13px] text-ink-2">
        <span>גררו מדף כדי להזיז אותו</span>
        <span className="hidden items-center gap-1 md:inline-flex">
          <Kbd>←</Kbd>
          <Kbd>→</Kbd> הזזה
        </span>
        <span className="hidden items-center gap-1 md:inline-flex">
          <Kbd>R</Kbd> סיבוב
        </span>
        <span className="hidden items-center gap-1 md:inline-flex">
          <Kbd>Del</Kbd> הסרה
        </span>
      </div>
    );
  return (
    <div className="wh-float flex flex-wrap items-center gap-x-4 gap-y-1 px-3 py-2 text-[13px] text-ink-2 max-md:hidden">
      {mode === 'fill' && (
        <span className="inline-flex items-center gap-2">
          ריק
          <span className="flex overflow-hidden rounded-[2px]" aria-hidden>
            {FILL_STEPS.map((c) => (
              <span key={c} className="h-3 w-5" style={{ background: c }} />
            ))}
          </span>
          מלא
        </span>
      )}
      {mode === 'zone' &&
        layout.zones.map((z) => (
          <span key={z.id} className="inline-flex items-center gap-1.5">
            <span className="size-3 rounded-[2px]" style={{ background: z.color }} aria-hidden />
            {z.name}
          </span>
        ))}
      {mode === 'real' && (
        <>
          <span className="inline-flex items-center gap-1.5">
            <span className="size-3 rounded-[2px]" style={{ background: KRAFT_SWATCH }} aria-hidden />
            מוצר בלי צבע שנבחר
          </span>
          {coloured.slice(0, 4).map((p) => (
            <span key={p.item.id} className="inline-flex items-center gap-1.5">
              <span className="size-3 rounded-[2px]" style={{ background: p.item.color }} aria-hidden />
              {p.item.name}
            </span>
          ))}
          {coloured.length > 4 && <span>ועוד {coloured.length - 4}</span>}
          <span>כל משטח הוא תא; הגובה לפי הכמות שבו</span>
        </>
      )}
      {mode === 'fill' && (
        <span className="inline-flex items-center gap-1.5">
          <TriangleAlert className="size-3.5 text-signal" aria-hidden />
          <span className="size-3 rounded-[2px] bg-signal" aria-hidden />
          מתחת לנקודת הזמנה
        </span>
      )}
      <span className="inline-flex items-center gap-1.5">
        <span className="size-3 rounded-[2px] border border-ink-2 bg-ink-2/15" aria-hidden />
        שמור למוצר, אין במלאי
      </span>
    </div>
  );
}

export function HoverCard({
  hover,
  layout,
  stock,
  items,
  editing,
}: {
  hover: HoverInfo;
  layout: Layout;
  stock: StockMap;
  items: Map<string, Item>;
  editing: boolean;
}) {
  const rack = layout.racks.find((r) => r.id === hover.rackId);
  if (!rack) return null;
  const ref = hover.ref;
  const key = ref ? slotKey(ref) : '';
  const item = items.get(layout.assign[key] ?? '');
  const st = stock[key];
  return (
    <div
      className="wh-float pointer-events-none absolute z-20 max-w-64 px-3 py-2"
      style={{ left: Math.max(8, hover.x - 272), top: hover.y + 16 }}
      aria-hidden
    >
      <div className="ltr tnum text-end text-[13px] font-semibold text-ink">
        {ref ? slotCode(rack, ref.level, ref.bay) : rack.code}
      </div>
      {ref ? (
        item ? (
          <>
            <div className="truncate text-[13px] text-ink">
              <BidiText text={item.name} />
            </div>
            <div className="tnum text-[13px] text-ink-2">{st ? `≈ ${fmtQty(st.qty, item.unit, true)}` : emptyCellText(item.onHand)}</div>
          </>
        ) : (
          <div className="text-[13px] text-ink-2">תא פנוי</div>
        )
      ) : (
        <div className="text-[13px] text-ink-2">{editing ? 'גררו להזזה, לחצו לעריכה' : 'לחצו לפרטי המדף'}</div>
      )}
    </div>
  );
}

/** "3 תאים · ≈ 120 קרטון" — the per-cell quantities are still a split of the item's on-hand (W3). */
export function foundSummary(cells: number, qty: number, unit: string) {
  return `${cells === 1 ? 'תא אחד' : `${fmtNum(cells)} תאים`} · ≈ ${fmtQty(qty, unit, true)}`;
}

/**
 * First visit, nothing saved yet (WH-3): one slim line over the map, not a card. It says what the map
 * is (a sample, filled from stock, not saved), and offers the three ways on: fit it to the real
 * building (the editor opens on step 1, the size), start from an empty floor, or keep it as it is.
 */
export function Onboarding({
  server,
  saving,
  onTemplate,
  onEmpty,
  onSaveAsIs,
  onHide,
}: {
  server: boolean;
  saving: boolean;
  onTemplate: () => void;
  onEmpty: () => void;
  onSaveAsIs: () => void;
  onHide: () => void;
}) {
  return (
    <section aria-labelledby="wh-onboard-title" className="wh-onboard mb-3">
      <span className="wh-onboard-icon" aria-hidden>
        <Sparkles className="size-4" />
      </span>
      <p className="min-w-0 flex-1 text-[13.5px] leading-5 text-ink-2">
        <strong id="wh-onboard-title" className="font-semibold text-ink">
          זו פריסה לדוגמה, עוד לא שמורה
        </strong>
        <span aria-hidden> · </span>
        המוצרים שבמלאי שובצו בה אוטומטית. {server ? 'בשמירה היא עוברת לשרת, לכל המשתמשים.' : 'התאימו אותה למחסן שלכם, או שמרו כמו שהיא.'}
      </p>
      <div className="flex flex-wrap items-center gap-1.5">
        <Button size="s" variant="primary" icon={<Pencil className="size-3.5" />} onClick={onTemplate}>
          התאם למחסן שלי
        </Button>
        <Button size="s" variant="quiet" onClick={onSaveAsIs} disabled={saving}>
          שמור כמו שהיא
        </Button>
        <Button size="s" variant="quiet" onClick={onEmpty}>
          התחל ריק
        </Button>
        <IconButton label="הסתר את ההדרכה" size="s" onClick={onHide}>
          <X className="size-4" />
        </IconButton>
      </div>
    </section>
  );
}

/** The search result as a list of cells: on a desk the side panel, on a phone the bottom sheet (WH-5, WH-6). */
export function FoundCard({
  found,
  qty,
  onCell,
  onClear,
}: {
  found: { item: Item; cells: { ref: SlotRef; rack: Rack; st: StockMap[string] | undefined }[] };
  qty: number;
  onCell: (ref: SlotRef) => void;
  onClear: () => void;
}) {
  const { item, cells } = found;
  return (
    <Card>
      <div className="flex items-start justify-between gap-3 border-b border-line px-4 py-3">
        <div className="min-w-0">
          <h2 className="text-title-s font-semibold text-ink">
            <BidiText text={item.name} />
          </h2>
          <p className="tnum text-[13px] text-ink-2" data-testid="wh-found-summary">
            {cells.length ? foundSummary(cells.length, qty, item.unit) : 'לא משובץ במפה'}
          </p>
        </div>
        <IconButton label="סגור את תוצאת החיפוש" size="s" onClick={onClear}>
          <X className="size-4" />
        </IconButton>
      </div>
      {cells.length > 0 ? (
        <ul aria-label="התאים של המוצר" className="py-1">
          {cells.map(({ ref, rack, st }) => (
            <li key={slotKey(ref)}>
              <button type="button" onClick={() => onCell(ref)} className="flex min-h-11 w-full items-center gap-3 px-4 text-start hover:bg-mist">
                <span className="ltr tnum shrink-0 text-[14px] font-semibold text-ink">{slotCode(rack, ref.level, ref.bay)}</span>
                <span className="min-w-0 flex-1 truncate text-[13px] text-ink-2">
                  קומה {ref.level} · תא {ref.bay}
                </span>
                <span className="tnum shrink-0 text-[13px] text-ink">{st ? `≈ ${fmtQty(st.qty, item.unit, true)}` : 'ריק'}</span>
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="px-4 py-4 text-[14px] text-ink-2">למוצר אין תא במחסן הזה.</p>
      )}
      <div className="flex flex-wrap gap-2 border-t border-line px-4 py-3">
        <Link to={`/items/${item.id}`} className="inline-flex h-8 items-center rounded-s px-3 text-[13px] font-medium text-bag hover:bg-bag-tint">
          לדף המוצר
        </Link>
        {/* After finding a product the next step is usually to count it or check what moved. */}
        {item.low && (
          <span className="self-center">
            <Chip tone="signal" icon={<TriangleAlert className="size-3.5" aria-hidden />}>
              מלאי נמוך
            </Chip>
          </span>
        )}
        <Link to={`/adjustments/new?item=${item.id}`} className={FOUND_ACTION}>
          התאמת מלאי
        </Link>
        <Link to={`/moves?item=${item.id}`} className={FOUND_ACTION}>
          תנועות המוצר
        </Link>
      </div>
    </Card>
  );
}

export const FOUND_ACTION =
  'inline-flex h-8 items-center rounded-s border border-control px-3 text-[13px] font-medium text-ink hover:bg-mist pointer-coarse:h-11';
