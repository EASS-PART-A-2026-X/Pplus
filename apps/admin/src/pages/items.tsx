import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  ArrowDownToLine,
  Check,
  ChevronDown,
  Copy,
  Download,
  EyeOff,
  Globe,
  Plus,
  Sparkles,
  Trash2,
  Truck,
  Wrench,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router';
import { toast } from 'sonner';
import { api, ApiError, unwrap, type Item, type ItemFull } from '@/api/client';
import {
  qk,
  useAllItems,
  useCategories,
  useDisplayFactors,
  useItems,
  useLookups,
  useRecentMoves,
  useUoms,
  type ItemFilters,
} from '@/api/hooks';
import { BidiText } from '@/components/bidi';
import { Sparkline, StockGauge } from '@/components/charts';
import { DataTable, useTableState, type ActiveFilter, type Column, type Sort } from '@/components/data-table';
import { UnsavedChangesDialog } from '@/components/form-status';
import { ItemPicker } from '@/components/item-picker';
import { Button, Chip, Field, FilterChip, IconButton, Input, Kbd, PageHeader, Select, Skeleton, Stamp } from '@/components/ui';
import { BarcodeScanButton } from '@/features/barcode-scan';
import { ItemSpecLine, Qty, shortName } from '@/features/explain';
import { ItemPreview } from '@/features/item-preview';
import { FacetPanel, type FacetRow } from '@/features/item-facets-panel';
import {
  ColumnPicker,
  FilterSheetButton,
  PreviewDrawer,
  ResizeHandle,
  SavedViews,
  SaveViewButton,
} from '@/features/items-list-parts';
import { ProductIcon, ProductThumb } from '@/features/product-icon';
import { ProductLookEditor, type LookValue } from '@/features/product-look-editor';
import { cx } from '@/lib/cx';
import { downloadCsv } from '@/lib/csv';
import { fmtNum, fmtQty, num, unitName } from '@/lib/format';
import { useHotkeys, useUnsavedGuard } from '@/lib/forms';
import {
  BANDS,
  FACET_PARAMS,
  facetCount,
  facetParams,
  factsOf,
  matches,
  parseFacets,
  STOCKS,
  toggleFacet,
  type FacetKey,
  type Facets,
} from '@/lib/item-facets';
import { rememberItemList } from '@/lib/item-nav';
import { chainLevels, cleanSize, ladderSentence, suggestItem } from '@/lib/item-suggest';
import {
  addView,
  applyView,
  COLUMNS_KEY,
  parseColumns,
  parsePreview,
  parseViews,
  PREVIEW_KEY,
  readStore,
  sameView,
  viewParams,
  VIEWS_KEY,
  writeStore,
  type SavedView,
} from '@/lib/items-view';
import { ICONS, iconFor, isIconKind } from '@/lib/product-look';
import { sortRows, withParams, type SortValue } from '@/lib/table';
import { toastUndo } from '@/lib/undo';
import { coverageByItem, seriesByItem, stockState } from '@/lib/stock';
import { useMedia } from '@/lib/use-media';

const WINDOW = 30;
const DEFAULT_SORT: Sort = { key: 'state', dir: 'asc' };
const RANK = { out: 0, low: 1, ok: 2 } as const;
/** "צריך להזמין": out of stock or under the reorder point (the old `filter=low`). */
const isReorder = (f: Facets) => f.stock.size === 2 && f.stock.has('out') && f.stock.has('low');

