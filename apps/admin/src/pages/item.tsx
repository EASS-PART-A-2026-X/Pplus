import * as Sw from '@radix-ui/react-switch';
import * as T from '@radix-ui/react-tabs';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  Archive,
  ArchiveRestore,
  ArrowDownToLine,
  ChevronLeft,
  ChevronRight,
  Copy,
  CopyPlus,
  ExternalLink,
  Globe,
  Link2,
  Pencil,
  Printer,
  Truck,
  Undo2,
  Wrench,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router';
import { toast } from 'sonner';
import { api, ApiError, unwrap, type ItemFull, type Move } from '@/api/client';
import { qk, useAudit, useCategories, useDocIndex, useItem, useLookups, useRecentMoves } from '@/api/hooks';
import { BidiText } from '@/components/bidi';
import { FlowBars, StepChart } from '@/components/charts';
import { UnitToggle, useUnitPref } from '@/components/numbers';
import {
  Button,
  Chip,
  EmptyState,
  ErrorState,
  IconButton,
  Input,
  PageHeader,
  Select,
  Skeleton,
  Stamp,
  type OverflowItem,
} from '@/components/ui';
import { BarcodeLabelPrint } from '@/features/barcode-label';
import { ItemSpecLine, Qty, shortName, unitFactor } from '@/features/explain';
import { InlineField, numberError, useInlineEditing } from '@/features/inline-edit';
import { MoveKindChips, type MoveKind } from '@/features/item/move-kind-chips';
import { ReorderDelta } from '@/features/item/reorder-delta';
import { ScrollTabList } from '@/features/item/scroll-tab-list';
import { StockRunway } from '@/features/item/stock-runway';
import { TopCustomers } from '@/features/item/top-customers';
import { ProductLookEditor, type LookValue } from '@/features/product-look-editor';
import { copyText } from '@/lib/clipboard';
import { cx } from '@/lib/cx';
import { useHotkeys } from '@/lib/forms';
import {
  dayKey,
  fmtDate,
  fmtDateTime,
  fmtDay,
  fmtNum,
  fmtNum1,
  fmtQty,
  fmtSigned,
  fmtTime,
  num,
  unitName,
} from '@/lib/format';
import { isItemNavList, itemNeighbours, readItemList, rememberItemList } from '@/lib/item-nav';
import { AUDIT_ACTION, DOC_KIND, FIELD_LABEL } from '@/lib/labels';
import { dailyOnHand, signedBase, stockState, withRunningBalance } from '@/lib/stock';
import { toastUndo } from '@/lib/undo';
import { putUnitFactor } from '@/features/unit-factors';
import { useMedia } from '@/lib/use-media';
import { EntityNotFound } from '@/pages/not-found';

/** The moves table and the chart read one year of moves; the chart shows a part of it. */
const HISTORY_DAYS = 365;
const RANGES = [30, 90, 365] as const;
type Range = (typeof RANGES)[number];
const MOVES_PAGE = 20;

type EditRequest = { tab: string; field: string; n: number };

export function ItemPage() {
  const { id } = useParams();
  const { data: item, error, refetch } = useItem(id);
  const categories = useCategories().data ?? [];
  const [tab, setTab] = useState('stock');
  const [req, setReq] = useState<EditRequest | null>(null);

  if (error instanceof ApiError && error.status === 404) return <EntityNotFound entity="item" />;
  if (error) return <ErrorState error={error} onRetry={() => refetch()} />;
  if (!item)
    return (
      <div className="page space-y-4">
        <Skeleton className="h-10 w-96" />
        <Skeleton className="h-28" />
        <Skeleton className="h-72" />
      </div>
    );

  const cat = categories.find((c) => c.id === item.category_id);
  const editIn = (t: string, field: string) => {
    setTab(t);
    setReq({ tab: t, field, n: Date.now() });
  };
  const reqFor = (t: string) => (req?.tab === t ? req : null);

  return (
    <div className="page">
      <ItemHeader item={item} categoryName={cat?.name_he} onEdit={editIn} />

      <Kpis item={item} />

      <div
        key={item.id}
        className="mt-8 grid grid-cols-[minmax(0,1fr)] gap-8 xl:grid-cols-[minmax(0,1fr)_300px] 2xl:grid-cols-[minmax(0,1fr)_340px]"
      >
        <T.Root dir="rtl" value={tab} onValueChange={setTab} className="min-w-0">
          <ScrollTabList label="פרטי המוצר">
            {[
              ['stock', 'מלאי'],
              ['spec', 'מפרט'],
              ['units', 'יחידות מידה'],
              ['reorder', 'נקודת הזמנה'],
              ['site', 'אתר'],
              ['history', 'היסטוריה'],
            ].map(([v, l]) => (
              <T.Trigger
                key={v}
                value={v!}
                className="relative h-11 shrink-0 px-3 text-[14px] text-ink-2 transition-colors hover:text-ink data-[state=active]:font-semibold data-[state=active]:text-ink data-[state=active]:after:absolute data-[state=active]:after:inset-x-2 data-[state=active]:after:-bottom-px data-[state=active]:after:h-[3px] data-[state=active]:after:rounded-t-full data-[state=active]:after:bg-bag"
              >
                {l}
              </T.Trigger>
            ))}
          </ScrollTabList>
          <T.Content value="stock">
            <StockTab item={item} />
          </T.Content>
          <T.Content value="spec">
            <SpecTab item={item} request={reqFor('spec')} />
          </T.Content>
          <T.Content value="units">
            <UnitsTab item={item} request={reqFor('units')} />
          </T.Content>
          <T.Content value="reorder">
            <ReorderTab item={item} request={reqFor('reorder')} />
          </T.Content>
          <T.Content value="site">
            <SiteTab item={item} />
          </T.Content>
          <T.Content value="history">
            <HistoryTab item={item} />
          </T.Content>
        </T.Root>
        <ItemFacts item={item} onEdit={editIn} />
      </div>
    </div>
  );
}

/* ── Saving: one field at a time, applied at once, with "בטל" (ITEM-1, G-3) ── */

type Body = Record<string, unknown>;

function errorText(e: unknown, fallback = 'השמירה נכשלה. בדוק את החיבור ונסה שוב.') {
  return e instanceof ApiError ? e.userMessage : fallback;
}

function useItemEdit(item: ItemFull) {
  const qc = useQueryClient();
  const latest = useCallback(() => qc.getQueryData<ItemFull>(qk.item(item.id)) ?? item, [qc, item]);

  /** PATCH /items/{id} with the version last read (the client adds the Idempotency-Key). */
  const send = useCallback(
    async (body: Body) => {
      const res = (await unwrap(
        api.PATCH('/api/v1/items/{item_id}', {
          params: { path: { item_id: item.id } },
          body: { ...body, version: latest().version } as never,
        }),
      )) as ItemFull | undefined;
      if (res && typeof res === 'object' && 'version' in res) qc.setQueryData(qk.item(item.id), res);
      void qc.invalidateQueries({ queryKey: qk.items });
      return res;
    },
    [qc, item.id, latest],
  );

  const fail = useCallback(
    (e: unknown) => {
      if (e instanceof ApiError && e.status === 409) void qc.invalidateQueries({ queryKey: qk.item(item.id) });
      toast.error(errorText(e));
    },
    [qc, item.id],
  );

  /** Saves now; the toast offers to put back `prev` (computed at undo time when a function). */
  const change = useCallback(
    async (what: string, next: Body, prev: Body | (() => Body), message = 'השינויים נשמרו') => {
      try {
        await send(next);
      } catch (e) {
        fail(e);
        return false;
      }
      toastUndo({
        message,
        description: what,
        undoneMessage: 'השינוי בוטל',
        undo: async () => {
          try {
            await send(typeof prev === 'function' ? prev() : prev);
          } catch (e) {
            if (e instanceof ApiError && e.status === 409) void qc.invalidateQueries({ queryKey: qk.item(item.id) });
            throw new Error(errorText(e, 'בדוק את החיבור ונסה שוב.'));
          }
        },
      });
      return true;
    },
    [send, fail, qc, item.id],
  );

  return useMemo(() => ({ latest, send, change, fail }), [latest, send, change, fail]);
}

