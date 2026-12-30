import { useQueryClient } from '@tanstack/react-query';
import { ArrowDownToLine, Check, Download, EyeOff, Globe, Plus, Truck, Wrench } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router';
import { toast } from 'sonner';
import { api, ApiError, unwrap, type Item } from '@/api/client';
import { fetchItems, qk, useCategories, useDisplayFactors, useItemFacets, useItemMatches, useItemPages, useLocations, useLookups, useRecentMoves, type ItemQuery, type ItemSort } from '@/api/hooks';
import { BidiText } from '@/components/bidi';
import { Sparkline, StockGauge } from '@/components/charts';
import { DataTable, useTableState, type ActiveFilter, type Column, type Sort } from '@/components/data-table';
import { Button, Chip, IconButton, PageHeader, Skeleton, Stamp } from '@/components/ui';
import { BarcodeScanButton } from '@/features/barcode-scan';
import { ItemSpecLine, Qty, shortName } from '@/features/explain';
import { ItemPreview } from '@/features/item-preview';
import { FacetPanel } from '@/features/item-facets-panel';
import { runningOut, StockStatus } from '@/features/items/stock-overview';
import { ShortcutsButton } from '@/features/items/shortcuts-button';
import { ColumnPicker, FilterSheetButton, PreviewDrawer, ResizeHandle, SavedViews, SaveViewButton } from '@/features/items-list-parts';
import { ProductThumb } from '@/features/product-icon';
import { cx } from '@/lib/cx';
import { downloadCsv } from '@/lib/csv';
import { fmtNum, fmtQty, num, unitName } from '@/lib/format';
import { useHotkeys } from '@/lib/forms';
import { BANDS, FACET_PARAMS, facetCount, facetParams, facetQuery, optionQuery, parseFacets, STOCKS, toggleFacet, type FacetKey, type Facets } from '@/lib/item-facets';
import { rememberItemList } from '@/lib/item-nav';
import { addView, applyView, COLUMNS_KEY, parseColumns, parsePreview, parseViews, PREVIEW_KEY, readStore, sameView, viewParams, VIEWS_KEY, writeStore, type SavedView } from '@/lib/items-view';
import { serializeSort, withParams } from '@/lib/table';
import { toastUndo } from '@/lib/undo';
import { coverageByItem, seriesByItem, stockState } from '@/lib/stock';
import { useMedia } from '@/lib/use-media';