export function ItemsPage() {
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const phone = useMedia('(max-width: 767px)');
  // From 1280 px the preview takes a column beside the table; below that it is a drawer (ITM-1).
  const inline = useMedia('(min-width: 1280px)');
  const t = useTableState({ filters: FACET_PARAMS, defaultSort: DEFAULT_SORT });
  const facets = useMemo(() => parseFacets((k) => t.filters[k]), [t.filters]);
  const setFacets = (f: Facets) => t.setFilters(facetParams(f));
  const toggle = (key: FacetKey, value: string) => setFacets(toggleFacet(facets, key, value));
  // Selection lives here, so a facet's "בחר את כולם" can add to it (ITM-8).
  const [picked, setPicked] = useState<ReadonlySet<string>>(() => new Set());
  const selected = params.get('sel');
  const [pref, setPref] = useState(() => parsePreview(readStore(PREVIEW_KEY)));
  const [cols, setCols] = useState(() => parseColumns(readStore(COLUMNS_KEY)));
  const [views, setViews] = useState(() => parseViews(readStore(VIEWS_KEY)));
  const wrapRef = useRef<HTMLDivElement>(null);
  const open = Boolean(selected) && !phone;

  const setSel = (id: string | null) => setParams((p) => withParams(p, { sel: id }), { replace: true });
  const close = () => setSel(null);

  // Remember the pane per device: open on the item it showed when the list was left.
  const restored = useRef(false);
  useEffect(() => {
    if (restored.current) return;
    restored.current = true;
    if (!selected && !phone && pref.open && pref.id) setSel(pref.id);
    // once, on arrival
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    if (phone) return;
    writeStore(PREVIEW_KEY, { open: Boolean(selected), id: selected ?? pref.id, width: pref.width });
  }, [selected, pref.width, pref.id, phone]);
  useEffect(() => writeStore(COLUMNS_KEY, cols), [cols]);
  useEffect(() => writeStore(VIEWS_KEY, views), [views]);

  // Esc closes the pane (a dialog above it closes first).
  useHotkeys(
    {
      escape: () => {
        if (document.querySelector('[role="dialog"]')) return;
        close();
      },
    },
    { enabled: open && inline },
  );

  // Space on a focused row opens (or closes) its preview, like a file browser.
  useEffect(() => {
    if (phone) return;
    const on = (e: KeyboardEvent) => {
      if (e.key !== ' ' || e.ctrlKey || e.metaKey || e.altKey) return;
      const tr = e.target instanceof HTMLElement ? e.target : null;
      if (!tr?.matches('tr[data-row]') || !wrapRef.current?.contains(tr)) return;
      e.preventDefault();
      const id = tr.dataset.id;
      if (id) setParams((p) => withParams(p, { sel: p.get('sel') === id ? null : id }), { replace: true });
    };
    window.addEventListener('keydown', on);
    return () => window.removeEventListener('keydown', on);
  }, [phone, setParams]);

  // The server searches (name, SKU, barcode, "75x90"); the facets filter here, so every option can
  // show how many products it would leave.
  const apiFilters: ItemFilters = { q: t.query || undefined };
  const list = useItems(apiFilters);
  const lowCount = useItems({ below_reorder_point: true }).data?.total;
  const categories = useCategories().data ?? [];
  const catName = new Map(categories.map((c) => [c.id, c.name_he]));
  const catSlug = new Map(categories.map((c) => [c.id, c.slug]));
  const factors = useDisplayFactors(list.data?.items);
  const moves = useRecentMoves(WINDOW).data;
  const look = useLookups();

  const coverage = useMemo(
    () => (list.data && moves && look.ready ? coverageByItem(moves, list.data.items, look.internal, WINDOW) : null),
    [list.data, moves, look],
  );
  const series = useMemo(
    () => (list.data && moves && look.ready ? seriesByItem(moves, list.data.items, look.internal, WINDOW) : null),
    [list.data, moves, look],
  );

  const sortValue = (it: Item, key: string): SortValue => {
    switch (key) {
      case 'name':
        return it.name_he;
      case 'sku':
        return it.sku;
      case 'category':
        return catName.get(it.category_id) ?? '';
      case 'on_hand':
        return num(it.stat.on_hand_display);
      case 'reserved':
        return num(it.stat.reserved_display);
      case 'available':
        return num(it.stat.available_display);
      case 'days':
        return coverage?.get(it.id)?.daysLeft ?? null;
      case 'state':
        return RANK[stockState(it)] * 1e6 + Math.min(ratio(it, factors), 1e5);
      default:
        return null;
    }
  };
  const facetRows = useMemo<FacetRow[] | undefined>(
    () => list.data?.items.map((it) => ({ row: it, facts: factsOf(it, stockState(it), catSlug.get(it.category_id)) })),
    // catSlug is rebuilt every render from `categories`
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [list.data, categories.length],
  );
  const items = useMemo(() => facetRows?.filter((r) => matches(r.facts, facets)).map((r) => r.row), [facetRows, facets]);
  const rows = useMemo(
    () => (items ? sortRows(items, t.sort, sortValue) : undefined),
    // sortValue reads factors / coverage / categories, which arrive after the items
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [items, t.sort?.key, t.sort?.dir, factors, coverage, categories.length],
  );

  // The item page's prev/next (ITEM-5) walks this list in the order shown, whatever opens the item.
  const location = useLocation();
  const listFrom = location.pathname + location.search;
  useEffect(() => {
    if (rows?.length) rememberItemList(rows.map((r) => r.id), listFrom);
  }, [rows, listFrom]);

  const csvRows = (list: Item[]) =>
    list.map((it) => {
      const d = coverage?.get(it.id)?.daysLeft;
      return [
        it.sku,
        it.name_he,
        catName.get(it.category_id) ?? '',
        it.stat.on_hand_display,
        it.stat.reserved_display,
        it.stat.available_display,
        unitName(it.display_uom_code),
        it.reorder_point,
        d === null || d === undefined ? '' : Math.round(d),
        it.is_published ? 'כן' : 'לא',
      ];
    });
  const exportCsv = (list: Item[]) =>
    downloadCsv(
      'items',
      ['מק״ט', 'שם', 'קטגוריה', 'במלאי', 'משוריין', 'זמין', 'יחידת תצוגה', 'נקודת הזמנה (יח׳ בסיס)', 'מספיק לימים', 'מפורסם'],
      csvRows(list),
    );

  /* ── bulk actions (ITM-4) ── */

  const refresh = () => qc.invalidateQueries({ queryKey: qk.items });
  /*
   * One request per item (there is no bulk endpoint yet). A failure does not stop the rest: each
   * action reports what was done and what was not, and its undo covers only the items it changed.
   */
  const setActive = async (list: { id: string; version: number }[], on: boolean) => {
    const done: { id: string; version: number }[] = [];
    const failed: unknown[] = [];
    for (const it of list) {
      try {
        const r = (await unwrap(
          api.PATCH('/api/v1/items/{item_id}', {
            params: { path: { item_id: it.id } },
            body: { is_active: on, version: it.version } as never,
          }),
        )) as { id: string; version: number };
        done.push({ id: r.id, version: r.version });
      } catch (e) {
        failed.push(e);
      }
    }
    return { done, failed };
  };
  const setPublished = async (ids: string[], on: boolean) => {
    const done: string[] = [];
    const failed: unknown[] = [];
    for (const id of ids) {
      try {
        await unwrap(
          on
            ? api.POST('/api/v1/items/{item_id}/publish', { params: { path: { item_id: id } } })
            : api.POST('/api/v1/items/{item_id}/unpublish', { params: { path: { item_id: id } } }),
        );
        done.push(id);
      } catch (e) {
        failed.push(e);
      }
    }
    return { done, failed };
  };
  /** "2 מוצרים לא עודכנו: <first server message>". */
  const reportFailed = (failedList: unknown[], fallback: string) => {
    if (!failedList.length) return;
    const first = failedList[0];
    const why = first instanceof ApiError ? first.userMessage : fallback;
    toast.error(`${failedList.length === 1 ? 'מוצר אחד לא עודכן' : `${failedList.length} מוצרים לא עודכנו`}: ${why}`);
  };
  const countText = (n: number) => (n === 1 ? 'מוצר אחד' : `${n} מוצרים`);

  const deactivate = async (sel: Item[], clear: () => void) => {
    const { done, failed: bad } = await setActive(sel, false);
    clear();
    if (done.some((s) => s.id === selected)) close();
    await refresh();
    reportFailed(bad, 'ההשבתה נכשלה. בדוק את החיבור ונסה שוב.');
    if (!done.length) return;
    toastUndo({
      message: done.length === 1 ? 'מוצר אחד הושבת' : `${countText(done.length)} הושבתו`,
      description: 'הם לא יופיעו ברשימות ובבחירת מוצר. ההיסטוריה נשמרת.',
      undoneMessage: done.length === 1 ? 'המוצר הוחזר לפעילות' : 'המוצרים הוחזרו לפעילות',
      undo: async () => {
        const back = await setActive(done, true);
        await refresh();
        reportFailed(back.failed, 'ההחזרה לפעילות נכשלה.');
      },
    });
  };
  const publish = async (sel: Item[], clear: () => void) => {
    const ids = sel.filter((s) => !s.is_published).map((s) => s.id);
    if (!ids.length) {
      toast('כל המוצרים שנבחרו כבר מפורסמים באתר');
      return;
    }
    const { done, failed: bad } = await setPublished(ids, true);
    clear();
    await refresh();
    reportFailed(bad, 'הפרסום נכשל. בדוק את החיבור ונסה שוב.');
    if (!done.length) return;
    toastUndo({
      message: done.length === 1 ? 'מוצר אחד פורסם באתר' : `${countText(done.length)} פורסמו באתר`,
      undoneMessage: 'הפרסום בוטל',
      undo: async () => {
        const back = await setPublished(done, false);
        await refresh();
        reportFailed(back.failed, 'ביטול הפרסום נכשל.');
      },
    });
  };

  /* ── icon filters (ITM-8) ── */

  const stockLabel = (k: string) => STOCKS.find((x) => x.key === k)?.label ?? k;
  const bandLabel = (k: string) => BANDS.find((x) => x.key === k)?.label ?? k;
  const remove = (key: FacetKey, value: string) => () => toggle(key, value);
  const activeFilters: ActiveFilter[] = [
    ...(facets.category ? [{ label: `קטגוריה: ${catName.get(facets.category) ?? '…'}`, onRemove: remove('category', facets.category) }] : []),
    ...(isReorder(facets)
      ? [{ label: 'צריך להזמין', onRemove: () => setFacets({ ...facets, stock: new Set() }) }]
      : [...facets.stock].map((k) => ({ label: `מלאי: ${stockLabel(k)}`, onRemove: remove('stock', k) }))),
    ...(facets.web ? [{ label: 'באתר', onRemove: remove('web', '1') }] : []),
    ...[...facets.size].map((k) => ({ label: `מידה: ${k}`, onRemove: remove('size', k) })),
    ...[...facets.band].map((k) => ({ label: `עובי: ${bandLabel(k)}`, onRemove: remove('band', k) })),
    ...[...facets.color].map((k) => ({ label: `צבע: ${k}`, onRemove: remove('color', k) })),
  ];
  const pick = (hits: Item[], name: string) => {
    const next = new Set([...picked, ...hits.map((h) => h.id)]);
    const added = next.size - picked.size;
    setPicked(next);
    toast(added ? `${countText(added)} נוספו לבחירה (${name})` : `כל המוצרים של „${name}” כבר נבחרו`);
  };
  const reorderChip = (
    <FilterChip
      active={isReorder(facets)}
      count={lowCount}
      onClick={() => setFacets({ ...facets, stock: isReorder(facets) ? new Set() : new Set(['out', 'low'] as const) })}
    >
      צריך להזמין
    </FilterChip>
  );
  const panel = facetRows ? (
    <FacetPanel rows={facetRows} facets={facets} categories={categories} onToggle={toggle} onPick={pick} />
  ) : null;

  /* ── saved views (ITM-6) ── */

  const current = viewParams(params);
  const activeView = views.find((v) => sameView(v.params, current)) ?? null;
  const viewName = [
    ...activeFilters.map((f) => f.label.replace(/^(קטגוריה|מלאי|מידה|עובי|צבע): /, '')),
    t.query ? `„${t.query}”` : null,
  ]
    .filter(Boolean)
    .join(' · ');
  const saveView = (name: string) => {
    setViews((v) => addView(v, name, current, `v${Date.now().toString(36)}`));
    toast.success(`התצוגה „${name.trim()}” נשמרה`);
  };
  const removeView = (view: SavedView) => {
    const before = views;
    setViews((v) => v.filter((x) => x.id !== view.id));
    toastUndo({ message: `התצוגה „${view.name}” נמחקה`, undo: () => setViews(before), undoneMessage: 'התצוגה הוחזרה' });
  };
  const apply = (view: SavedView) => {
    setParams((p) => applyView(p, activeView?.id === view.id ? {} : view.params), { replace: true });
    if (activeView?.id === view.id) t.setQ('');
  };

  /* ── columns (ITM-2, ITM-5) ── */

  const nameCol: Column<Item> = {
    id: 'name',
    header: 'מוצר',
    sortValue: (it) => it.name_he,
    skeleton: 'w-48',
    className: '@min-[560px]:min-w-[260px]',
    cellClassName: 'py-2',
    cell: (it) => (
      <div className="flex items-center gap-3">
        <div className="min-w-0">
          <Link
            to={`/items/${it.id}`}
            tabIndex={-1}
            onClick={(e) => {
              e.stopPropagation();
              if (!phone) {
                e.preventDefault();
                setSel(it.id);
              }
            }}
            className="font-medium text-ink hover:text-bag"
          >
            <BidiText text={shortName(it.name_he)} />
          </Link>
          <div className="cell-sub flex flex-wrap items-baseline gap-x-3 text-[12.5px] text-ink-2">
            <span className={cx('ltr tnum hidden text-ink-3 @min-[480px]:inline', cols.sku && '@min-[1040px]:hidden')}>{it.sku}</span>
            <ItemSpecLine item={it} />
          </div>
        </div>
      </div>
    ),
  };
  const optional: (Column<Item> & { id: keyof typeof cols })[] = [
    {
      id: 'sku',
      header: 'מק״ט',
      className: 'hidden @min-[1040px]:table-cell',
      cell: (it) => <span className="ltr tnum text-[13px] text-ink-2">{it.sku}</span>,
    },
    {
      id: 'category',
      header: 'קטגוריה',
      className: 'hidden @min-[1200px]:table-cell',
      cell: (it) => <span className="text-ink-2">{catName.get(it.category_id) ?? ''}</span>,
    },
    {
      id: 'on_hand',
      header: 'במלאי',
      num: true,
      firstDir: 'asc',
      sortValue: (it) => num(it.stat.on_hand_display),
      className: 'hidden @min-[640px]:table-cell',
      cell: (it) => <Qty item={it} figure="on_hand" />,
    },
    {
      id: 'reserved',
      header: 'משוריין',
      num: true,
      sortValue: (it) => num(it.stat.reserved_display),
      className: 'hidden @min-[640px]:table-cell',
      cell: (it) => <Qty item={it} figure="reserved" />,
    },
  ];
  const available: Column<Item> = {
    id: 'available',
    header: 'זמין',
    num: true,
    sortValue: (it) => num(it.stat.available_display),
    cell: (it) => {
      const st = stockState(it);
      // "במלאי" only when it differs from "זמין" (ITM-2): a reservation is the exception.
      const differs = num(it.stat.on_hand_display) !== num(it.stat.available_display);
      return (
        <>
          <Qty item={it} emphasize={st !== 'ok'} />
          {differs && !cols.on_hand && (
            <div className="cell-sub tnum text-[12px] text-ink-3" data-on-hand="">
              מתוך {fmtQty(it.stat.on_hand_display, it.display_uom_code, true)}
            </div>
          )}
        </>
      );
    },
  };
  const tail: (Column<Item> & { id: keyof typeof cols })[] = [
    {
      id: 'state',
      header: 'מול נקודת הזמנה',
      sortable: true,
      sortValue: (it) => sortValue(it, 'state'),
      className: 'hidden w-[180px] @min-[560px]:table-cell',
      cell: (it) => {
        const rp = num(it.reorder_point) / (factors.get(it.id) ?? 1);
        return (
          <div className="flex items-center gap-3" title={`נקודת הזמנה: ${fmtQty(rp, it.display_uom_code)}`}>
            <StockGauge available={num(it.stat.available_display)} reorder={rp} className="flex-1" />
            <span className="tnum w-10 text-[12.5px] text-ink-3">{fmtNum(Math.round(rp * 10) / 10)}</span>
          </div>
        );
      },
    },
    {
      id: 'spark',
      header: `${WINDOW} יום`,
      className: 'hidden w-24 @min-[900px]:table-cell',
      cell: (it) => {
        const f = factors.get(it.id) ?? 1;
        const st = stockState(it);
        const values = series?.get(it.id)?.map((v) => v / f);
        return values ? (
          <Sparkline values={values} reference={num(it.reorder_point) / f} tone={st === 'ok' ? 'bag' : st === 'low' ? 'signal' : 'danger'} />
        ) : (
          <Skeleton className="h-6 w-24" />
        );
      },
    },
    {
      id: 'days',
      header: 'מספיק ל־',
      num: true,
      sortValue: (it) => coverage?.get(it.id)?.daysLeft ?? null,
      className: 'hidden @min-[660px]:table-cell',
      cell: (it) => {
        const days = coverage?.get(it.id)?.daysLeft ?? null;
        return days === null ? (
          <span className="text-[13px] text-ink-3">—</span>
        ) : (
          <span className={cx(days < 7 ? 'font-medium text-danger' : days < 14 ? 'font-medium text-signal' : 'text-ink')}>
            {days > 365 ? 'שנה+' : `${fmtNum(Math.round(days))} ימים`}
          </span>
        );
      },
    },
    {
      id: 'site',
      header: 'אתר',
      className: 'hidden @min-[980px]:table-cell',
      cell: (it) => (it.is_published ? <Stamp>באתר</Stamp> : null),
    },
    {
      id: 'status',
      header: 'מצב',
      // Only the exceptions: a healthy row stays empty (ITM-2).
      cell: (it) => {
        const st = stockState(it);
        return st === 'out' ? <Chip tone="danger">אזל</Chip> : st === 'low' ? <Chip tone="signal">נמוך</Chip> : null;
      },
    },
  ];
  const columns: Column<Item>[] = [
    nameCol,
    ...optional.filter((c) => cols[c.id]),
    available,
    ...tail.filter((c) => cols[c.id]),
  ];

  const preview = selected ? <ItemPreview key={selected} id={selected} onClose={close} /> : null;
  const filterCount = facetCount(facets);

  const table = (
    <div ref={wrapRef} className={cx('relative min-w-0', phone && '[&_input[type=search]]:pe-20')}>
      <SavedViews views={views} activeId={activeView?.id ?? null} onApply={apply} onRemove={removeView} />
      {phone && (
        // Inside the search field's end: camera scan (when the browser can) and the filter sheet (ITM-7).
        <div className={cx('absolute end-1 z-10 flex h-10 items-center gap-0.5', views.length ? 'top-11' : 'top-0')}>
          <BarcodeScanButton onScan={(code) => t.setQ(code)} />
          <FilterSheetButton active={filterCount}>
            {() =>
              facetRows ? <FacetPanel rows={facetRows} facets={facets} categories={categories} onToggle={toggle} layout="sheet" /> : null
            }
          </FilterSheetButton>
        </div>
      )}
      <DataTable
        label="מוצרים"
        rows={rows}
        columns={columns}
        rowKey={(it) => it.id}
        rowLabel={(it) => shortName(it.name_he)}
        state={t}
        search={{ placeholder: 'שם, מק״ט, ברקוד או מידה (75×90)' }}
        activeFilters={activeFilters}
        beforeTable={phone ? null : panel}
        selected={picked}
        onSelectedChange={setPicked}
        selectCell={(it, s) => (
          <button
            type="button"
            role="checkbox"
            aria-checked={s.checked}
            aria-label={s.label}
            title={s.checked ? 'בטל בחירה' : 'בחר (Shift לטווח)'}
            onClick={(e) => s.toggle(e.shiftKey)}
            className={cx(
              'group/sel relative grid rounded-m border-2 p-0.5 transition-colors',
              s.checked ? 'border-bag bg-bag-tint' : 'border-transparent hover:border-line-strong',
            )}
          >
            <ProductThumb spec={it.spec} categorySlug={catSlug.get(it.category_id)} name={it.name_he} size={40} tag={false} />
            <span
              aria-hidden
              className={cx(
                'absolute -start-1.5 -top-1.5 grid size-5 place-items-center rounded-full transition-transform',
                s.checked
                  ? 'scale-100 bg-bag text-on-accent'
                  : 'scale-0 border border-line-strong bg-paper text-transparent group-hover/sel:scale-100 group-focus-visible/sel:scale-100',
              )}
            >
              <Check className="size-3" strokeWidth={3} />
            </span>
          </button>
        )}
        toolbar={
          phone ? (
            reorderChip
          ) : (
            <>
              {reorderChip}
              <BarcodeScanButton onScan={(code) => t.setQ(code)} />
              {Object.keys(current).length > 0 && !activeView && <SaveViewButton suggest={viewName || 'התצוגה שלי'} onSave={saveView} />}
              <ColumnPicker value={cols} onChange={setCols} />
            </>
          )
        }
        loading={list.isLoading}
        error={list.error}
        onRetry={() => list.refetch()}
        stale={list.isPlaceholderData}
        empty="עוד אין מוצרים. צור את הראשון."
        emptyAction={
          <Button variant="primary" icon={<Plus className="size-4" />} onClick={() => navigate('/items/new')}>
            מוצר חדש
          </Button>
        }
        noResults={
          t.query ? `אין מוצר שמתאים ל„${t.query}”. נסה מק״ט, ברקוד או מידה אחרת.` : 'אין מוצרים שמתאימים לסינון.'
        }
        noResultsAction={
          t.query && !/^\d{8,14}$/.test(t.query) ? (
            <Button variant="quiet" icon={<Plus className="size-4" />} onClick={() => navigate(`/items/new?name=${encodeURIComponent(t.query)}`)}>
              צור מוצר בשם „{t.query}”
            </Button>
          ) : t.query ? (
            <Button variant="quiet" icon={<Plus className="size-4" />} onClick={() => navigate(`/items/new?barcode=${encodeURIComponent(t.query)}`)}>
              צור מוצר עם הברקוד
            </Button>
          ) : undefined
        }
        onRowClick={(it) => (phone ? navigate(`/items/${it.id}`) : setSel(it.id))}
        onRowOpen={(it) => navigate(`/items/${it.id}`)}
        onRowFocus={(it) => open && setSel(it.id)}
        activeKey={open ? selected : null}
        rowActions={
          phone
            ? undefined
            : (it) => (
                <>
                  <IconButton size="s" label="קבלה" onClick={() => navigate(`/receipts/new?items=${it.id}`)}>
                    <ArrowDownToLine className="size-4" aria-hidden />
                  </IconButton>
                  <IconButton size="s" label="משלוח" onClick={() => navigate(`/shipments/new?items=${it.id}`)}>
                    <Truck className="size-4" aria-hidden />
                  </IconButton>
                  <IconButton size="s" label="התאמה" onClick={() => navigate(`/adjustments/new?items=${it.id}`)}>
                    <Wrench className="size-4" aria-hidden />
                  </IconButton>
                </>
              )
        }
        bulkActions={(sel, clear) => (
          <>
            <Button size="s" variant="primary" icon={<ArrowDownToLine className="size-3.5" />} onClick={() => navigate(`/receipts/new?items=${sel.map((s) => s.id).join(',')}`)}>
              צור קבלה
            </Button>
            <Button size="s" icon={<Globe className="size-3.5" />} onClick={() => void publish(sel, clear)}>
              פרסם באתר
            </Button>
            <Button size="s" icon={<EyeOff className="size-3.5" />} onClick={() => void deactivate(sel, clear)}>
              השבת
            </Button>
            <Button size="s" variant="quiet" icon={<Download className="size-3.5" />} onClick={() => exportCsv(sel)}>
              ייצוא
            </Button>
          </>
        )}
        hint={
          phone
            ? undefined
            : 'לחיצה על תמונת המוצר בוחרת אותו (Shift לטווח). לחיצה על השורה או רווח פותחים תצוגה מקדימה, Esc סוגר. Enter פותח את הכרטיס. J/K לדפדוף, X לבחירה.'
        }
      />
    </div>
  );

  return (
    <div className="page">
      <PageHeader
        phoneFab={false}
        title="מוצרים"
        meta={
          list.data ? (
            <>
              <span className="tnum">{list.data.total}</span> מוצרים
              {lowCount ? (
                <>
                  , <span className="tnum font-medium text-signal">{lowCount}</span> מתחת לנקודת הזמנה
                </>
              ) : null}
            </>
          ) : (
            'טוען מלאי…'
          )
        }
        primary={{ label: 'מוצר חדש', icon: <Plus className="size-4" />, to: '/items/new' }}
        overflow={[
          { label: 'ייצוא CSV', icon: <Download />, onSelect: () => rows && exportCsv(rows), disabled: !rows?.length },
        ]}
      />

      {/* One stable tree, so opening the pane never remounts the table (focus and selection stay). */}
      <div className="grid gap-6" style={open && inline ? { gridTemplateColumns: `minmax(0,1fr) ${pref.width}px` } : undefined}>
        {table}
        {open && inline && (
          <aside className="sticky top-20 h-[calc(100dvh-104px)] min-h-[520px] rounded-m border border-line bg-paper">
            <ResizeHandle width={pref.width} onChange={(w) => setPref((p) => ({ ...p, width: w }))} />
            <div className="h-full overflow-hidden rounded-m">{preview}</div>
          </aside>
        )}
      </div>
      {!inline && !phone && (
        <PreviewDrawer open={open} onClose={close}>
          {preview}
        </PreviewDrawer>
      )}
    </div>
  );
}

