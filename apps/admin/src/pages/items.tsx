import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ArrowDown, ArrowUp, Download, PanelLeftClose, PanelLeftOpen, Plus, Search, Trash2 } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { toast } from 'sonner';
import { api, ApiError, unwrap, type Item } from '@/api/client';
import {
  qk,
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
import {
  Button,
  Chip,
  EmptyState,
  ErrorState,
  Field,
  FilterChip,
  IconButton,
  Input,
  PageHeader,
  Select,
  Skeleton,
  Stamp,
} from '@/components/ui';
import { ItemSpecLine, Qty } from '@/features/explain';
import { ItemPreview } from '@/features/item-preview';
import { ProductIcon } from '@/features/product-icon';
import { ProductLookEditor, type LookValue } from '@/features/product-look-editor';
import { cx } from '@/lib/cx';
import { downloadCsv } from '@/lib/csv';
import { fmtNum, fmtQty, num, unitName } from '@/lib/format';
import { coverageByItem, seriesByItem, stockState } from '@/lib/stock';
import { useMedia } from '@/lib/use-media';

type SortKey = 'name' | 'on_hand' | 'available' | 'state' | 'days';
type Sort = { key: SortKey; dir: 1 | -1 };
const WINDOW = 30;

function readPreviewPref() {
  try {
    return localStorage.getItem('pplus.items.preview') !== 'off';
  } catch {
    return true;
  }
}

export function ItemsPage() {
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  // The split view needs room for a useful table beside the 400 px pane.
  const desktop = useMedia('(min-width: 1400px)');
  const filter = params.get('filter') ?? 'all';
  const category = params.get('category') ?? '';
  const selected = params.get('sel');
  const [q, setQ] = useState(params.get('q') ?? '');
  const [debounced, setDebounced] = useState(q);
  const [sort, setSort] = useState<Sort>({ key: 'state', dir: 1 });
  const [previewOn, setPreviewOn] = useState(readPreviewPref);
  const tableRef = useRef<HTMLTableSectionElement>(null);
  const split = desktop && previewOn;

  useEffect(() => {
    const t = setTimeout(() => setDebounced(q.trim()), 150);
    return () => clearTimeout(t);
  }, [q]);
  useEffect(() => {
    try {
      localStorage.setItem('pplus.items.preview', previewOn ? 'on' : 'off');
    } catch {
      /* per-device convenience only */
    }
  }, [previewOn]);

  const filters: ItemFilters = {
    q: debounced || undefined,
    category_id: category || undefined,
    below_reorder_point: filter === 'low' ? true : undefined,
    is_published: filter === 'published' ? true : undefined,
  };
  const list = useItems(filters);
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

  const rows = useMemo(() => {
    const items = [...(list.data?.items ?? [])];
    const rank = { out: 0, low: 1, ok: 2 } as const;
    const days = (it: Item) => coverage?.get(it.id)?.daysLeft ?? 1e9;
    items.sort((a, b) => {
      let d = 0;
      if (sort.key === 'name') d = a.name_he.localeCompare(b.name_he, 'he');
      if (sort.key === 'on_hand') d = num(a.stat.on_hand_display) - num(b.stat.on_hand_display);
      if (sort.key === 'available') d = num(a.stat.available_display) - num(b.stat.available_display);
      if (sort.key === 'days') d = days(a) - days(b);
      if (sort.key === 'state') {
        d = rank[stockState(a)] - rank[stockState(b)];
        if (!d) d = ratio(a, factors) - ratio(b, factors);
      }
      return d * sort.dir;
    });
    return items;
  }, [list.data, sort, factors, coverage]);

  const setParam = (k: string, v: string | null) => {
    const next = new URLSearchParams(params);
    if (v && v !== 'all') next.set(k, v);
    else next.delete(k);
    setParams(next, { replace: true });
  };
  const select = (id: string) => setParam('sel', id);

  // On desktop the preview always shows something: the first row until one is picked.
  const activeId = split ? (rows.some((r) => r.id === selected) ? selected : rows[0]?.id ?? null) : null;

  const open = (id: string) => navigate(`/items/${id}`);
  const onRow = (id: string) => (split ? select(id) : open(id));

  const exportCsv = () =>
    downloadCsv(
      'items',
      ['מק״ט', 'שם', 'קטגוריה', 'במלאי', 'משוריין', 'זמין', 'יחידת תצוגה', 'נקודת הזמנה (יח׳ בסיס)', 'מספיק לימים', 'מפורסם'],
      rows.map((it) => {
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
      }),
    );

  // J/K (or arrows) move through rows; on desktop the preview follows. Enter opens.
  const onKeyDown = (e: KeyboardEvent<HTMLTableSectionElement>) => {
    const trs = [...(tableRef.current?.querySelectorAll<HTMLTableRowElement>('tr[data-href]') ?? [])];
    const i = trs.indexOf(document.activeElement as HTMLTableRowElement);
    let next: HTMLTableRowElement | undefined;
    if (e.key === 'j' || e.key === 'ArrowDown') next = trs[Math.min(trs.length - 1, i + 1)];
    else if (e.key === 'k' || e.key === 'ArrowUp') next = trs[Math.max(0, i - 1)];
    else return;
    e.preventDefault();
    next?.focus();
    if (split && next?.dataset.id) select(next.dataset.id);
  };

  const SortTh = ({ k, children, className }: { k: SortKey; children: string; className?: string }) => (
    <th scope="col" className={className} aria-sort={sort.key === k ? (sort.dir === 1 ? 'ascending' : 'descending') : 'none'}>
      <button
        type="button"
        className="inline-flex items-center gap-1 hover:text-ink"
        onClick={() => setSort((s) => ({ key: k, dir: s.key === k ? ((-s.dir) as 1 | -1) : 1 }))}
      >
        {children}
        {sort.key === k && (sort.dir === 1 ? <ArrowDown className="size-3.5" /> : <ArrowUp className="size-3.5" />)}
      </button>
    </th>
  );

  return (
    <div className="page">
      <PageHeader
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
        actions={
          <>
            {desktop && (
              <Button
                variant="quiet"
                aria-pressed={previewOn}
                icon={previewOn ? <PanelLeftClose className="size-4" /> : <PanelLeftOpen className="size-4" />}
                onClick={() => setPreviewOn((v) => !v)}
              >
                {previewOn ? 'הסתר תצוגה מקדימה' : 'הצג תצוגה מקדימה'}
              </Button>
            )}
            <Button variant="quiet" icon={<Download className="size-4" />} onClick={exportCsv} disabled={!rows.length}>
              ייצוא CSV
            </Button>
            <Button variant="primary" icon={<Plus className="size-4" />} onClick={() => navigate('/items/new')}>
              מוצר חדש
            </Button>
          </>
        }
      />

      <div className={cx('grid gap-6', split && 'grid-cols-[minmax(0,1fr)_400px] 2xl:grid-cols-[minmax(0,1fr)_460px]')}>
        <div className="min-w-0">
          <div className="mb-4 flex flex-wrap items-center gap-2">
            <div className="relative w-full sm:w-80">
              <Search className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-ink-2" aria-hidden />
              <Input
                data-page-filter
                value={q}
                onChange={(e) => setQ(e.target.value)}
                placeholder="שם, מק״ט, ברקוד או מידה (75×90)"
                aria-label="סינון מוצרים"
                className="ps-9"
              />
              <span className="pointer-events-none absolute end-2.5 top-1/2 hidden -translate-y-1/2 sm:block">
                <kbd className="kbd">/</kbd>
              </span>
            </div>
            <div className="flex flex-wrap gap-2" role="group" aria-label="סינון מהיר">
              <FilterChip active={filter === 'all'} onClick={() => setParam('filter', 'all')}>
                הכול
              </FilterChip>
              <FilterChip active={filter === 'low'} onClick={() => setParam('filter', 'low')} count={lowCount}>
                מתחת לנקודת הזמנה
              </FilterChip>
              <FilterChip active={filter === 'published'} onClick={() => setParam('filter', 'published')}>
                מפורסם באתר
              </FilterChip>
            </div>
            <Select
              aria-label="קטגוריה"
              value={category}
              onChange={(e) => setParam('category', e.target.value)}
              className="ms-auto w-full sm:w-52"
            >
              <option value="">כל הקטגוריות</option>
              {categories.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name_he}
                </option>
              ))}
            </Select>
          </div>

          {list.error ? (
            <ErrorState error={list.error} onRetry={() => list.refetch()} />
          ) : list.isLoading ? (
            <div className="space-y-1">
              {Array.from({ length: 8 }, (_, i) => (
                <Skeleton key={i} className="h-12" />
              ))}
            </div>
          ) : !rows.length ? (
            <EmptyState
              text={debounced ? `אין מוצר שמתאים ל„${debounced}”. נסה מק״ט, ברקוד או מידה אחרת.` : 'אין מוצרים שמתאימים לסינון.'}
              action={
                <Button
                  onClick={() => {
                    setQ('');
                    setParams({}, { replace: true });
                  }}
                >
                  נקה סינון
                </Button>
              }
            />
          ) : (
            /* Columns appear by the table's own width (container queries), so the same table
               works full-width on a 1920 screen, beside the preview pane, and on a phone. */
            <div className={cx('@container overflow-x-auto transition-opacity', list.isPlaceholderData && 'opacity-60')}>
              <table className="dt">
                <thead>
                  <tr>
                    <SortTh k="name">מוצר</SortTh>
                    <th scope="col" className="hidden @min-[1040px]:table-cell">
                      מק״ט
                    </th>
                    <th scope="col" className="hidden @min-[1200px]:table-cell">
                      קטגוריה
                    </th>
                    <SortTh k="on_hand" className="num hidden @min-[760px]:table-cell">
                      במלאי
                    </SortTh>
                    <th scope="col" className="num hidden @min-[1280px]:table-cell">
                      משוריין
                    </th>
                    <SortTh k="available" className="num">
                      זמין
                    </SortTh>
                    <SortTh k="state" className="hidden w-[180px] @min-[560px]:table-cell">
                      מול נקודת הזמנה
                    </SortTh>
                    <th scope="col" className="hidden @min-[900px]:table-cell">
                      {WINDOW} יום
                    </th>
                    <SortTh k="days" className="num hidden @min-[660px]:table-cell">
                      מספיק ל־
                    </SortTh>
                    <th scope="col" className="hidden @min-[980px]:table-cell">
                      אתר
                    </th>
                    <th scope="col">מצב</th>
                  </tr>
                </thead>
                <tbody ref={tableRef} onKeyDown={onKeyDown}>
                  {rows.map((it) => {
                    const f = factors.get(it.id) ?? 1;
                    const rp = num(it.reorder_point) / f;
                    const st = stockState(it);
                    const days = coverage?.get(it.id)?.daysLeft ?? null;
                    const values = series?.get(it.id)?.map((v) => v / f);
                    return (
                      <tr
                        key={it.id}
                        data-href
                        data-id={it.id}
                        data-active={activeId === it.id}
                        aria-selected={split ? activeId === it.id : undefined}
                        tabIndex={0}
                        onClick={() => onRow(it.id)}
                        onDoubleClick={() => open(it.id)}
                        onKeyDown={(e) => e.key === 'Enter' && e.target === e.currentTarget && open(it.id)}
                        className="outline-offset-[-2px]"
                      >
                        <td className="relative py-2">
                          {activeId === it.id && <span aria-hidden className="absolute inset-y-1.5 start-0 w-[3px] rounded-e-full bg-bag" />}
                          <div className="flex items-center gap-3">
                          {/* one shared scale (150 cm frame) so bigger products look bigger down the list */}
                          <ProductIcon
                            spec={it.spec}
                            categorySlug={catSlug.get(it.category_id)}
                            name={it.name_he}
                            box={40}
                            frameCm={150}
                            sticker="none"
                            crop={false}
                            className="hidden shrink-0 @min-[420px]:block"
                          />
                          <div className="min-w-0">
                          <Link
                            to={`/items/${it.id}`}
                            tabIndex={-1}
                            onClick={(e) => {
                              e.stopPropagation();
                              if (split) {
                                e.preventDefault();
                                select(it.id);
                              }
                            }}
                            className="font-medium text-ink hover:text-bag"
                          >
                            <BidiText text={it.name_he.split(',')[0]!} />
                          </Link>
                          <div className="cell-sub flex flex-wrap items-baseline gap-x-3 text-[12.5px] text-ink-2">
                            <span className="ltr tnum hidden text-ink-3 @min-[480px]:inline @min-[1040px]:hidden">{it.sku}</span>
                            <ItemSpecLine item={it} />
                          </div>
                          </div>
                          </div>
                        </td>
                        <td className="hidden @min-[1040px]:table-cell">
                          <span className="ltr tnum text-[13px] text-ink-2">{it.sku}</span>
                        </td>
                        <td className="hidden text-ink-2 @min-[1200px]:table-cell">{catName.get(it.category_id) ?? ''}</td>
                        <td className="num hidden @min-[760px]:table-cell">
                          <Qty item={it} figure="on_hand" />
                        </td>
                        <td className="num hidden @min-[1280px]:table-cell">
                          <Qty item={it} figure="reserved" />
                        </td>
                        <td className="num">
                          <Qty item={it} emphasize={st !== 'ok'} />
                        </td>
                        <td className="hidden @min-[560px]:table-cell">
                          <div className="flex items-center gap-3" title={`נקודת הזמנה: ${fmtQty(rp, it.display_uom_code)}`}>
                            <StockGauge available={num(it.stat.available_display)} reorder={rp} className="flex-1" />
                            <span className="tnum w-10 text-[12.5px] text-ink-3">{fmtNum(Math.round(rp * 10) / 10)}</span>
                          </div>
                        </td>
                        <td className="hidden @min-[900px]:table-cell">
                          {values ? (
                            <Sparkline values={values} reference={rp} tone={st === 'ok' ? 'bag' : st === 'low' ? 'signal' : 'danger'} />
                          ) : (
                            <Skeleton className="h-6 w-24" />
                          )}
                        </td>
                        <td className="num hidden @min-[660px]:table-cell">
                          {days === null ? (
                            <span className="text-[13px] text-ink-3">—</span>
                          ) : (
                            <span className={cx(days < 7 ? 'font-medium text-danger' : days < 14 ? 'font-medium text-signal' : 'text-ink')}>
                              {days > 365 ? 'שנה+' : `${fmtNum(Math.round(days))} ימים`}
                            </span>
                          )}
                        </td>
                        <td className="hidden @min-[980px]:table-cell">
                          {it.is_published ? <Stamp>באתר</Stamp> : <span className="text-[13px] text-ink-3">לא מפורסם</span>}
                        </td>
                        <td>
                          {st === 'out' ? (
                            <Chip tone="danger">אזל</Chip>
                          ) : st === 'low' ? (
                            <Chip tone="signal">נמוך</Chip>
                          ) : (
                            <span className="text-[13px] text-ink-3">תקין</span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              {split && (
                <p className="mt-3 text-[12.5px] text-ink-3">
                  לחיצה בוחרת ומציגה בצד. לחיצה כפולה או Enter פותחת את כרטיס המוצר. J/K לדפדוף.
                </p>
              )}
            </div>
          )}
        </div>

        {split && (
          <aside className="sticky top-20 h-[calc(100dvh-104px)] min-h-[520px] overflow-hidden rounded-m border border-line bg-paper">
            {activeId ? (
              <ItemPreview key={activeId} id={activeId} onClose={() => setPreviewOn(false)} />
            ) : (
              <p className="p-6 text-[14px] text-ink-2">בחר מוצר מהרשימה כדי לראות אותו כאן.</p>
            )}
          </aside>
        )}
      </div>
    </div>
  );
}

function ratio(it: Item, factors: Map<string, number>) {
  const rp = num(it.reorder_point) / (factors.get(it.id) ?? 1);
  return rp > 0 ? num(it.stat.available_display) / rp : 99;
}

/* ── New item: six required fields, everything else later (02 §6.2) ── */

type UnitRow = { uom_code: string; factor: string };

export function NewItemPage() {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const categories = useCategories().data ?? [];
  const uoms = useUoms().data ?? [];
  const [form, setForm] = useState({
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
  });
  const [lookV, setLook] = useState<LookValue>({ icon: null, color: '', color_hex: null });
  const [chain, setChain] = useState<UnitRow[]>([]);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [k]: e.target.value }));

  useEffect(() => {
    if (!form.category_id && categories[0]) setForm((f) => ({ ...f, category_id: categories[0]!.id }));
  }, [categories, form.category_id]);

  // Factors to base along the chain: unit → roll (×25) → carton (×10) → …
  const levels = useMemo(() => {
    const out = [{ code: form.base_uom_code, toBase: 1 }];
    chain.forEach((r) => {
      const prev = out[out.length - 1]!;
      out.push({ code: r.uom_code, toBase: prev.toBase * (num(r.factor) || 0) });
    });
    return out;
  }, [chain, form.base_uom_code]);
  const unitCodes = levels.map((l) => l.code);
  const displayFactor = levels.find((l) => l.code === form.display_uom_code)?.toBase ?? 1;

  const create = useMutation({
    mutationFn: () => {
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
            reorder_point: String(num(form.reorder_point) * displayFactor),
            barcode: form.barcode.trim() || null,
            spec,
            units: chain.length ? units : null,
          } as never,
        }),
      );
    },
    onSuccess: (item) => {
      qc.invalidateQueries({ queryKey: qk.items });
      toast.success('המוצר נוצר');
      navigate(`/items/${(item as { id: string }).id}`);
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

  const submit = () => {
    const e: Record<string, string> = {};
    if (!form.name_he.trim()) e.name_he = 'הזן שם מוצר';
    if (!form.sku.trim()) e.sku = 'הזן מק״ט';
    if (form.reorder_point === '' || num(form.reorder_point) < 0) e.reorder_point = 'הזן נקודת הזמנה, 0 או יותר';
    chain.forEach((r, i) => {
      if (!(num(r.factor) > 0)) e[`factor${i}`] = 'הזן כמות גדולה מ-0';
    });
    if (form.barcode && !/^\d{8,14}$/.test(form.barcode)) e.barcode = 'ברקוד הוא 8–14 ספרות';
    setErrors(e);
    if (!Object.keys(e).length) create.mutate();
  };

  const free = uoms.filter((u) => !u.is_weight && !unitCodes.includes(u.code));
  const preview =
    levels.length > 1
      ? [...levels]
          .reverse()
          .map((l, i, arr) => fmtQty(i === 0 ? 100 : (100 * arr[0]!.toBase) / (l.toBase || 1), l.code))
          .join(' = ')
      : null;

  return (
    <div className="mx-auto max-w-[760px]">
      <PageHeader
        back={
          <Link to="/items" className="mb-1 inline-block text-[13px] text-ink-2 hover:text-ink">
            מוצרים
          </Link>
        }
        title="מוצר חדש"
        meta="שישה שדות חובה. מפרט, מחירים ופרסום באתר אפשר להשלים אחר כך בדף המוצר."
      />
      <form
        className="space-y-8"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
        noValidate
      >
        <fieldset className="grid gap-4 sm:grid-cols-2">
          <legend className="mb-3 text-title-s font-semibold">זיהוי</legend>
          <Field label="שם המוצר" htmlFor="name" required error={errors.name_he} className="sm:col-span-2">
            <Input id="name" value={form.name_he} onChange={set('name_he')} invalid={!!errors.name_he} placeholder="שקית אשפה 75×90 ס״מ, 28 מיקרון, LD שחורה" />
          </Field>
          <Field label="מק״ט" htmlFor="sku" required error={errors.sku}>
            <Input id="sku" dir="ltr" value={form.sku} onChange={set('sku')} invalid={!!errors.sku} placeholder="BAG-75x90-28-LD" className="text-end" />
          </Field>
          <Field label="קטגוריה" htmlFor="cat" required>
            <Select id="cat" value={form.category_id} onChange={set('category_id')}>
              {categories.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name_he}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="ברקוד" htmlFor="bc" error={errors.barcode} hint="לא חובה">
            <Input id="bc" numeric value={form.barcode} onChange={set('barcode')} invalid={!!errors.barcode} />
          </Field>
          <div className="grid grid-cols-3 gap-2">
            <Field label="רוחב" htmlFor="w">
              <Input id="w" numeric value={form.w} onChange={set('w')} suffix="ס״מ" />
            </Field>
            <Field label="אורך" htmlFor="h">
              <Input id="h" numeric value={form.h} onChange={set('h')} suffix="ס״מ" />
            </Field>
            <Field label="עובי" htmlFor="mic">
              <Input id="mic" numeric value={form.micron} onChange={set('micron')} suffix="מיק׳" />
            </Field>
          </div>
        </fieldset>

        <fieldset>
          <legend className="mb-3 text-title-s font-semibold">מראה</legend>
          <ProductLookEditor
            value={lookV}
            onChange={(p) => setLook((v) => ({ ...v, ...p }))}
            size={{ size_w_cm: form.w, size_h_cm: form.h, micron: form.micron }}
            categorySlug={categories.find((c) => c.id === form.category_id)?.slug}
            name={form.name_he}
            box={200}
          />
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
                    onChange={(e) => setChain((c) => c.map((x, j) => (j === i ? { ...x, factor: e.target.value } : x)))}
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
          {preview && levels.every((l) => l.toBase > 0) && (
            <p className="mt-4 rounded-s bg-mist px-3 py-2 text-[14px] text-ink">
              <span className="text-ink-2">בדיקה: </span>
              <span className="tnum">{preview}</span>
            </p>
          )}
        </fieldset>

        <fieldset className="grid gap-4 sm:grid-cols-2">
          <legend className="mb-3 text-title-s font-semibold">ספירה והזמנה</legend>
          <Field label="יחידת תצוגה" htmlFor="disp" required hint="היחידה שבה סופרים ורואים את המלאי">
            <Select id="disp" value={form.display_uom_code} onChange={set('display_uom_code')}>
              {unitCodes.map((c) => (
                <option key={c} value={c}>
                  {unitName(c, 2)}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="נקודת הזמנה" htmlFor="rp" required error={errors.reorder_point} hint="מתחת לכמות הזו המוצר יופיע ב„דורש טיפול”">
            <Input
              id="rp"
              numeric
              value={form.reorder_point}
              onChange={set('reorder_point')}
              suffix={unitName(form.display_uom_code)}
              invalid={!!errors.reorder_point}
            />
          </Field>
        </fieldset>

        <div className="flex flex-row-reverse justify-start gap-2 border-t border-line pt-5">
          <Button type="submit" variant="primary" loading={create.isPending}>
            צור מוצר
          </Button>
          <Button type="button" variant="quiet" onClick={() => navigate('/items')}>
            ביטול
          </Button>
        </div>
      </form>
    </div>
  );
}