const WINDOW = 30;
const DEFAULT_SORT: Sort = { key: 'state', dir: 'asc' };
/** Rows per server page; "הצג עוד" loads the next one. */
const PAGE = 50;
/** The columns the server sorts by (backlog IF5). */
const SERVER_SORTS = new Set(['name', 'sku', 'category', 'on_hand', 'reserved', 'available', 'state', 'days']);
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
  const [collecting, setCollecting] = useState(false);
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
    // Deliberately once, on arrival (guarded by `restored`): it reads the stored preview preference
    // as it was when the page opened. Re-running it when `selected` changes would reopen a pane the
    // user just closed, so the omitted deps (selected, phone, pref, setSel) are safe to leave out.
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

  // The server searches (name, SKU, barcode, "75x90"), filters by the facets, counts every option
  // and sorts (backlog IF1–IF5); the list loads a page at a time.
  const base: ItemQuery = useMemo(() => ({ q: t.query || undefined }), [t.query]);
  const query: ItemQuery = useMemo(() => ({ ...base, ...facetQuery(facets) }), [base, facets]);
  const sortParam = t.sort && SERVER_SORTS.has(t.sort.key) ? (serializeSort(t.sort) as ItemSort) : null;
  const list = useItemPages(query, sortParam, PAGE);
  const rows = list.items;
  const facetData = useItemFacets(query).data;
  // The morning check counts the searched list before any facet.
  const overviewData = useItemFacets(base).data;
  const categoriesData = useCategories().data;
  const categories = useMemo(() => categoriesData ?? [], [categoriesData]);
  const catName = useMemo(() => new Map(categories.map((c) => [c.id, c.name_he])), [categories]);
  const catSlug = useMemo(() => new Map(categories.map((c) => [c.id, c.slug])), [categories]);
  const factors = useDisplayFactors(rows);
  const movesQ = useRecentMoves(WINDOW);
  const moves = movesQ.data;
  const locationsQ = useLocations();
  const look = useLookups();

  const coverage = useMemo(
    () => (rows && moves && look.ready ? coverageByItem(moves, rows, look.internal, WINDOW) : null),
    [rows, moves, look],
  );
  const series = useMemo(
    () => (rows && moves && look.ready ? seriesByItem(moves, rows, look.internal, WINDOW) : null),
    [rows, moves, look],
  );
  // "ייגמר בשבועיים": every healthy product of the search, measured here. `soonOf` is null until what
  // it measures with (moves, locations) has loaded.
  const healthy = useItemMatches({ ...base, stock_state: ['ok'] });
  const soonOf = useMemo(() => {
    if (!moves || !look.ready) return null;
    return (list: Item[]) => runningOut(list.map((row) => ({ row, stock: 'ok' as const })), coverageByItem(moves, list, look.internal, WINDOW));
  }, [moves, look]);
  const soon = useMemo(() => (healthy.data && soonOf ? soonOf(healthy.data) : []), [healthy.data, soonOf]);
  const forecastParts = [healthy, movesQ, locationsQ];
  const forecast = forecastParts.some((p) => p.isError && !p.data) ? 'failed' : healthy.data && !healthy.isPlaceholderData && soonOf ? 'ready' : 'loading';
  const retryForecast = () => forecastParts.forEach((p) => p.isError && void p.refetch());

  // The item page's prev/next (ITEM-5) walks this list in the order shown, whatever opens the item.
  const location = useLocation();
  const listFrom = location.pathname + location.search;
  useEffect(() => {
    if (rows?.length) rememberItemList(rows.map((r) => r.id), listFrom);
  }, [rows, listFrom]);

  const csvRows = (list: Item[]) => {
    const cover = moves && look.ready ? coverageByItem(moves, list, look.internal, WINDOW) : null;
    return list.map((it) => {
      const d = cover?.get(it.id)?.daysLeft;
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
  };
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
  // Picked products the list has not loaded yet, so the selection bar can act on them.
  const pickedRows = useRef(new Map<string, Item>());
  const selectedRowsOf = useCallback(
    (keys: ReadonlySet<string>) => {
      const loaded = (rows ?? []).filter((r) => keys.has(r.id));
      const seen = new Set(loaded.map((r) => r.id));
      const rest = [...keys].filter((k) => !seen.has(k)).map((k) => pickedRows.current.get(k));
      return [...loaded, ...rest.filter((r): r is Item => Boolean(r))];
    },
    [rows],
  );
  const pick = (hits: Item[], name: string) => {
    for (const h of hits) pickedRows.current.set(h.id, h);
    const next = new Set([...picked, ...hits.map((h) => h.id)]);
    const added = next.size - picked.size;
    setPicked(next);
    toast(added ? `${countText(added)} נוספו לבחירה (${name})` : `כל המוצרים של „${name}” כבר נבחרו`);
  };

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

  const pickOption = (key: FacetKey, value: string, name: string) =>
    void fetchItems({ ...base, ...optionQuery(facets, key, value) })
      .then((hits) => pick(hits, name))
      .catch(() => toast.error('הבחירה נכשלה. בדוק את החיבור ונסה שוב.'));

  const panel = facetData ? (
    <FacetPanel
      data={facetData}
      facets={facets}
      categories={categories}
      onToggle={toggle}
      onPick={pickOption}
      trailing={
        phone ? undefined : (
          <>
            {Object.keys(current).length > 0 && !activeView && <SaveViewButton suggest={viewName || 'התצוגה שלי'} onSave={saveView} />}
            <ColumnPicker value={cols} onChange={setCols} />
            <ShortcutsButton />
          </>
        )
      }
    />
  ) : null;

  /* ── columns (ITM-2, ITM-5) ── */

  const nameCol: Column<Item> = {
    id: 'name',
    header: 'מוצר',
    sortable: true,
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
            <ItemSpecLine item={{ spec: withoutNamedSize(it) }} />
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
      cell: (it) => <span className="whitespace-nowrap text-ink-2">{catName.get(it.category_id) ?? ''}</span>,
    },
    {
      id: 'on_hand',
      header: 'במלאי',
      num: true,
      firstDir: 'asc',
      sortable: true,
      className: 'hidden @min-[640px]:table-cell',
      cell: (it) => <Qty item={it} figure="on_hand" />,
    },
    {
      id: 'reserved',
      header: 'משוריין',
      num: true,
      sortable: true,
      className: 'hidden @min-[640px]:table-cell',
      cell: (it) => <Qty item={it} figure="reserved" />,
    },
  ];
  const available: Column<Item> = {
    id: 'available',
    header: 'זמין',
    num: true,
    sortable: true,
    cell: (it) => {
      const st = stockState(it);
      // "במלאי" only when it differs from "זמין" (ITM-2): a reservation is the exception.
      const differs = num(it.stat.on_hand_display) !== num(it.stat.available_display);
      return (
        <>
          <Qty item={it} emphasize={st !== 'ok'} />
          {/* On a phone the state rides under the figure, so the name gets the width. */}
          {phone && cols.status && st !== 'ok' && (
            <div className="mt-1">
              <StateChip state={st} />
            </div>
          )}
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
      className: 'hidden w-[180px] @min-[560px]:table-cell',
      cell: (it) => {
        const rp = num(it.reorder_point) / (factors.get(it.id) ?? 1);
        // No bare figure beside the gauge: next to "available" it read as another quantity.
        return (
          // A healthy row's gauge steps back, so the eye lands on the rows that need something.
          <div title={`נקודת הזמנה: ${fmtQty(rp, it.display_uom_code)}`} className={cx(stockState(it) === 'ok' && 'opacity-40')}>
            <StockGauge available={num(it.stat.available_display)} reorder={rp} />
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
      sortable: true,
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
      cell: (it) => <StateChip state={stockState(it)} />,
    },
  ];
  // "מצב" and "אתר" only show exceptions: with no exception among the shown rows the column is blank,
  // so it is left out (until the rows load it stays, so the skeleton keeps its shape).
  const hasValue: Partial<Record<keyof typeof cols, boolean>> = rows
    ? { status: rows.some((it) => stockState(it) !== 'ok'), site: rows.some((it) => it.is_published) }
    : {};
  const columns: Column<Item>[] = [
    nameCol,
    ...optional.filter((c) => cols[c.id]),
    available,
    ...tail.filter((c) => cols[c.id] && hasValue[c.id] !== false && !(phone && c.id === 'status')),
  ];

  // Right above the table, under the filters: the morning check (what to order, how the list stands),
  // in one strip — the "צריך להזמין" filter, the split by state and one receipt for all of it.
  const toggleReorder = () => setFacets({ ...facets, stock: isReorder(facets) ? new Set() : new Set(['out', 'low'] as const) });
  const stockCount = (k: 'out' | 'low' | 'ok') => overviewData?.stock_state.find((o) => o.value === k)?.count ?? 0;
  // Both lists are read again, whole, when asked: a page that fails stops the receipt rather than shortening it.
  const receipt = async () => {
    if (!soonOf || collecting) return;
    setCollecting(true);
    try {
      const [need, ok] = await Promise.all([fetchItems({ ...base, stock_state: ['out', 'low'] }), fetchItems({ ...base, stock_state: ['ok'] })]);
      const ids = new Set([...need.map((n) => n.id), ...soonOf(ok).map((s) => s.it.id)]);
      navigate(`/receipts/new?items=${[...ids].join(',')}`);
    } catch {
      toast.error('טעינת המוצרים נכשלה. בדוק את החיבור ונסה שוב.');
    } finally {
      setCollecting(false);
    }
  };
  const overview = overviewData ? (
    <StockStatus
      counts={{ out: stockCount('out'), low: stockCount('low'), ok: stockCount('ok') }}
      soon={soon}
      forecast={forecast}
      collecting={collecting}
      onRetry={retryForecast}
      catSlug={catSlug}
      active={facets.stock}
      reorderActive={isReorder(facets)}
      onReorder={toggleReorder}
      onSelect={(k) => setFacets({ ...facets, stock: facets.stock.size === 1 && facets.stock.has(k) ? new Set() : new Set([k]) })}
      onOpen={(it) => (phone ? navigate(`/items/${it.id}`) : setSel(it.id))}
      onReceipt={() => void receipt()}
    />
  ) : null;
  // A bar on the row's start edge (the right, in RTL) so out / low rows stand out while scrolling.
  const edgeClass = (it: Item) => {
    const st = stockState(it);
    return st === 'out'
      ? '[&>td:first-child]:shadow-[inset_-3px_0_0_var(--color-danger)]'
      : st === 'low'
        ? '[&>td:first-child]:shadow-[inset_-3px_0_0_var(--color-signal)]'
        : undefined;
  };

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
              facetData ? <FacetPanel data={facetData} facets={facets} categories={categories} onToggle={toggle} layout="sheet" /> : null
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
        beforeTable={
          <>
            {phone ? null : panel}
            {overview}
          </>
        }
        rowClassName={edgeClass}
        selected={picked}
        onSelectedChange={setPicked}
        selectedRowsOf={selectedRowsOf}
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
          phone ? undefined : (
            <>
              <BarcodeScanButton onScan={(code) => t.setQ(code)} />
            </>
          )
        }
        loading={list.isLoading}
        error={list.error}
        onRetry={() => list.refetch()}
        stale={list.isPlaceholderData}
        pageSize={0}
        total={list.total}
        loadMore={{
          hasMore: Boolean(list.hasNextPage),
          loading: list.isFetchingNextPage,
          onLoadMore: () => void list.fetchNextPage(),
          label: `הצג עוד ${fmtNum(Math.min(PAGE, (list.total ?? 0) - (rows?.length ?? 0)))}`,
        }}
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
      />
    </div>
  );

  return (
    <div className="page">
      <PageHeader
        phoneFab={false}
        title="מוצרים"
        meta={overviewData ? <><span className="tnum">{fmtNum(overviewData.total)}</span> מוצרים</> : 'טוען מלאי…'}
        primary={{ label: 'מוצר חדש', icon: <Plus className="size-4" />, to: '/items/new' }}
        overflow={[
          {
            label: 'ייצוא CSV',
            icon: <Download />,
            // Every matching product in the order shown, not only the loaded pages.
            onSelect: () =>
              void fetchItems(query, sortParam)
                .then(exportCsv)
                .catch(() => toast.error('הייצוא נכשל. בדוק את החיבור ונסה שוב.')),
            disabled: !rows?.length,
          },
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

function StateChip({ state }: { state: ReturnType<typeof stockState> }) {
  return state === 'out' ? <Chip tone="danger">אזל</Chip> : state === 'low' ? <Chip tone="signal">נמוך</Chip> : null;
}

/** The spec for the row's second line, without the size when the name already says it ("שקית 75×90 ס״מ"). */
function withoutNamedSize(it: Item): Item['spec'] {
  const { size_w_cm: w, size_h_cm: h, ...rest } = it.spec as Record<string, unknown>;
  if (!w) return it.spec;
  const dims = h ? `${Number(w)}×${Number(h)}` : `${Number(w)}`;
  return shortName(it.name_he).includes(dims) ? (rest as Item['spec']) : it.spec;
}