function usePublish(item: ItemFull) {
  const qc = useQueryClient();
  const call = (on: boolean) =>
    unwrap(
      on
        ? api.POST('/api/v1/items/{item_id}/publish', { params: { path: { item_id: item.id } } })
        : api.POST('/api/v1/items/{item_id}/unpublish', { params: { path: { item_id: item.id } } }),
    ).then(() => qc.invalidateQueries({ queryKey: qk.items }));
  return useMutation({
    mutationFn: call,
    onSuccess: (_d, on) =>
      toastUndo({
        message: on ? 'המוצר פורסם באתר' : 'המוצר הוסר מהאתר',
        undoneMessage: on ? 'הפרסום בוטל' : 'המוצר חזר לאתר',
        undo: () =>
          call(!on).catch((e: unknown) => {
            throw new Error(errorText(e, 'בדוק את החיבור ונסה שוב.'));
          }),
      }),
    onError: (e) => toast.error(errorText(e, 'הפעולה נכשלה.')),
  });
}

/* ── Header: breadcrumb + prev/next, name, identifiers, actions (G-2, ITEM-4, ITEM-5) ── */

function ItemHeader({ item, categoryName, onEdit }: { item: ItemFull; categoryName?: string; onEdit: (tab: string, field: string) => void }) {
  const navigate = useNavigate();
  const phone = useMedia('(max-width: 767px)');
  const st = stockState(item);
  const edit = useItemEdit(item);
  const publish = usePublish(item);
  const [printing, setPrinting] = useState(false);
  const nav = useItemNav(item.id);
  const donePrinting = useCallback(() => setPrinting(false), []);

  const receipt = () => navigate(`/receipts/new?items=${item.id}`);
  const adjust = () => navigate(`/adjustments/new?items=${item.id}`);
  const editItem = () => onEdit('spec', 'name_he');

  const overflow: OverflowItem[] = [
    ...(phone
      ? ([
          { label: 'קבלה', icon: <ArrowDownToLine />, onSelect: receipt },
          { label: 'תקן יתרה', icon: <Wrench />, onSelect: adjust },
          { label: 'ערוך מוצר', icon: <Pencil />, onSelect: editItem },
          'separator',
        ] as OverflowItem[])
      : []),
    { label: 'שכפל מוצר', icon: <CopyPlus />, onSelect: () => navigate(`/items/new?from=${item.id}`) },
    { label: 'הדפס מדבקת ברקוד', icon: <Printer />, onSelect: () => setPrinting(true) },
    { label: 'העתק קישור', icon: <Link2 />, onSelect: () => void copyText(window.location.href, 'הקישור למוצר הועתק') },
    {
      label: item.is_published ? 'הסר מהאתר' : 'פרסם באתר',
      icon: <Globe />,
      disabled: publish.isPending,
      onSelect: () => publish.mutate(!item.is_published),
    },
    'separator',
    item.is_active
      ? {
          label: 'השבת מוצר',
          icon: <Archive />,
          danger: true,
          onSelect: () => void edit.change(shortName(item.name_he), { is_active: false }, { is_active: true }, 'המוצר הושבת'),
        }
      : {
          label: 'הפעל מוצר',
          icon: <ArchiveRestore />,
          onSelect: () => void edit.change(shortName(item.name_he), { is_active: true }, { is_active: false }, 'המוצר הופעל'),
        },
  ];

  return (
    <>
      <PageHeader
        back={
          <div className="mb-1 flex items-center justify-between gap-3">
            <Link to={nav.list?.from ?? '/items'} className="inline-block text-[13px] text-ink-2 hover:text-ink">
              מוצרים{categoryName ? ` / ${categoryName}` : ''}
            </Link>
            {nav.at && <ItemPager at={nav.at} go={nav.go} />}
          </div>
        }
        title={
          <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <span className="text-balance">
              <TitleText text={shortName(item.name_he)} />
            </span>
            {st === 'out' && <Chip tone="danger">אזל</Chip>}
            {st === 'low' && <Chip tone="signal">מתחת לנקודת הזמנה</Chip>}
            {item.is_published && <Stamp>באתר</Stamp>}
            {!item.is_active && <Chip>לא פעיל</Chip>}
          </span>
        }
        meta={
          <span className="flex flex-wrap items-baseline gap-x-5 gap-y-1">
            {phone && (
              // On a phone the stock figure leads, above the five metadata lines.
              <span data-header-stock className="basis-full text-[15px] text-ink">
                <span className="text-ink-2">זמין </span>
                <span className="font-semibold">
                  <Qty item={item} figure="available" />
                </span>
                <span className="text-ink-2"> · במלאי </span>
                <Qty item={item} figure="on_hand" />
              </span>
            )}
            <ItemSpecLine item={item} />
            <span>
              מק״ט <CopyValue value={item.sku} what="sku" />
            </span>
            {item.barcode && (
              <span>
                ברקוד <CopyValue value={item.barcode} what="barcode" />
              </span>
            )}
          </span>
        }
        secondary={
          <>
            {!phone && (
              <Button icon={<Pencil className="size-4" />} onClick={editItem}>
                ערוך
              </Button>
            )}
            <Button icon={<Wrench className="size-4" />} onClick={adjust}>
              תקן יתרה
            </Button>
            <Button icon={<ArrowDownToLine className="size-4" />} onClick={receipt}>
              קבלה
            </Button>
          </>
        }
        overflow={overflow}
        primary={{ label: 'משלוח', icon: <Truck className="size-4" />, onClick: () => navigate(`/shipments/new?items=${item.id}`) }}
      />
      {printing && <BarcodeLabelPrint item={item} onDone={donePrinting} />}
    </>
  );
}