function ratio(it: Item, factors: Map<string, number>) {
  const rp = num(it.reorder_point) / (factors.get(it.id) ?? 1);
  return rp > 0 ? num(it.stat.available_display) / rp : 99;
}

/* ── New item: three required fields, everything else later (02 §6.2, NEW-1…5) ── */

type UnitRow = { uom_code: string; factor: string };
type Form = {
  name_he: string;
  sku: string;
  category_id: string;
  base_uom_code: string;
  display_uom_code: string;
  reorder_point: string;
  barcode: string;
  w: string;
  h: string;
  micron: string;
};
type Unique = { state: 'idle' | 'checking' | 'free' | 'taken'; name?: string };

const EMPTY: Form = {
  name_he: '',
  sku: '',
  category_id: '',
  base_uom_code: 'unit',
  display_uom_code: 'unit',
  reorder_point: '',
  barcode: '',
  w: '',
  h: '',
  micron: '',
};
const NO_LOOK: LookValue = { icon: null, color: '', color_hex: null };

function validate(k: keyof Form, f: Form): string {
  const v = f[k].trim();
  if (k === 'name_he' && !v) return 'הזן שם מוצר';
  if (k === 'sku' && !v) return 'הזן מק״ט';
  if (k === 'barcode' && v && !/^\d{8,14}$/.test(v)) return 'ברקוד הוא 8–14 ספרות';
  if (k === 'reorder_point' && v && !(/^\d+(\.\d+)?$/.test(v) && num(v) >= 0)) return 'הזן נקודת הזמנה, 0 או יותר';
  return '';
}