/** The name, with a dimension and its unit ("75×90 ס״מ") kept on one line so the unit never orphans. */
function TitleText({ text }: { text: string }) {
  return (
    <>
      {text.split(/(\d+(?:\.\d+)?\s*[×xX]\s*\d+(?:\.\d+)?\s*ס["״]מ)/).map((p, i) =>
        i % 2 === 1 ? (
          <span key={i} className="whitespace-nowrap">
            <BidiText text={p} />
          </span>
        ) : (
          <BidiText key={i} text={p} />
        ),
      )}
    </>
  );
}

/** SKU / barcode: a click copies it (ITEM-4). */
function CopyValue({ value, what }: { value: string; what: 'sku' | 'barcode' }) {
  const name = what === 'sku' ? 'מק״ט' : 'ברקוד';
  return (
    <button
      type="button"
      onClick={() => void copyText(value, `${what === 'sku' ? 'המק״ט' : 'הברקוד'} ${value} הועתק`)}
      title={`העתק ${name}`}
      aria-label={`${name} ${value}. העתק`}
      className="group -mx-1 inline-flex items-baseline gap-1 rounded-s px-1 text-ink transition-colors hover:bg-mist"
    >
      <span className="ltr tnum">{value}</span>
      <Copy aria-hidden className="size-3 self-center text-ink-3 opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100" />
    </button>
  );
}

/** The list the person came from (router state or this tab's sessionStorage), J/K to move through it. */
function useItemNav(id: string) {
  const location = useLocation();
  const navigate = useNavigate();
  const fromState = (location.state as { itemList?: unknown } | null)?.itemList;
  const list = useMemo(() => (isItemNavList(fromState) ? fromState : readItemList()), [fromState]);
  useEffect(() => {
    if (isItemNavList(fromState)) rememberItemList(fromState.ids, fromState.from);
  }, [fromState]);
  const at = itemNeighbours(list, id);
  const go = useCallback((to: string) => navigate(`/items/${to}`, { state: location.state }), [navigate, location.state]);
  const step = (dir: 1 | -1) => {
    // Not while a dialog (the explain drawer) has the keyboard.
    if (document.querySelector('[role="dialog"]')) return;
    // From the address bar, not the last render: a quick second press must move on from the new item.
    const cur = decodeURIComponent(window.location.pathname.split('/').pop() ?? id);
    const n = itemNeighbours(list, cur);
    const to = dir > 0 ? n?.next : n?.prev;
    if (to) go(to);
  };
  useHotkeys({ j: () => step(1), k: () => step(-1) }, { enabled: !!at });
  return { list, at, go };
}

function ItemPager({ at, go }: { at: NonNullable<ReturnType<typeof itemNeighbours>>; go: (id: string) => void }) {
  return (
    <nav aria-label="ניווט בין מוצרים" className="no-print flex shrink-0 items-center gap-0.5 text-[12.5px] text-ink-2">
      <IconButton size="s" label="המוצר הקודם (K)" disabled={!at.prev} onClick={() => at.prev && go(at.prev)} className="disabled:opacity-40">
        <ChevronRight className="size-4" aria-hidden />
      </IconButton>
      <span className="tnum px-1" aria-live="polite">
        {fmtNum(at.index + 1)} מתוך {fmtNum(at.total)}
      </span>
      <IconButton size="s" label="המוצר הבא (J)" disabled={!at.next} onClick={() => at.next && go(at.next)} className="disabled:opacity-40">
        <ChevronLeft className="size-4" aria-hidden />
      </IconButton>
    </nav>
  );
}

/* ── KPI strip: available first and largest, one unit switch for the row (ITEM-2) ── */

function useDailyDemandBase(item: ItemFull) {
  const moves = useRecentMoves(30, item.id).data;
  const look = useLookups();
  return useMemo(() => {
    if (!moves || !look.ready) return null;
    const shipped = moves
      .filter((m) => m.document_kind === 'shipment')
      .reduce((s, m) => s + (look.internal.has(m.location_from_id) ? num(m.qty_base) : -num(m.qty_base)), 0);
    return shipped / 30;
  }, [moves, look]);
}

function Kpis({ item }: { item: ItemFull }) {
  const navigate = useNavigate();
  const [unit, setUnit] = useUnitPref('item-kpis', item.display_uom_code, item.units);
  const uf = num(item.units.find((u) => u.uom_code === unit)?.factor_to_base ?? 1) || 1;
  const demandBase = useDailyDemandBase(item);
  // Nothing reserved: on hand = available, so the two extra figures would only repeat it.
  const collapse = num(item.stat.reserved) === 0;
  const availBase = num(item.stat.available);
  const rpBase = num(item.reorder_point);
  const rp = rpBase / uf;
  // The unit is said once, in the label; the figure is the number alone.
  const qtyCls = '[&_.qty-unit]:hidden';
  const unitOne = unitName(unit, 1);

  const small = 'flex flex-col justify-center gap-1.5 bg-paper px-5 py-4';
  const value = 'text-[26px] leading-none font-semibold';
  return (
    <section
      aria-label="מלאי במספרים"
      // gap-px over the line colour draws the dividers, whichever cells wrap where.
      className={cx(
        'grid gap-px overflow-hidden rounded-m border border-line bg-line',
        collapse
          ? 'sm:grid-cols-[minmax(0,1fr)_minmax(0,1.7fr)]'
          : 'sm:grid-cols-2 lg:grid-cols-[minmax(0,1fr)_minmax(0,0.9fr)_minmax(0,1.45fr)]',
      )}
    >
      <div className="flex flex-col gap-2 bg-paper bg-linear-to-b from-bag-tint/50 to-bag-tint/50 px-5 py-4" data-kpi="available">
        <span className="flex items-start justify-between gap-3">
          <span
            className={cx('text-kpi font-semibold', availBase <= 0 ? 'text-danger' : availBase < rpBase ? 'text-signal' : 'text-ink')}
          >
            <Qty item={item} figure="available" short={false} unit={unit} units={item.units} className={qtyCls} />
          </span>
          <UnitToggle units={item.units} value={unit} onChange={setUnit} className="mt-1" />
        </span>
        <span className="text-[14px] font-medium text-ink">זמין למכירה · {unitOne}</span>
        <span className="flex flex-wrap gap-x-3 gap-y-0.5 text-[13px] text-ink-2">
          <span data-kpi="reorder">
            נקודת הזמנה · <span className="tnum font-medium text-ink">{fmtNum(Math.round(rp * 10) / 10)}</span>
          </span>
          {collapse && <span>אין שריונים, כל המלאי זמין</span>}
        </span>
      </div>
      {!collapse && (
        <div className="grid grid-cols-2 gap-px bg-line lg:grid-cols-1">
          <div className={small}>
            <span className={value}>
              <Qty item={item} figure="on_hand" short={false} unit={unit} units={item.units} className={qtyCls} />
            </span>
            <span className="text-[13px] text-ink-2">במלאי · {unitOne}</span>
          </div>
          <div className={small}>
            <span className={value}>
              <Qty item={item} figure="reserved" short={false} unit={unit} units={item.units} className={qtyCls} />
            </span>
            <span className="text-[13px] text-ink-2">משוריין להזמנות · {unitOne}</span>
          </div>
        </div>
      )}
      <StockRunway
        className={cx('bg-paper justify-center', !collapse && 'sm:col-span-2 lg:col-span-1')}
        availableBase={availBase}
        dailyBase={demandBase}
        leadDays={item.lead_time_days ?? 0}
        unitLabel={unitName(unit, 2, true)}
        factor={uf}
        onReceipt={() => navigate(`/receipts/new?items=${item.id}`)}
      />
    </section>
  );
}

/* ── Stock tab: chart from the first move, range picker, moves with "load more" (ITEM-3, ITEM-6) ── */

function moveTitle(m: Move) {
  return `${DOC_KIND[m.document_kind as keyof typeof DOC_KIND]?.one ?? m.document_kind} ${m.document_number}`;
}

function StockTab({ item }: { item: ItemFull }) {
  const { data: moves, isLoading } = useRecentMoves(HISTORY_DAYS, item.id);
  const look = useLookups();
  const docIndex = useDocIndex();
  const navigate = useNavigate();
  const [view, setView] = useState<'level' | 'flow'>('level');
  const [range, setRange] = useState<Range>(90);
  const [shown, setShown] = useState(MOVES_PAGE);
  const [kind, setKind] = useState<MoveKind>('all');
  const phone = useMedia('(max-width: 767px)');
  const f = unitFactor(item);
  const unitShort = unitName(item.display_uom_code, 2, true);

  // End-of-day levels for the range, then trimmed to start the day before the first move
  // (when the item had nothing before it), so a new item's chart isn't mostly empty.
  const { days, trimmed } = useMemo(() => {
    if (!moves || !look.ready) return { days: [], trimmed: false };
    const all = dailyOnHand(moves, num(item.stat.on_hand), look.internal, range);
    const first = all.findIndex((d) => d.onHand !== 0 || d.in !== 0 || d.out !== 0);
    let start = first <= 0 ? 0 : first - 1;
    start = Math.min(start, Math.max(0, all.length - 2));
    return { days: all.slice(start), trimmed: start > 0 };
  }, [moves, look, item.stat.on_hand, range]);

  const byDay = useMemo(() => {
    const m = new Map<string, Move[]>();
    for (const mv of moves ?? []) {
      const k = dayKey(mv.occurred_at);
      const list = m.get(k);
      if (list) list.push(mv);
      else m.set(k, [mv]);
    }
    for (const list of m.values()) list.sort((a, b) => a.occurred_at.localeCompare(b.occurred_at));
    return m;
  }, [moves]);

  const points = useMemo(
    () =>
      days.map((d) => ({
        x: d.date,
        y: d.onHand / f,
        notes: (byDay.get(d.day) ?? []).map((m) => {
          const delta = look.ready ? signedBase(m, look.internal) : 0;
          return `${moveTitle(m)} · ${fmtSigned(delta / f)}`;
        }),
      })),
    [days, byDay, f, look],
  );

  const rows = useMemo(
    () => (moves && look.ready ? withRunningBalance(moves, num(item.stat.on_hand), look.internal) : []),
    [moves, look, item.stat.on_hand],
  );
  const reversedBy = useMemo(() => {
    const m = new Map<string, Move>();
    for (const mv of moves ?? []) if (mv.reverses_move_id) m.set(mv.reverses_move_id, mv);
    return m;
  }, [moves]);
  const totals = useMemo(() => days.reduce((a, d) => ({ in: a.in + d.in, out: a.out + d.out }), { in: 0, out: 0 }), [days]);

  const openDay = (i: number) => {
    const list = byDay.get(days[i]?.day ?? '');
    const last = list?.[list.length - 1];
    if (last) navigate(`/documents/${last.document_id}`);
  };

  /** Who or why: the reversal, the adjustment reason, the partner, or the other location. */
  const details = (move: Move, delta: number): ReactNode =>
    move.reverses_move_id ? (
      <span className="inline-flex items-center gap-1 text-ink">
        <Undo2 className="size-3.5" aria-hidden />
        מבטל תנועה קודמת
      </span>
    ) : move.reason_code ? (
      look.reason.get(move.reason_code)?.name_he
    ) : (
      (look.partner.get(docIndex.get(move.document_id)?.partner_id ?? '') ??
      (delta > 0 ? look.location.get(move.location_from_id)?.name : look.location.get(move.location_to_id)?.name))
    );

  if (isLoading || !look.ready) return <Skeleton className="h-80" />;
  const listed = kind === 'all' ? rows : rows.filter((r) => r.move.document_kind === kind);
  const rest = listed.length - shown;
  return (
    <div className="space-y-8">
      <section>
        <div className="mb-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-3">
          <h2 className="text-title-s font-semibold">
            {view === 'level' ? 'רמת המלאי' : 'כניסות ויציאות'} ב-{range} הימים האחרונים
          </h2>
          {/* What the chart shows and over how long: two small switches, one row (not a second row of tabs). */}
          <div className="flex w-full flex-wrap items-center justify-between gap-2 sm:w-auto sm:justify-end sm:gap-3">
            <Segmented
              label="תצוגה"
              role="tab"
              value={view}
              onChange={(v) => setView(v as 'level' | 'flow')}
              options={[
                ['level', 'רמת מלאי'],
                ['flow', 'כניסות ויציאות'],
              ]}
            />
            <Segmented
              label="טווח"
              value={String(range)}
              onChange={(v) => setRange(Number(v) as Range)}
              options={RANGES.map((r) => [String(r), `${r} יום`] as const)}
            />
          </div>
        </div>
        <div id="stock-chart" className="rounded-m border border-line px-3 pt-4 pb-1">
          {view === 'level' ? (
            <StepChart
              points={points}
              reference={num(item.reorder_point) / f}
              referenceLabel="נקודת הזמנה"
              unit={unitShort}
              height={220}
              onSelect={openDay}
              selectHint="לחץ לפתיחת המסמך"
            />
          ) : (
            <FlowBars days={days.map((d) => ({ date: d.date, in: d.in / f, out: d.out / f }))} unit={unitShort} height={220} />
          )}
        </div>
        <p className="mt-2 flex flex-wrap gap-x-5 text-[13px] text-ink-2">
          {view === 'flow' ? (
            <>
              <span className="inline-flex items-center gap-1.5">
                <span className="size-2.5 rounded-[2px] bg-bag" aria-hidden />
                נכנס {fmtNum(Math.round(totals.in / f))} {unitShort}
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="size-2.5 rounded-[2px] bg-ink-2" aria-hidden />
                יצא {fmtNum(Math.round(totals.out / f))} {unitShort}
              </span>
            </>
          ) : (
            trimmed &&
            days[0] && <span>הגרף מתחיל בתנועה הראשונה ({fmtDay(days[1]?.date ?? days[0].date)}).</span>
          )}
        </p>
      </section>

      <TopCustomers
        moves={moves ?? []}
        rangeDays={range}
        internal={look.internal}
        partnerName={look.partner}
        docIndex={docIndex}
        factor={f}
        unitLabel={unitShort}
      />

      <section>
        <div className="mb-3 flex items-baseline justify-between">
          <h2 className="text-title-s font-semibold">תנועות</h2>
          <Link to={`/moves?item=${item.id}`} className="text-[13px] font-medium text-bag hover:underline">
            בספר התנועות
          </Link>
        </div>
        <MoveKindChips
          moves={rows.map((r) => r.move)}
          value={kind}
          onChange={(k) => {
            setKind(k);
            setShown(MOVES_PAGE);
          }}
        />
        {rows.length === 0 ? (
          <EmptyState text="אין תנועות בשנה האחרונה. קבלה ראשונה תופיע כאן." />
        ) : (
          <div className={cx(!phone && 'overflow-x-auto')}>
            {phone ? (
              // A phone has no room for five columns: each move is two lines, the change at the end.
              <ul className="divide-y divide-line border-y border-line" aria-label="תנועות">
                {listed.slice(0, shown).map(({ move, delta, after }) => {
                  const undone = reversedBy.get(move.id);
                  return (
                    <li key={move.id} data-reversed={undone ? '' : undefined} className="flex items-start justify-between gap-4 py-3">
                      <div className={cx('min-w-0', undone && 'text-ink-3')}>
                        <div className="flex flex-wrap items-baseline gap-x-2">
                          <Link to={`/documents/${move.document_id}`} className="font-medium hover:text-bag hover:underline">
                            {DOC_KIND[move.document_kind as keyof typeof DOC_KIND]?.one}{' '}
                            <span className="ltr tnum">{move.document_number}</span>
                          </Link>
                          {undone && (
                            <Link to={`/documents/${undone.document_id}`} className="text-[12.5px] text-danger hover:underline">
                              בוטל ב-<span className="ltr tnum">{undone.document_number}</span>
                            </Link>
                          )}
                        </div>
                        <div className="mt-0.5 truncate text-[13px] text-ink-2">
                          {details(move, delta)} · <span className="tnum">{fmtDay(move.occurred_at)}</span>
                        </div>
                      </div>
                      <div className="shrink-0 text-end">
                        <div className={cx('tnum font-semibold', delta > 0 ? 'text-bag' : 'text-ink', undone && '!text-ink-3 line-through')}>
                          <span dir="ltr">{fmtSigned(delta / f)}</span>
                        </div>
                        <div className="tnum mt-0.5 text-[12.5px] text-ink-3">יתרה {fmtNum(Math.round((after / f) * 100) / 100)}</div>
                      </div>
                    </li>
                  );
                })}
              </ul>
            ) : (
              <table className="dt dense min-w-[640px]">
                <thead>
                  <tr>
                    <th scope="col">תאריך</th>
                    <th scope="col">מסמך</th>
                    <th scope="col">פרטים</th>
                    <th scope="col" className="num">
                      שינוי
                    </th>
                    <th scope="col" className="num">
                      יתרה אחרי
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {listed.slice(0, shown).map(({ move, delta, after }) => {
                    const undone = reversedBy.get(move.id);
                    return (
                      <tr key={move.id} data-reversed={undone ? '' : undefined} className={cx(undone && 'text-ink-3')}>
                        <td className="tnum text-ink-2">
                          {fmtDay(move.occurred_at)} <span className="text-ink-3">{fmtTime(move.occurred_at)}</span>
                        </td>
                        <td>
                          <Link to={`/documents/${move.document_id}`} className="hover:text-bag hover:underline">
                            {DOC_KIND[move.document_kind as keyof typeof DOC_KIND]?.one}{' '}
                            <span className="ltr tnum">{move.document_number}</span>
                          </Link>
                          {undone && (
                            <Link
                              to={`/documents/${undone.document_id}`}
                              className="ms-2 whitespace-nowrap text-[12.5px] text-danger hover:underline"
                            >
                              בוטל ב-<span className="ltr tnum">{undone.document_number}</span>
                            </Link>
                          )}
                        </td>
                        <td className="text-ink-2">{details(move, delta)}</td>
                        <td className={cx('num font-medium', delta > 0 ? 'text-bag' : 'text-ink', undone && '!text-ink-3 line-through')}>
                          <span dir="ltr">{fmtSigned(delta / f)}</span>
                        </td>
                        <td className="num text-ink-2">{fmtNum(Math.round((after / f) * 100) / 100)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
            {rest > 0 && (
              <Button variant="quiet" size="s" className="mt-2" onClick={() => setShown((s) => s + MOVES_PAGE)}>
                הצג עוד {Math.min(MOVES_PAGE, rest)} תנועות
              </Button>
            )}
          </div>
        )}
      </section>
    </div>
  );
}

/** A small segmented switch: radios (a value), or tabs over the chart (`role="tab"`). */
function Segmented({
  label,
  value,
  onChange,
  options,
  role = 'radio',
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  options: readonly (readonly [string, string])[];
  role?: 'radio' | 'tab';
}) {
  const tab = role === 'tab';
  return (
    <div role={tab ? 'tablist' : 'radiogroup'} aria-label={label} className="inline-flex rounded-s border border-control p-0.5">
      {options.map(([v, l]) => (
        <button
          key={v}
          type="button"
          role={role}
          {...(tab
            ? { 'aria-selected': value === v, 'aria-controls': 'stock-chart', id: `stock-view-${v}` }
            : { 'aria-checked': value === v })}
          onClick={() => onChange(v)}
          className={cx(
            'h-8 rounded-[3px] px-2.5 text-[13px] font-medium whitespace-nowrap transition-colors sm:px-3 pointer-coarse:h-9',
            value === v ? 'bg-ink text-on-accent' : 'text-ink-2 hover:text-ink',
          )}
        >
          {l}
        </button>
      ))}
    </div>
  );
}

/* ── Spec tab: every value edits in place (ITEM-1); the look saves itself ── */

type SpecKey =
  | 'name_he'
  | 'name_en'
  | 'category_id'
  | 'barcode'
  | 'size_w_cm'
  | 'size_h_cm'
  | 'micron'
  | 'volume_l'
  | 'material'
  | 'color'
  | 'recycled_pct';

type SpecField = {
  key: SpecKey;
  label: string;
  top?: boolean;
  numeric?: boolean;
  ltr?: boolean;
  suffix?: string;
  placeholder?: string;
  required?: boolean;
};

const SPEC_GROUPS: { title: string; fields: SpecField[] }[] = [
  {
    title: 'זיהוי',
    fields: [
      { key: 'name_he', label: 'שם', top: true, required: true },
      { key: 'name_en', label: 'שם באנגלית', top: true, ltr: true },
      { key: 'category_id', label: 'קטגוריה', top: true },
      { key: 'barcode', label: 'ברקוד', top: true, numeric: true },
    ],
  },
  {
    title: 'מידות וחומר',
    fields: [
      { key: 'size_w_cm', label: 'רוחב', numeric: true, suffix: 'ס״מ' },
      { key: 'size_h_cm', label: 'אורך', numeric: true, suffix: 'ס״מ' },
      { key: 'micron', label: 'עובי', numeric: true, suffix: 'מיקרון' },
      { key: 'volume_l', label: 'נפח', numeric: true, suffix: 'ליטר' },
      { key: 'material', label: 'חומר', ltr: true, placeholder: 'LDPE' },
      { key: 'color', label: 'צבע' },
      { key: 'recycled_pct', label: 'תכולה ממוחזרת', numeric: true, suffix: '%' },
    ],
  },
];

const nul = (v: string) => (v.trim() === '' ? null : v.trim());
const specOf = (it: ItemFull) => it.spec as unknown as Record<string, unknown>;

function rawValue(item: ItemFull, f: SpecField): string {
  const v = f.top ? (item as unknown as Record<string, unknown>)[f.key] : specOf(item)[f.key];
  return v === null || v === undefined ? '' : String(v);
}

function lookOf(item: ItemFull): LookValue {
  const s = item.spec;
  return { icon: (s.icon ?? null) as LookValue['icon'], color: s.color ?? '', color_hex: s.color_hex ?? null };
}

function SpecTab({ item, request }: { item: ItemFull; request: EditRequest | null }) {
  const categories = useCategories().data ?? [];
  const edit = useItemEdit(item);
  const { editing, props } = useInlineEditing(request);
  const [draft, setDraft] = useState<{ key: SpecKey; value: string } | null>(null);
  const [lookDraft, setLookDraft] = useState<LookValue | null>(null);

  // The look saves itself shortly after the last pick (several clicks → one save, one undo).
  useEffect(() => {
    if (!lookDraft) return;
    const t = window.setTimeout(async () => {
      const before = lookOf(edit.latest());
      await edit.change(
        'מראה המוצר',
        { spec: { ...specOf(edit.latest()), ...lookDraft, color: nul(lookDraft.color) } },
        () => ({ spec: { ...specOf(edit.latest()), ...before, color: nul(before.color) } }),
      );
      setLookDraft(null);
    }, 700);
    return () => window.clearTimeout(t);
  }, [lookDraft, edit]);

  const save = (f: SpecField) => async (v: string) => {
    const old = rawValue(edit.latest(), f);
    const value = f.key === 'name_he' ? v.trim() : nul(v);
    if (f.top) return edit.change(f.label, { [f.key]: value }, { [f.key]: old === '' ? null : old });
    return edit.change(
      f.label,
      { spec: { ...specOf(edit.latest()), [f.key]: value } },
      () => ({ spec: { ...specOf(edit.latest()), [f.key]: old === '' ? null : old } }),
    );
  };

  const sized = (k: 'size_w_cm' | 'size_h_cm' | 'micron') =>
    draft?.key === k ? draft.value : rawValue(item, { key: k, label: '' });
  const look = lookDraft ?? lookOf(item);

  return (
    <div className="max-w-[760px]">
      {item.is_published && (editing || lookDraft) && (
        <p role="status" className="mb-5 rounded-s border border-bag/30 bg-bag-tint px-4 py-3 text-[14px] text-bag">
          השינוי יופיע באתר ובמפרט ה-PDF אחרי שמירה.
        </p>
      )}
      <section aria-label="מראה המוצר" className="mb-8">
        <h3 className="mb-2 flex items-baseline justify-between text-title-s font-semibold">
          מראה
          <span className="text-[12.5px] font-normal text-ink-3">{lookDraft ? 'שומר…' : 'נשמר מיד עם הבחירה'}</span>
        </h3>
        <ProductLookEditor
          value={look}
          onChange={(v) => setLookDraft((x) => ({ ...(x ?? lookOf(item)), ...v }))}
          size={{ size_w_cm: sized('size_w_cm'), size_h_cm: sized('size_h_cm'), micron: sized('micron') }}
          categorySlug={categories.find((c) => c.id === item.category_id)?.slug}
          name={item.name_he}
        />
      </section>
      {SPEC_GROUPS.map((g) => (
        <section key={g.title} aria-label={g.title} className="mb-8">
          <h3 className="mb-1 text-title-s font-semibold">{g.title}</h3>
          {g.fields.map((f) => {
            const raw = rawValue(item, f);
            const catName = categories.find((c) => c.id === raw)?.name_he;
            const text = f.key === 'category_id' ? (catName ?? '') : raw ? (f.suffix ? `${raw} ${f.suffix}` : raw) : '';
            return (
              <InlineField
                key={f.key}
                id={`s-${f.key}`}
                label={f.label}
                text={text}
                display={
                  f.numeric && raw ? (
                    <>
                      <span className="ltr tnum">{raw}</span>
                      {f.suffix && <span className="ms-1 text-ink-2">{f.suffix}</span>}
                    </>
                  ) : f.ltr && raw ? (
                    <span className="ltr">{raw}</span>
                  ) : undefined
                }
                value={raw}
                {...props(f.key)}
                onSave={save(f)}
                onDraft={(v) => setDraft(v === null ? null : { key: f.key, value: v })}
                validate={(v) =>
                  f.required && !v.trim() ? 'הזן ערך' : f.numeric && f.key !== 'barcode' ? numberError(v) : f.key === 'barcode' && v.trim() && !/^\d{8,14}$/.test(v.trim()) ? 'ברקוד הוא 8–14 ספרות' : null
                }
                numeric={f.numeric}
                dir={f.ltr ? 'ltr' : undefined}
                suffix={f.suffix}
                placeholder={f.placeholder}
                options={f.key === 'category_id' ? categories.map((c) => ({ value: c.id, label: c.name_he })) : undefined}
              />
            );
          })}
        </section>
      ))}
    </div>
  );
}

/* ── Units: the hierarchy (factors edit in place), and a converter ─── */

function UnitsTab({ item, request }: { item: ItemFull; request: EditRequest | null }) {
  const qc = useQueryClient();
  const edit = useItemEdit(item);
  const { editing, props } = useInlineEditing(request);
  const nodes = useMemo(() => [...item.units].sort((a, b) => num(a.factor_to_base) - num(b.factor_to_base)), [item.units]);
  const [qty, setQty] = useState('1');
  const [from, setFrom] = useState(item.display_uom_code);

  const putFactor = (code: string, factor: string) => putUnitFactor(qc, item, code, factor);

  const save = (code: string) => async (v: string) => {
    const old = String(item.units.find((u) => u.uom_code === code)?.factor_to_parent ?? '');
    try {
      await putFactor(code, v.trim());
    } catch (e) {
      edit.fail(e);
      return false;
    }
    toastUndo({
      message: 'יחידות המידה עודכנו',
      description: `1 ${unitName(code, 1)} = ${v.trim()}`,
      undoneMessage: 'השינוי בוטל',
      undo: () =>
        putFactor(code, old).catch((e: unknown) => {
          throw new Error(errorText(e, 'בדוק את החיבור ונסה שוב.'));
        }),
    });
    return true;
  };

  const base = num(qty) * num(nodes.find((n) => n.uom_code === from)?.factor_to_base ?? 1);
  return (
    <div className="grid gap-10 lg:grid-cols-2">
      <section>
        <h2 className="mb-1 text-title-s font-semibold">מבנה היחידות</h2>
        <p className="mb-4 text-[13px] text-ink-2">
          כל יחידה מוגדרת לפי היחידה שמתחתיה. ההמרה ליחידת הבסיס מחושבת. לחץ על מספר כדי לשנות אותו.
        </p>
        <ol className="divide-y divide-line rounded-m border border-line">
          {[...nodes].reverse().map((n) => (
            <li key={n.uom_code} className="px-4 py-1.5">
              {n.parent_uom_code ? (
                <InlineField
                  id={`u-${n.uom_code}`}
                  label={`כמה ${unitName(n.parent_uom_code)} ב${unitName(n.uom_code, 1)}`}
                  caption={
                    <span className="inline-flex flex-wrap items-center gap-2 font-medium text-ink">
                      1 {unitName(n.uom_code, 1)} =
                      {n.uom_code === item.display_uom_code && <Chip tone="bag">יחידת תצוגה</Chip>}
                    </span>
                  }
                  text={`${fmtNum(n.factor_to_parent ?? 0)} ${unitName(n.parent_uom_code)}`}
                  display={
                    <span className="flex w-full flex-wrap items-baseline justify-between gap-2">
                      <span>
                        <span className="tnum">{fmtNum(n.factor_to_parent ?? 0)}</span> {unitName(n.parent_uom_code)}
                      </span>
                      <span className="tnum text-[13px] text-ink-3">
                        = {fmtNum(n.factor_to_base)} {unitName(item.base_uom_code, num(n.factor_to_base), true)}
                      </span>
                    </span>
                  }
                  value={String(n.factor_to_parent ?? '')}
                  {...props(`unit:${n.uom_code}`)}
                  onSave={save(n.uom_code)}
                  validate={(v) => numberError(v, { required: true, positive: true })}
                  numeric
                  suffix={unitName(n.parent_uom_code)}
                  className="border-b-0"
                />
              ) : (
                <div className="flex flex-wrap items-center gap-3 py-2">
                  <span className="w-20 font-medium">1 {unitName(n.uom_code, 1)}</span>
                  <span className="text-[13px] text-ink-2">יחידת הבסיס: המלאי נשמר ביחידה הזו</span>
                  {n.uom_code === item.display_uom_code && <Chip tone="bag">יחידת תצוגה</Chip>}
                </div>
              )}
            </li>
          ))}
        </ol>
        {editing && (
          <p role="status" className="mt-4 rounded-s bg-signal-tint px-3 py-2 text-[13.5px] text-signal">
            ישפיע על מסמכים חדשים בלבד. תנועות שכבר נרשמו ימשיכו להציג את הכמות כפי שהייתה ביום הרישום.
          </p>
        )}
      </section>
      <section>
        <h2 className="mb-1 text-title-s font-semibold">מחשבון המרה</h2>
        <p className="mb-4 text-[13px] text-ink-2">הטעות הנפוצה במלאי היא המרה שגויה. בדוק כאן לפני שרושמים.</p>
        <div className="flex gap-2">
          <Input numeric value={qty} onChange={(e) => setQty(e.target.value)} aria-label="כמות" className="w-32" />
          <Select value={from} onChange={(e) => setFrom(e.target.value)} aria-label="יחידה" className="w-40">
            {nodes.map((n) => (
              <option key={n.uom_code} value={n.uom_code}>
                {unitName(n.uom_code, 2)}
              </option>
            ))}
          </Select>
        </div>
        <ul className="mt-4 divide-y divide-line border-y border-line">
          {[...nodes].reverse().map((n) => (
            <li key={n.uom_code} className={cx('flex justify-between py-2.5 text-[15px]', n.uom_code === from && 'font-semibold')}>
              <span>{unitName(n.uom_code, 2)}</span>
              <span className="tnum">{fmtNum(Math.round((base / num(n.factor_to_base)) * 1000) / 1000)}</span>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}

/* ── Reorder point: values edit in place; the computed suggestion with its formula ── */

function ReorderTab({ item, request }: { item: ItemFull; request: EditRequest | null }) {
  const edit = useItemEdit(item);
  const { props } = useInlineEditing(request);
  const demandBase = useDailyDemandBase(item);
  const f = unitFactor(item);
  const unit = item.display_uom_code;
  const [draft, setDraft] = useState<{ key: string; value: string } | null>(null);
  const shown = (base: string | number) => String(Math.round((num(base) / f) * 100) / 100);

  const rp = shown(item.reorder_point);
  const ss = draft?.key === 'safety_stock' ? draft.value : shown(item.safety_stock);
  const lt = draft?.key === 'lead_time_days' ? draft.value : String(item.lead_time_days);
  const daily = demandBase === null ? null : demandBase / f;
  const suggested = daily !== null ? Math.ceil(daily * num(lt) + num(ss)) : null;

  const qtyField = (key: 'reorder_point' | 'safety_stock', label: string, value: string, hint?: string) => (
    <InlineField
      id={`r-${key}`}
      label={label}
      text={`${value} ${unitName(unit, num(value), true)}`}
      display={
        <>
          <span className="tnum">{fmtNum(value)}</span> <span className="text-ink-2">{unitName(unit, num(value), true)}</span>
        </>
      }
      value={value}
      {...props(key)}
      hint={hint}
      onDraft={(v) => setDraft(v === null ? null : { key, value: v })}
      onSave={(v) => edit.change(label, { [key]: String(num(v) * f) }, { [key]: String(item[key]) })}
      validate={(v) => numberError(v, { required: true })}
      numeric
      suffix={unitName(unit, 2, true)}
    />
  );

  return (
    <div className="grid max-w-[980px] gap-10 lg:grid-cols-[1fr_380px]">
      <div>
        {qtyField('reorder_point', 'נקודת הזמנה', rp, 'מתחת לזה המוצר מופיע ב„דורש טיפול”')}
        {qtyField('safety_stock', 'מלאי ביטחון', shown(item.safety_stock))}
        <InlineField
          id="r-lead_time_days"
          label="זמן אספקה מהספק"
          text={`${item.lead_time_days} ימים`}
          display={
            <>
              <span className="tnum">{fmtNum(item.lead_time_days)}</span> <span className="text-ink-2">ימים</span>
            </>
          }
          value={String(item.lead_time_days)}
          {...props('lead_time_days')}
          onDraft={(v) => setDraft(v === null ? null : { key: 'lead_time_days', value: v })}
          onSave={(v) =>
            edit.change('זמן אספקה', { lead_time_days: Math.round(num(v)) }, { lead_time_days: item.lead_time_days })
          }
          validate={(v) => numberError(v, { required: true })}
          numeric
          suffix="ימים"
        />
      </div>
      <aside className="rounded-m border border-line bg-mist/60 p-5">
        <h3 className="text-title-s font-semibold">הצעה מחושבת</h3>
        <p className="mt-1 text-[13px] text-ink-2">ביקוש יומי ממוצע × זמן אספקה + מלאי ביטחון</p>
        {daily === null ? (
          <Skeleton className="mt-4 h-16" />
        ) : (
          <>
            <p className="tnum mt-4 text-[14px] leading-7 text-ink">
              {fmtNum1(daily)} × {fmtNum(num(lt))} + {fmtNum(num(ss))} ={' '}
              <strong className="text-[22px] font-semibold">{fmtNum(suggested ?? 0)}</strong> {unitName(unit, suggested ?? 0)}
            </p>
            <p className="mt-1 text-[12.5px] text-ink-3">הביקוש: משלוחים ב-30 הימים האחרונים חלקי 30.</p>
            {suggested !== null && suggested > 0 && (
              <ReorderDelta current={num(rp)} suggested={suggested} unitLabel={unitName(unit, 2, true)} />
            )}
            {num(lt) === 0 && <p className="mt-3 text-[13px] text-signal">הזן זמן אספקה כדי שההצעה תהיה שימושית.</p>}
            <Button
              size="s"
              className="mt-4"
              disabled={!suggested || String(suggested) === rp}
              onClick={() =>
                void edit.change(
                  'נקודת הזמנה',
                  { reorder_point: String((suggested ?? 0) * f) },
                  { reorder_point: String(item.reorder_point) },
                )
              }
            >
              השתמש בערך המוצע
            </Button>
          </>
        )}
      </aside>
    </div>
  );
}

/* ── Site: publish toggle; one record serves the site and the app ───── */

function SiteTab({ item }: { item: ItemFull }) {
  const toggle = usePublish(item);
  return (
    <div className="max-w-[640px] space-y-6">
      <label className="flex items-start gap-4 rounded-m border border-line p-5">
        <Sw.Root
          checked={item.is_published}
          disabled={toggle.isPending}
          onCheckedChange={(on) => toggle.mutate(on)}
          className="relative mt-0.5 h-6 w-11 shrink-0 rounded-full border border-control bg-mist transition-colors data-[state=checked]:border-bag data-[state=checked]:bg-bag"
        >
          <Sw.Thumb className="absolute top-[1px] start-[1px] block size-5 rounded-full bg-paper shadow-sm transition-[inset-inline-start] duration-150 data-[state=checked]:start-[21px]" />
        </Sw.Root>
        <span>
          <span className="block text-[15px] font-medium">מפורסם בקטלוג באתר</span>
          <span className="mt-1 block text-[13.5px] text-ink-2">
            {item.is_published
              ? `מוצג ללקוחות מאז ${item.published_at ? fmtDate(item.published_at) : '—'}. המפרט והזמינות נקראים מאותה רשומה, כך שהאתר והמחסן לא סותרים זה את זה.`
              : 'לא מוצג באתר. הפרסום מציג את המפרט, יחידות האריזה ומדרגות המחיר.'}
          </span>
        </span>
      </label>
      <section>
        <h3 className="mb-2 text-title-s font-semibold">מדרגות מחיר</h3>
        {item.price_tiers.length === 0 ? (
          <p className="text-[14px] text-ink-2">עוד לא הוגדרו מדרגות מחיר. באתר יוצג „מחיר לפי הצעה”.</p>
        ) : (
          <ul className="divide-y divide-line border-y border-line">
            {item.price_tiers.map((t, i) => (
              <li key={i} className="tnum flex justify-between py-2 text-[14px]">
                <span>מ-{fmtQty(t.min_qty, t.uom)}</span>
                <span>
                  {t.price_from}
                  {t.price_to ? `–${t.price_to}` : ''} ₪
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
      {/* Not a link: the public product page arrives with the landing site (no URL to open yet). */}
      <p className="inline-flex items-center gap-1.5 text-[13.5px] text-ink-3" data-site-preview-note="">
        <ExternalLink className="size-4" aria-hidden />
        תצוגה מקדימה באתר תתאפשר כשאתר הנחיתה יעלה.
      </p>
    </div>
  );
}

/* ── History: field-level audit (who / when / what) ─────────────────── */

function HistoryTab({ item }: { item: ItemFull }) {
  const { data, isLoading } = useAudit('item', item.id);
  if (isLoading) return <Skeleton className="h-48" />;
  if (!data?.length) return <EmptyState text="אין שינויים רשומים למוצר." />;
  return (
    <ol className="max-w-[820px] divide-y divide-line border-y border-line">
      {data.map((a) => (
        <li key={a.id} className="grid gap-x-6 gap-y-1 py-3 sm:grid-cols-[160px_1fr]">
          <div className="text-[13px] text-ink-2">
            <span className="tnum">{fmtDateTime(a.at)}</span>
            <div className="font-medium text-ink">{AUDIT_ACTION[a.action]}</div>
          </div>
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-[13.5px]">
            {Object.entries(a.diff as Record<string, { from: unknown; to: unknown }>).map(([k, v]) => (
              <Diff key={k} field={k} from={v?.from} to={v?.to} />
            ))}
          </dl>
        </li>
      ))}
    </ol>
  );
}

const SPEC_KEY_LABEL: Record<string, string> = {
  color: 'צבע',
  material: 'חומר',
  net_weight_g: 'משקל נטו (גרם)',
  size_w_cm: 'רוחב (ס״מ)',
  size_h_cm: 'אורך (ס״מ)',
  micron: 'עובי (מיקרון)',
  volume_l: 'נפח (ליטר)',
  recycled_pct: 'ממוחזר (%)',
  icon: 'אייקון',
  color_hex: 'גוון',
};
const POLICY_LABEL: Record<string, string> = { manual: 'ידנית', computed: 'מחושבת' };

/** One audit value as Hebrew text (names, units, yes/no, dates); never "[object Object]". */
function auditText(field: string, v: unknown): string {
  if (v === null || v === undefined) return '—';
  if (typeof v === 'boolean') return v ? 'כן' : 'לא';
  if (field.endsWith('_uom_code')) return unitName(String(v), 1);
  if (field === 'reorder_policy') return POLICY_LABEL[String(v)] ?? String(v);
  if (Array.isArray(v)) {
    if (!v.length) return '—';
    return v
      .map((x) => {
        if (x && typeof x === 'object') {
          const o = x as Record<string, unknown>;
          if (typeof o.uom_code === 'string') return `${unitName(o.uom_code, 1)}${o.factor_to_base != null ? ` ×${fmtNum(String(o.factor_to_base))}` : ''}`;
          return Object.values(o).filter((y) => y != null).map(String).join(' · ');
        }
        return String(x);
      })
      .join(' · ');
  }
  if (typeof v === 'object')
    return (
      Object.entries(v as object)
        .filter(([, x]) => x !== null && !(Array.isArray(x) && !x.length))
        .map(([k, x]) => `${SPEC_KEY_LABEL[k] ?? k}: ${auditText(k, x)}`)
        .join(', ') || '—'
    );
  return /^\d{4}-\d\d-\d\dT/.test(String(v)) ? fmtDateTime(String(v)) : String(v);
}

function Diff({ field, from, to }: { field: string; from: unknown; to: unknown }): ReactNode {
  // Each value is its own bidi island, so Latin codes and numbers never reshuffle the Hebrew around them.
  const show = (v: unknown) => <bdi>{auditText(field, v)}</bdi>;
  return (
    <>
      <dt className="text-ink-2">{FIELD_LABEL[field] ?? field}</dt>
      <dd className="min-w-0 break-words" dir="rtl">
        {from !== null && from !== undefined && (
          <>
            <span className="text-ink-3 line-through">{show(from)}</span>
            <span className="mx-1.5 text-ink-3">←</span>
          </>
        )}
        <span>{show(to)}</span>
      </dd>
    </>
  );
}

/* ── Side card (xl+): a read-only summary; each block's pencil opens its tab for editing (ITEM-1) ── */

function ItemFacts({ item, onEdit }: { item: ItemFull; onEdit: (tab: string, field: string) => void }) {
  const moves = useRecentMoves(90, item.id).data;
  const f = unitFactor(item);
  const unit = item.display_uom_code;
  const lastOf = (kind: string) =>
    moves?.filter((m) => m.document_kind === kind && !m.reverses_move_id).sort((a, b) => b.occurred_at.localeCompare(a.occurred_at))[0];
  const lastIn = lastOf('receipt');
  const lastOut = lastOf('shipment');
  const chain = [...item.units].sort((a, b) => num(b.factor_to_base) - num(a.factor_to_base));
  const firstFactor = chain.find((u) => u.parent_uom_code);

  const row = (k: string, v: ReactNode) => (
    <>
      <dt className="text-ink-2">{k}</dt>
      <dd className="min-w-0 text-ink">{v}</dd>
    </>
  );
  const head = (title: string, editLabel: string, go: () => void) => (
    <div className="mb-3 flex items-center justify-between">
      <h2 className="text-[13px] font-medium text-ink-2">{title}</h2>
      <Button variant="quiet" size="s" onClick={go} className="-my-1 -me-2 px-2">
        <Pencil className="size-3.5" aria-hidden />
        עריכה<span className="sr-only"> {editLabel}</span>
      </Button>
    </div>
  );
  return (
    <aside aria-label="כרטיס המוצר" className="hidden xl:block">
      <div className="sticky top-20 divide-y divide-line rounded-m border border-line">
        {/* Category, SKU and barcode are in the page header already; the card keeps what isn't. */}
        <section className="p-5">
          <h2 className="mb-3 text-[13px] font-medium text-ink-2">פעילות</h2>
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-[13.5px]">
            {row('קבלה אחרונה', lastIn ? <Link to={`/documents/${lastIn.document_id}`} className="tnum hover:text-bag hover:underline">{fmtDate(lastIn.occurred_at)}</Link> : '—')}
            {row('משלוח אחרון', lastOut ? <Link to={`/documents/${lastOut.document_id}`} className="tnum hover:text-bag hover:underline">{fmtDate(lastOut.occurred_at)}</Link> : '—')}
            {row('באתר', item.is_published ? <Stamp>מפורסם</Stamp> : 'לא מפורסם')}
          </dl>
        </section>
        {firstFactor && (
          <section className="p-5">
            {head('יחידות', 'יחידות', () => onEdit('units', `unit:${firstFactor.uom_code}`))}
            <ul className="space-y-1.5 text-[13.5px]">
              {chain
                .filter((u) => u.parent_uom_code)
                .map((u) => (
                  <li key={u.uom_code} className="flex items-baseline justify-between gap-3">
                    <span>
                      1 {unitName(u.uom_code, 1)} = <span className="tnum">{fmtNum(u.factor_to_parent ?? 0)}</span>{' '}
                      {unitName(u.parent_uom_code!, num(u.factor_to_parent))}
                    </span>
                    <span className="tnum text-[12.5px] text-ink-3">
                      {fmtNum(u.factor_to_base)} {unitName(item.base_uom_code, 2, true)}
                    </span>
                  </li>
                ))}
            </ul>
          </section>
        )}
        <section className="p-5">
          {head('הזמנה מספק', 'הזמנת מספק', () => onEdit('reorder', 'reorder_point'))}
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-[13.5px]">
            {row('נקודת הזמנה', <span className="tnum">{fmtNum(Math.round((num(item.reorder_point) / f) * 10) / 10)} {unitName(unit, 2, true)}</span>)}
            {row('מלאי ביטחון', <span className="tnum">{fmtNum(Math.round((num(item.safety_stock) / f) * 10) / 10)} {unitName(unit, 2, true)}</span>)}
            {row('זמן אספקה', <span className="tnum">{item.lead_time_days} ימים</span>)}
          </dl>
        </section>
      </div>
    </aside>
  );
}