/**
 * SKU / barcode uniqueness while typing (G-4): an exact lookup after a pause. The barcode has an
 * exact filter (`GET /items?barcode=`); the SKU goes through the search and is matched exactly here.
 */
function useUnique(kind: 'sku' | 'barcode', value: string, valid: boolean): Unique {
  const [res, setRes] = useState<Unique>({ state: 'idle' });
  useEffect(() => {
    const v = value.trim();
    if (!v || !valid) {
      setRes({ state: 'idle' });
      return;
    }
    let live = true;
    setRes({ state: 'checking' });
    const timer = setTimeout(async () => {
      try {
        const query = kind === 'barcode' ? { barcode: v, limit: 5 } : { q: v, limit: 50 };
        const data = (await unwrap(api.GET('/api/v1/items', { params: { query } }))) as { items: Item[] };
        const hit = data.items.find((i) => (kind === 'barcode' ? i.barcode === v : i.sku.toLowerCase() === v.toLowerCase()));
        if (live) setRes(hit ? { state: 'taken', name: hit.name_he } : { state: 'free' });
      } catch {
        // The server still checks on create; a failed lookup never blocks.
        if (live) setRes({ state: 'idle' });
      }
    }, 350);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [kind, value, valid]);
  return res;
}

/** Rebuild the form from an existing item, without its SKU and barcode (NEW-2 "שכפל ממוצר קיים"). */
function fromItem(it: ItemFull): { form: Form; chain: UnitRow[]; look: LookValue } {
  const chain: UnitRow[] = [];
  let parent = it.base_uom_code;
  for (let i = 0; i < it.units.length; i++) {
    const next = it.units.find((u) => u.parent_uom_code === parent && u.uom_code !== parent);
    if (!next) break;
    chain.push({ uom_code: next.uom_code, factor: String(num(next.factor_to_parent)) });
    parent = next.uom_code;
  }
  const disp = it.units.find((u) => u.uom_code === it.display_uom_code);
  const f = num(disp?.factor_to_base) || 1;
  const s = it.spec as Record<string, unknown>;
  const str = (v: unknown) => (typeof v === 'string' || typeof v === 'number' ? String(v) : '');
  return {
    form: {
      name_he: it.name_he,
      sku: '',
      barcode: '',
      category_id: it.category_id,
      base_uom_code: it.base_uom_code,
      display_uom_code: it.display_uom_code,
      reorder_point: String(Math.round((num(it.reorder_point) / f) * 1000) / 1000),
      w: cleanSize(str(s.size_w_cm)) ?? '',
      h: cleanSize(str(s.size_h_cm)) ?? '',
      micron: cleanSize(str(s.micron)) ?? '',
    },
    chain,
    look: {
      icon: isIconKind(s.icon) ? s.icon : null,
      color: str(s.color),
      color_hex: typeof s.color_hex === 'string' ? s.color_hex : null,
    },
  };
}

export function NewItemPage() {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [params] = useSearchParams();
  const categories = useCategories().data ?? [];
  const uoms = useUoms().data ?? [];
  const allItems = useAllItems().data;
  const [form, setForm] = useState<Form>(() => ({
    ...EMPTY,
    name_he: params.get('name') ?? '',
    barcode: params.get('barcode') ?? '',
  }));
  const [lookV, setLook] = useState<LookValue>(NO_LOOK);
  const [lookOpen, setLookOpen] = useState(false);
  const [chain, setChain] = useState<UnitRow[]>([]);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [copiedFrom, setCopiedFrom] = useState<string | null>(null);
  const [leaving, setLeaving] = useState<string | null>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  const skuRef = useRef<HTMLInputElement>(null);

  const change = (k: keyof Form) => (e: { target: { value: string } }) => {
    const next = { ...form, [k]: e.target.value };
    setForm(next);
    // A shown error re-checks as you type, so it disappears the moment it is fixed.
    if (errors[k]) setErrors((er) => ({ ...er, [k]: validate(k, next) }));
  };
  const blur = (k: keyof Form) => () => setErrors((er) => ({ ...er, [k]: validate(k, form) }));

  useEffect(() => {
    if (!form.category_id && categories[0]) setForm((f) => ({ ...f, category_id: categories[0]!.id }));
  }, [categories, form.category_id]);

  // ?from=<id>: start as a copy of that item (the item page's "שכפל").
  const fromId = params.get('from');
  const copy = async (id: string) => {
    try {
      const it = (await unwrap(api.GET('/api/v1/items/{item_id}', { params: { path: { item_id: id } } }))) as ItemFull;
      const c = fromItem(it);
      setForm(c.form);
      setChain(c.chain);
      setLook(c.look);
      setErrors({});
      setCopiedFrom(shortName(it.name_he));
      toast.success(`הפרטים הועתקו מ„${shortName(it.name_he)}”. הזן מק״ט וברקוד חדשים.`);
      setTimeout(() => skuRef.current?.focus(), 0);
    } catch (e) {
      toast.error(e instanceof ApiError ? e.userMessage : 'טעינת המוצר להעתקה נכשלה.');
    }
  };
  useEffect(() => {
    if (fromId) void copy(fromId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fromId]);

  const levels = useMemo(() => chainLevels(form.base_uom_code, chain), [chain, form.base_uom_code]);
  const unitCodes = levels.map((l) => l.code);
  const displayFactor = levels.find((l) => l.code === form.display_uom_code)?.toBase ?? 1;
  const ladder = ladderSentence(levels);

  const skuCheck = useUnique('sku', form.sku, Boolean(form.sku.trim()));
  const bcCheck = useUnique('barcode', form.barcode, /^\d{8,14}$/.test(form.barcode.trim()));
  const skuTaken = skuCheck.state === 'taken' ? `המק״ט כבר קיים במערכת (${shortName(skuCheck.name ?? '')})` : '';
  const bcTaken = bcCheck.state === 'taken' ? `הברקוד כבר שייך ל„${shortName(bcCheck.name ?? '')}”` : '';

  const cat = categories.find((c) => c.id === form.category_id);
  const suggestion = useMemo(
    () =>
      suggestItem({
        categoryName: cat?.name_he,
        categorySlug: cat?.slug,
        siblingSkus: (allItems ?? []).filter((i) => i.category_id === form.category_id).map((i) => i.sku),
        w: form.w,
        h: form.h,
        micron: form.micron,
      }),
    [cat, allItems, form.category_id, form.w, form.h, form.micron],
  );
  const showSuggestion = suggestion && (suggestion.sku !== form.sku.trim() || suggestion.name !== form.name_he.trim());

  // After "צור והוסף עוד" the kept category / units / look are not unsaved work.
  const [kept, setKept] = useState(false);
  const dirty =
    !leaving &&
    (Boolean(form.name_he || form.sku || form.barcode || form.w || form.h || form.micron || form.reorder_point) ||
      (!kept && Boolean(chain.length || lookV.icon || lookV.color_hex)));
  const guard = useUnsavedGuard(dirty);
  useEffect(() => {
    if (leaving) navigate(`/items/${leaving}`);
  }, [leaving, navigate]);

  const create = useMutation({
    mutationFn: (_v: { another: boolean }) => {
      const units = [
        { uom_code: form.base_uom_code },
        ...chain.map((r, i) => ({ uom_code: r.uom_code, parent_uom_code: unitCodes[i]!, factor_to_parent: r.factor })),
      ];
      const spec: Record<string, string> = {};
      if (form.w) spec.size_w_cm = form.w;
      if (form.h) spec.size_h_cm = form.h;
      if (form.micron) spec.micron = form.micron;
      if (lookV.icon) spec.icon = lookV.icon;
      if (lookV.color.trim()) spec.color = lookV.color.trim();
      if (lookV.color_hex) spec.color_hex = lookV.color_hex;
      return unwrap(
        api.POST('/api/v1/items', {
          body: {
            name_he: form.name_he.trim(),
            sku: form.sku.trim(),
            category_id: form.category_id,
            base_uom_code: form.base_uom_code,
            display_uom_code: form.display_uom_code,
            // NEW-5: left empty means 0 until there is a month of moves to suggest from.
            reorder_point: String(num(form.reorder_point) * displayFactor),
            barcode: form.barcode.trim() || null,
            spec,
            units: chain.length ? units : null,
          } as never,
        }),
      );
    },
    onSuccess: (item, { another }) => {
      const id = (item as { id: string }).id;
      qc.invalidateQueries({ queryKey: qk.items });
      if (!another) {
        toast.success('המוצר נוצר');
        setLeaving(id);
        return;
      }
      // "צור והוסף עוד": keep the category, units and look — the next size in a series.
      toast.success(`המוצר „${shortName(form.name_he.trim())}” נוצר`, {
        action: { label: 'פתח', onClick: () => navigate(`/items/${id}`) },
      });
      setForm((f) => ({ ...f, name_he: '', sku: '', barcode: '', w: '', h: '', micron: '', reorder_point: '' }));
      setErrors({});
      setCopiedFrom(null);
      setKept(true);
      setTimeout(() => nameRef.current?.focus(), 0);
    },
    onError: (e) => {
      if (e instanceof ApiError && e.problem?.errors?.length) {
        const map: Record<string, string> = {};
        e.problem.errors.forEach((er) => (map[String(er.loc[er.loc.length - 1])] = er.message_he));
        setErrors(map);
      }
      toast.error(e instanceof ApiError ? e.userMessage : 'יצירת המוצר נכשלה. בדוק את החיבור ונסה שוב.');
    },
  });

  const submit = (another = false) => {
    if (create.isPending) return;
    const e: Record<string, string> = {};
    for (const k of ['name_he', 'sku', 'barcode', 'reorder_point'] as const) {
      const m = validate(k, form);
      if (m) e[k] = m;
    }
    if (!e.sku && skuTaken) e.sku = skuTaken;
    if (!e.barcode && bcTaken) e.barcode = bcTaken;
    chain.forEach((r, i) => {
      if (!(num(r.factor) > 0)) e[`factor${i}`] = 'הזן כמות גדולה מ-0';
    });
    setErrors(e);
    if (Object.keys(e).length) {
      const first = document.querySelector<HTMLElement>('[aria-invalid="true"]');
      first?.focus();
      return;
    }
    create.mutate({ another });
  };

  useHotkeys({ 'mod+s': () => submit(false), 'mod+enter': () => submit(false) }, { enabled: !guard.blocked });

  const free = uoms.filter((u) => !u.is_weight && !unitCodes.includes(u.code));
  const lookKind = iconFor({ icon: lookV.icon }, cat?.slug, form.name_he);
  const lookLabel = ICONS.find((i) => i.kind === lookKind)?.label ?? '';

  return (
    <div className="mx-auto max-w-[760px]">
      <PageHeader
        back={
          <Link to="/items" className="mb-1 inline-block text-[13px] text-ink-2 hover:text-ink">
            מוצרים
          </Link>
        }
        title="מוצר חדש"
        meta="שם, מק״ט וקטגוריה הם החובה. מפרט, מחירים ופרסום באתר אפשר להשלים אחר כך בדף המוצר."
      />

      <div className="mb-6 flex flex-wrap items-center gap-3 rounded-m border border-line bg-mist/50 px-4 py-3">
        <Copy className="size-4 text-ink-2" aria-hidden />
        <span className="text-[13.5px] text-ink-2">{copiedFrom ? <>הועתק מ„{copiedFrom}”. אפשר לבחור מוצר אחר:</> : 'שכפל ממוצר קיים:'}</span>
        <div className="min-w-56 flex-1">
          <ItemPicker value={null} onChange={(it) => void copy(it.id)} label="מוצר לשכפול" />
        </div>
      </div>

      <form
        className="space-y-8"
        onSubmit={(e) => {
          e.preventDefault();
          submit(false);
        }}
        noValidate
      >
        <fieldset className="grid gap-4 sm:grid-cols-2">
          <legend className="mb-3 text-title-s font-semibold">זיהוי</legend>
          <Field label="שם המוצר" htmlFor="name" required error={errors.name_he} className="sm:col-span-2">
            <Input
              ref={nameRef}
              id="name"
              value={form.name_he}
              onChange={change('name_he')}
              onBlur={blur('name_he')}
              invalid={!!errors.name_he}
              placeholder="שקית אשפה 75×90 ס״מ, 28 מיקרון, LD שחורה"
            />
          </Field>
          <Field
            label="מק״ט"
            htmlFor="sku"
            required
            error={errors.sku || skuTaken}
            hint={skuCheck.state === 'checking' ? 'בודק שהמק״ט פנוי…' : skuCheck.state === 'free' ? 'המק״ט פנוי' : undefined}
          >
            <Input
              ref={skuRef}
              id="sku"
              dir="ltr"
              value={form.sku}
              onChange={change('sku')}
              onBlur={blur('sku')}
              invalid={!!(errors.sku || skuTaken)}
              placeholder="BAG-75x90-28-LD"
              className="text-end"
            />
          </Field>
          <Field label="קטגוריה" htmlFor="cat" required>
            <Select id="cat" value={form.category_id} onChange={change('category_id')}>
              {categories.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name_he}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="ברקוד" htmlFor="bc" error={errors.barcode || bcTaken} hint={bcCheck.state === 'checking' ? 'בודק…' : 'לא חובה'}>
            <Input id="bc" numeric value={form.barcode} onChange={change('barcode')} onBlur={blur('barcode')} invalid={!!(errors.barcode || bcTaken)} />
          </Field>
          <div className="grid grid-cols-3 gap-2">
            <Field label="רוחב" htmlFor="w">
              <Input id="w" numeric value={form.w} onChange={change('w')} suffix="ס״מ" />
            </Field>
            <Field label="אורך" htmlFor="h">
              <Input id="h" numeric value={form.h} onChange={change('h')} suffix="ס״מ" />
            </Field>
            <Field label="עובי" htmlFor="mic">
              <Input id="mic" numeric value={form.micron} onChange={change('micron')} suffix="מיק׳" />
            </Field>
          </div>
          {showSuggestion && suggestion && (
            <div
              role="status"
              aria-label="הצעה למק״ט ולשם"
              className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-m border border-bag/30 bg-bag-tint/50 px-4 py-3 sm:col-span-2"
            >
              <Sparkles className="size-4 shrink-0 text-bag" aria-hidden />
              <div className="min-w-0 flex-1 text-[13.5px]">
                <span className="text-ink-2">הצעה לפי הקטגוריה והמידות: </span>
                <span className="ltr tnum font-medium" data-suggested-sku="">
                  {suggestion.sku}
                </span>
                <span className="text-ink-2"> · </span>
                <span className="font-medium" data-suggested-name="">
                  <BidiText text={suggestion.name} />
                </span>
              </div>
              <Button
                type="button"
                size="s"
                onClick={() => {
                  const next = { ...form, sku: suggestion.sku, name_he: suggestion.name };
                  setForm(next);
                  setErrors((er) => ({ ...er, sku: '', name_he: '' }));
                }}
              >
                השתמש בהצעה
              </Button>
            </div>
          )}
        </fieldset>

        <fieldset>
          <legend className="mb-3 text-title-s font-semibold">מראה</legend>
          {/* NEW-4: folded by default, with the icon the category suggests. */}
          <div className="flex flex-wrap items-center gap-3 rounded-m border border-line px-4 py-2.5">
            <span className="grid size-11 place-items-center rounded-s bg-mist">
              <ProductIcon
                spec={{ size_w_cm: '60', size_h_cm: '70', color: lookV.color, color_hex: lookV.color_hex }}
                kind={lookKind}
                box={40}
                frameCm={90}
                sticker="none"
              />
            </span>
            <p className="min-w-0 flex-1 text-[13.5px]" data-look-summary="">
              <span className="text-ink-2">סמל: </span>
              <span className="font-medium">{lookLabel}</span>
              {!lookV.icon && <span className="text-ink-3"> (מוצע לפי הקטגוריה)</span>}
              <span className="text-ink-2"> · צבע: </span>
              <span className="font-medium">{lookV.color || (lookV.color_hex ? <span className="ltr tnum">{lookV.color_hex}</span> : 'לא נבחר')}</span>
            </p>
            <Button
              type="button"
              size="s"
              variant="quiet"
              aria-expanded={lookOpen}
              aria-controls="look-editor"
              icon={<ChevronDown className={cx('size-4 transition-transform', lookOpen && 'rotate-180')} />}
              onClick={() => setLookOpen((o) => !o)}
            >
              {lookOpen ? 'סגור' : 'שנה'}
            </Button>
          </div>
          {lookOpen && (
            <div id="look-editor" className="mt-3">
              <ProductLookEditor
                value={lookV}
                onChange={(p) => setLook((v) => ({ ...v, ...p }))}
                size={{ size_w_cm: form.w, size_h_cm: form.h, micron: form.micron }}
                categorySlug={cat?.slug}
                name={form.name_he}
                box={200}
              />
            </div>
          )}
        </fieldset>

        <fieldset>
          <legend className="mb-1 text-title-s font-semibold">יחידות מידה</legend>
          <p className="mb-4 text-[13px] text-ink-2">
            כל יחידה מוגדרת לפי היחידה שמתחתיה. המערכת מחשבת את ההמרה ליחידת הבסיס, כך שאי אפשר ליצור טבלה סותרת.
          </p>
          <div className="space-y-2">
            <div className="flex items-center gap-3">
              <span className="w-24 text-[13px] text-ink-2">יחידת בסיס</span>
              <Select
                aria-label="יחידת בסיס"
                value={form.base_uom_code}
                onChange={(e) => setForm((f) => ({ ...f, base_uom_code: e.target.value, display_uom_code: e.target.value }))}
                className="w-40"
              >
                {uoms
                  .filter((u) => !u.is_weight)
                  .map((u) => (
                    <option key={u.code} value={u.code}>
                      {unitName(u.code, 1)}
                    </option>
                  ))}
              </Select>
            </div>
            {chain.map((r, i) => (
              <div key={i} className="flex flex-wrap items-start gap-3">
                <span className="mt-2.5 w-24 text-[13px] text-ink-2">1</span>
                <Select
                  aria-label={`יחידה ${i + 2}`}
                  value={r.uom_code}
                  onChange={(e) => setChain((c) => c.map((x, j) => (j === i ? { ...x, uom_code: e.target.value } : x)))}
                  className="w-40"
                >
                  {[r.uom_code, ...free.map((u) => u.code)].map((code) => (
                    <option key={code} value={code}>
                      {unitName(code, 1)}
                    </option>
                  ))}
                </Select>
                <span className="mt-2.5 text-[14px]">=</span>
                <div className="w-44">
                  <Input
                    numeric
                    aria-label={`כמה ${unitName(unitCodes[i]!)} ב${unitName(r.uom_code, 1)}`}
                    value={r.factor}
                    onChange={(e) => {
                      const v = e.target.value;
                      setChain((c) => c.map((x, j) => (j === i ? { ...x, factor: v } : x)));
                      if (errors[`factor${i}`] && num(v) > 0) setErrors((er) => ({ ...er, [`factor${i}`]: '' }));
                    }}
                    onBlur={() => setErrors((er) => ({ ...er, [`factor${i}`]: num(r.factor) > 0 ? '' : 'הזן כמות גדולה מ-0' }))}
                    suffix={unitName(unitCodes[i]!)}
                    invalid={!!errors[`factor${i}`]}
                  />
                  {errors[`factor${i}`] && <p className="mt-1 text-[13px] text-danger">{errors[`factor${i}`]}</p>}
                </div>
                {i === chain.length - 1 && (
                  <IconButton
                    type="button"
                    label="הסר יחידה"
                    onClick={() => {
                      setChain((c) => c.slice(0, -1));
                      setErrors((er) => ({ ...er, [`factor${i}`]: '' }));
                      if (form.display_uom_code === r.uom_code) setForm((f) => ({ ...f, display_uom_code: f.base_uom_code }));
                    }}
                  >
                    <Trash2 className="size-4" />
                  </IconButton>
                )}
              </div>
            ))}
            {free.length > 0 && (
              <Button
                type="button"
                variant="quiet"
                size="s"
                icon={<Plus className="size-4" />}
                onClick={() => setChain((c) => [...c, { uom_code: free[0]!.code, factor: '' }])}
              >
                הוסף יחידה גדולה יותר
              </Button>
            )}
          </div>
          {/* NEW-3: the chain as one live sentence. */}
          {ladder && (
            <p className="mt-4 rounded-s bg-mist px-3 py-2 text-[14px] text-ink" data-unit-ladder="" aria-live="polite">
              <span className="tnum">{ladder}</span>
            </p>
          )}
        </fieldset>

        <fieldset className="grid gap-4 sm:grid-cols-2">
          <legend className="mb-3 text-title-s font-semibold">ספירה והזמנה</legend>
          <Field label="יחידת תצוגה" htmlFor="disp" required hint="היחידה שבה סופרים ורואים את המלאי">
            <Select id="disp" value={form.display_uom_code} onChange={change('display_uom_code')}>
              {unitCodes.map((c) => (
                <option key={c} value={c}>
                  {unitName(c, 2)}
                </option>
              ))}
            </Select>
          </Field>
          <Field
            label="נקודת הזמנה"
            htmlFor="rp"
            error={errors.reorder_point}
            hint="אפשר להשאיר 0 — אחרי חודש של תנועות כרטיס המוצר יציע ערך. מתחת לכמות הזו המוצר יופיע ב„דורש טיפול”."
          >
            <Input
              id="rp"
              numeric
              value={form.reorder_point}
              onChange={change('reorder_point')}
              onBlur={blur('reorder_point')}
              placeholder="0"
              suffix={unitName(form.display_uom_code)}
              invalid={!!errors.reorder_point}
            />
          </Field>
        </fieldset>

        {/* NEW-2: the actions stay in reach while the form scrolls (above the phone's bottom tabs). */}
        <StickyActions>
          <Button type="submit" variant="primary" loading={create.isPending && !create.variables?.another}>
            צור מוצר
          </Button>
          <Button type="button" loading={create.isPending && create.variables?.another} onClick={() => submit(true)}>
            צור והוסף עוד
          </Button>
          <Button type="button" variant="quiet" onClick={() => navigate('/items')}>
            ביטול
          </Button>
          <span className="me-auto hidden text-[12.5px] text-ink-3 md:inline">
            <span dir="ltr">
              <Kbd>Ctrl</Kbd>+<Kbd>Enter</Kbd>
            </span>{' '}
            או{' '}
            <span dir="ltr">
              <Kbd>Ctrl</Kbd>+<Kbd>S</Kbd>
            </span>{' '}
            יוצרים את המוצר
          </span>
        </StickyActions>
      </form>
      <UnsavedChangesDialog guard={guard} body="המוצר עוד לא נוצר. אם תצא עכשיו הפרטים שמילאת יאבדו." />
    </div>
  );
}

function StickyActions({ children }: { children: ReactNode }) {
  return (
    <div
      className="sticky bottom-[calc(68px+env(safe-area-inset-bottom))] z-20 -mx-4 flex flex-row-reverse flex-wrap items-center justify-start gap-2 border-t border-line bg-paper/95 px-4 py-3 backdrop-blur md:bottom-0"
      data-sticky-actions=""
    >
      {children}
    </div>
  );
}
