import { ArrowDownToLine, ArrowLeftRight, Download, Plus, SlidersHorizontal, Truck } from 'lucide-react';
import { useMemo, type ReactNode } from 'react';
import { useNavigate } from 'react-router';
import type { Doc, DocKind, DocStatus, DocSummary, Item } from '@/api/client';
import { useAllItems, useCustomers, useLookups, useReasons, useSuppliers } from '@/api/hooks';
import { BidiText } from '@/components/bidi';
import { DataTable, useTableRows, useTableState, type ActiveFilter, type Column, type QuickFilter } from '@/components/data-table';
import { Button, Chip, Field, FilterChip, Input, PageHeader, Select } from '@/components/ui';
import { shortName } from '@/features/explain';
import { downloadCsv } from '@/lib/csv';
import { dayKey, fmtDate, fmtNum, linesText, num, unitName } from '@/lib/format';
import { DOC_KIND, DOC_STATUS } from '@/lib/labels';
import {
  incQty,
  israelDayEnd,
  israelDayStart,
  matchPreset,
  presetRange,
  RANGE_LABEL,
  rangeText,
  type RangePreset,
} from './logic';
import { DocDate, PartnerFilterButton } from './list-cells';
import { GUIDE_BELOW, ListGuide } from './list-guide';
import { staleDrafts, StaleDraftsNotice } from './list-stale-drafts';
import { NEW_LABEL, StatusChip, useDocDetail, useDocList, useSeen } from './shared';

const KIND_ICON: Record<DocKind, ReactNode> = {
  receipt: <ArrowDownToLine className="size-4" />,
  shipment: <Truck className="size-4" />,
  adjustment: <SlidersHorizontal className="size-4" />,
  transfer: <ArrowLeftRight className="size-4" />,
};

const EMPTY_TEXT: Record<DocKind, string> = {
  receipt: 'עדיין אין קבלות. רשום את הראשונה כשמגיעה סחורה מספק.',
  shipment: 'עדיין אין משלוחים. משלוח מוריד מהמלאי כשהסחורה יוצאת ללקוח.',
  adjustment: 'עדיין אין התאמות. התאמה מתקנת יתרה אחרי פחת, נזק או טעות ספירה.',
  transfer: 'עדיין אין העברות. העברה מזיזה סחורה בין מדפים במחסן.',
};

/** One line under every list's title: what the document is and what posting it does. */
const SUBTITLE: Record<DocKind, string> = {
  receipt: 'סחורה שנכנסת מספקים. קבלה שנרשמה מוסיפה למלאי, וטעות מתוקנת בתנועה הפוכה.',
  shipment: 'סחורה שיוצאת ללקוחות. משלוח שנרשם מוריד מהמלאי, וטעות מתוקנת בתנועה הפוכה.',
  adjustment: 'תיקוני יתרה עם סיבה. כל התאמה נרשמת בתנועות המלאי וניתנת לביטול בתנועה הפוכה.',
  transfer: 'סחורה שעוברת בין מדפים או מחסנים. הכמות הכוללת במלאי לא משתנה.',
};

/** The footer count in the kind's own noun: "קבלה אחת", "4 משלוחים". */
const MANY_TEXT: Record<DocKind, (n: number) => string> = {
  receipt: (n) => (n === 1 ? 'קבלה אחת' : `${fmtNum(n)} קבלות`),
  shipment: (n) => (n === 1 ? 'משלוח אחד' : `${fmtNum(n)} משלוחים`),
  adjustment: (n) => (n === 1 ? 'התאמה אחת' : `${fmtNum(n)} התאמות`),
  transfer: (n) => (n === 1 ? 'העברה אחת' : `${fmtNum(n)} העברות`),
};

const SEARCH_PLACEHOLDER: Record<DocKind, string> = {
  receipt: 'מספר, ספק או תעודת משלוח',
  shipment: 'מספר, לקוח או הזמנה',
  adjustment: 'מספר או סיבה',
  transfer: 'מספר',
};

const ALWAYS_TABS = new Set<string | null>([null, 'draft', 'posted']);

const FILTERS = ['status', 'partner', 'from', 'to'] as const;

/** Columns a phone-wide table drops; their content moves under the number. */
const NARROW_HIDDEN = 'hidden @min-[520px]:table-cell';

/**
 * Receipts / shipments / adjustments (DOC-1…4): DataTable with search, status chips with counts,
 * a partner and a date-range filter (URL-synced, so reload and Back keep them), drafts pinned on top,
 * the main items and total quantity per row, and a one-line summary above the table.
 */
export function DocumentsList({ kind }: { kind: DocKind }) {
  const navigate = useNavigate();
  const meta = DOC_KIND[kind];
  const hasPartner = kind === 'receipt' || kind === 'shipment';
  const t = useTableState({ filters: FILTERS });
  const { status, partner, from, to } = t.filters as Partial<Record<(typeof FILTERS)[number], string>>;
  const look = useLookups();
  const reasons = useReasons().data ?? [];
  const suppliers = useSuppliers().data ?? [];
  const customers = useCustomers().data ?? [];
  const partners = kind === 'receipt' ? suppliers : kind === 'shipment' ? customers : [];
  const items = useAllItems().data;
  const itemById = useMemo(() => new Map((items ?? []).map((i) => [i.id, i] as const)), [items]);

  const server = {
    kind,
    partner_id: hasPartner ? partner : undefined,
    occurred_from: from ? israelDayStart(from) : undefined,
    occurred_to: to ? israelDayEnd(to) : undefined,
  };
  // Every status (for the chip counts and the summary); the status-filtered list only when a chip is on.
  const everything = useDocList(server);
  const filtered = useDocList({ ...server, status: status as DocStatus | undefined }, Boolean(status));
  const list = status ? filtered : everything;
  const allRows = useMemo(() => everything.data?.pages.flatMap((p) => p.items) ?? [], [everything.data]);
  const rows = useMemo(() => (list.data ? list.data.pages.flatMap((p) => p.items) : undefined), [list.data]);

  const partnerHead = kind === 'receipt' ? 'ספק' : kind === 'shipment' ? 'לקוח' : kind === 'transfer' ? 'מאיפה ← לאן' : 'סיבה';
  const refHead = kind === 'receipt' ? 'תעודת משלוח' : 'הזמנת הלקוח';
  const partnerName = (d: DocSummary) => (d.partner_id ? (look.partner.get(d.partner_id) ?? '') : '');

  /** The partner, reason or route as plain text, for the line under the number on a narrow table. */
  const partnerText = (d: DocSummary): ReactNode =>
    kind === 'adjustment' ? (
      <DetailCell id={d.id}>{(doc) => reasonName(doc, reasons)}</DetailCell>
    ) : kind === 'transfer' ? (
      <DetailCell id={d.id}>{(doc) => <RouteText doc={doc} location={look.location} />}</DetailCell>
    ) : (
      partnerName(d) || '—'
    );
  const staleIds = useMemo(() => new Set(staleDrafts(allRows).map((d) => d.id)), [allRows]);

  const columns: Column<DocSummary>[] = [
    {
      id: 'number',
      header: 'מספר',
      sortValue: (d) => d.number ?? Number.MAX_SAFE_INTEGER,
      // A cancelled document moved no stock; striking its number keeps a scan of the list from counting it.
      cellClassName: (d) => (d.status === 'cancelled' ? 'font-medium text-ink-3 line-through' : 'font-medium'),
      cell: (d) => (
        <>
          {d.display_number ? (
            <span className="ltr tnum whitespace-nowrap">{d.display_number}</span>
          ) : (
            <span className="font-normal text-ink-2" title="יקבל מספר ברישום">
              ללא מספר
            </span>
          )}
          {/* A narrow table drops the partner column; the partner (or reason, or route) reads under the number. */}
          <div className="mt-0.5 text-[13px] font-normal text-ink-2 @min-[520px]:hidden">{partnerText(d)}</div>
        </>
      ),
    },
    {
      id: 'date',
      header: 'תאריך',
      firstDir: 'desc',
      sortValue: (d) => d.occurred_at,
      cellClassName: 'whitespace-nowrap',
      cell: (d) => <DocDate iso={d.occurred_at} stale={staleIds.has(d.id)} />,
    },
    kind === 'adjustment'
      ? { id: 'partner', header: partnerHead, className: NARROW_HIDDEN, cell: (d) => <DetailCell id={d.id}>{(doc) => <ReasonBadge doc={doc} reasons={reasons} />}</DetailCell> }
      : kind === 'transfer'
        ? { id: 'partner', header: partnerHead, className: NARROW_HIDDEN, cell: (d) => <DetailCell id={d.id}>{(doc) => <RouteText doc={doc} location={look.location} />}</DetailCell> }
        : {
          id: 'partner',
          header: partnerHead,
          className: NARROW_HIDDEN,
          sortValue: partnerName,
          cell: (d) =>
            d.partner_id && partnerName(d) && partner !== d.partner_id ? (
              <PartnerFilterButton name={partnerName(d)} kind={kind} onPick={() => t.setFilter('partner', d.partner_id)} />
            ) : (
              partnerName(d) || '—'
            ),
        },
    // Adjustments and transfers have no reference column: their notes are rarely filled, and the reason or
    // route already says why each one exists. The notes stay on the document.
    ...(hasPartner
      ? [
          {
            id: 'ref',
            header: refHead,
            className: 'hidden @min-[640px]:table-cell',
            cellClassName: 'text-ink-2',
            cell: (d: DocSummary) => (d.external_ref ? <span className="ltr tnum">{d.external_ref}</span> : '—'),
          },
        ]
      : []),
    {
      id: 'items',
      header: 'פריטים עיקריים',
      className: 'hidden @min-[760px]:table-cell',
      skeleton: 'w-28',
      cell: (d) => <DetailCell id={d.id}>{(doc) => <MainItems doc={doc} items={itemById} />}</DetailCell>,
    },
    {
      id: 'qty',
      header: 'סה״כ כמות',
      num: true,
      className: 'hidden @min-[760px]:table-cell',
      cell: (d) => <DetailCell id={d.id}>{(doc) => <TotalQty doc={doc} />}</DetailCell>,
    },
    { id: 'status', header: 'מצב', cell: (d) => <StatusChip status={d.status} /> },
  ];

  const searched = useTableRows(rows, {
    state: t,
    columns,
    searchText: (d) => `${d.display_number ?? ''} ${d.external_ref ?? ''} ${partnerName(d)} ${d.status === 'draft' ? 'טיוטה' : ''}`,
  });
  const view = useMemo(() => (searched && !t.sort ? pinDrafts(searched) : searched), [searched, t.sort]);

  const count = (s: DocStatus) => allRows.filter((d) => d.status === s).length;
  const allQuickFilters: QuickFilter[] = [
    { param: 'status', value: null, label: 'הכול', count: allRows.length },
    { param: 'status', value: 'draft', label: 'טיוטות', count: count('draft') },
    { param: 'status', value: 'approved', label: 'מאושרים', count: count('approved') },
    { param: 'status', value: 'posted', label: 'נרשמו', count: count('posted') },
    { param: 'status', value: 'cancelled', label: 'בוטלו', count: count('cancelled') },
  ];
  // Every list shows the same three tabs (all, drafts, posted), so the screens read alike. Approved and
  // cancelled appear only when there is something behind them; the active one always stays to be turned off.
  const quickFilters = allQuickFilters.filter((f) => ALWAYS_TABS.has(f.value) || f.count !== 0 || f.value === status);

  const preset = matchPreset(from, to);
  const activeFilters: ActiveFilter[] = [
    ...(partner && hasPartner
      ? [{ param: 'partner', label: `${partnerHead}: ${look.partner.get(partner) ?? '…'}` }]
      : []),
    ...(from || to
      ? [{ label: `תאריך: ${preset ? RANGE_LABEL[preset] : rangeText(from, to)}`, onRemove: () => t.setFilters({ from: null, to: null }) }]
      : []),
  ];
  const moreCount = (partner && hasPartner ? 1 : 0) + (from || to ? 1 : 0);

  const createButton = (
    <Button variant="primary" icon={KIND_ICON[kind]} onClick={() => navigate(`${meta.path}/new`)}>
      {NEW_LABEL[kind]}
    </Button>
  );
  const onlyStatus = Boolean(status) && !t.query && !moreCount;
  // A new business has a handful of documents; under them, how this kind works instead of an empty page.
  const showGuide = !everything.isLoading && !everything.error && allRows.length < GUIDE_BELOW && !t.isFiltered && !t.query;
  const exportCsv = () =>
    downloadCsv(
      meta.many,
      ['מספר', 'תאריך', partnerHead, 'אסמכתא', 'שורות', 'מצב'],
      (view ?? []).map((d) => [
        d.display_number,
        fmtDate(d.occurred_at),
        hasPartner ? partnerName(d) : '',
        d.external_ref,
        d.line_count,
        DOC_STATUS[d.status],
      ]),
    );

  return (
    <div className="page !max-w-[1320px]">
      <PageHeader
        title={meta.many}
        meta={SUBTITLE[kind]}
        primary={{ label: NEW_LABEL[kind], icon: <Plus className="size-4" />, to: `${meta.path}/new` }}
        overflow={[{ label: 'ייצוא CSV', icon: <Download />, onSelect: exportCsv, disabled: !view?.length }]}
      />
      <ListSummary
        kind={kind}
        rows={allRows}
        ranged={Boolean(from || to)}
        loading={everything.isLoading}
        onShowDrafts={status === 'draft' ? undefined : () => t.setFilter('status', 'draft')}
      />
      {!everything.isLoading && (
        <StaleDraftsNotice kind={kind} rows={allRows} showingDrafts={status === 'draft'} onShowDrafts={() => t.setFilter('status', 'draft')} />
      )}
      <DataTable
        label={meta.many}
        rows={list.error ? undefined : view}
        columns={columns}
        rowKey={(d) => d.id}
        state={t}
        search={{ placeholder: SEARCH_PLACEHOLDER[kind] }}
        quickFilters={quickFilters}
        quickLabel="סינון לפי מצב"
        moreFilters={
          <>
            {hasPartner && (
              <Field label={partnerHead} htmlFor="f-partner">
                <Select id="f-partner" value={partner ?? ''} onChange={(e) => t.setFilter('partner', e.target.value || null)}>
                  <option value="">{kind === 'receipt' ? 'כל הספקים' : 'כל הלקוחות'}</option>
                  {partners.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </Select>
              </Field>
            )}
            <div>
              <div className="mb-1.5 text-[13px] font-medium text-ink">תאריך</div>
              <div className="flex flex-wrap gap-1.5" role="group" aria-label="טווח תאריכים">
                {(Object.keys(RANGE_LABEL) as RangePreset[]).map((p) => (
                  <FilterChip
                    key={p}
                    active={preset === p}
                    onClick={() => {
                      if (preset === p) return t.setFilters({ from: null, to: null });
                      const [f, tt] = presetRange(p);
                      t.setFilters({ from: f, to: tt });
                    }}
                  >
                    {RANGE_LABEL[p]}
                  </FilterChip>
                ))}
              </div>
              <div className="mt-2 grid grid-cols-2 gap-2">
                <Field label="מתאריך" htmlFor="f-from">
                  <Input id="f-from" type="date" className="tnum" value={from ?? ''} max={to} onChange={(e) => t.setFilter('from', e.target.value || null)} />
                </Field>
                <Field label="עד תאריך" htmlFor="f-to">
                  <Input id="f-to" type="date" className="tnum" value={to ?? ''} min={from} onChange={(e) => t.setFilter('to', e.target.value || null)} />
                </Field>
              </div>
            </div>
          </>
        }
        moreFiltersCount={moreCount}
        activeFilters={activeFilters}
        loading={list.isLoading}
        error={list.error}
        onRetry={() => list.refetch()}
        empty={EMPTY_TEXT[kind]}
        emptyAction={createButton}
        noResults={onlyStatus ? 'אין מסמכים במצב הזה.' : 'אין מסמכים שמתאימים לסינון.'}
        noResultsAction={createButton}
        onRowClick={(d) => navigate(`/documents/${d.id}`)}
        rowClassName={(d) =>
          d.status === 'draft' ? 'doc-draft bg-mist/60' : d.status === 'cancelled' ? 'doc-cancelled text-ink-3' : undefined
        }
        // The server pages by 100 already; rows fetch their details only when scrolled into view.
        pageSize={0}
        countText={(shown, total) => (shown >= total ? MANY_TEXT[kind](total) : `מוצגות ${fmtNum(shown)} מתוך ${fmtNum(total)}`)}
        hint={<span className="hidden md:pointer-fine:inline">J / K לדפדוף · Enter פותח</span>}
        loadMore={{ hasMore: Boolean(list.hasNextPage), loading: list.isFetchingNextPage, onLoadMore: () => void list.fetchNextPage() }}
      />
      {showGuide && <ListGuide kind={kind} />}
    </div>
  );
}

/** Open drafts first (DOC-1); the rest keep the server's order. */
export function pinDrafts<T extends { status: DocStatus }>(rows: T[]): T[] {
  return [...rows.filter((d) => d.status === 'draft'), ...rows.filter((d) => d.status !== 'draft')];
}

/* ── summary line (DOC-4) ─────────────────────────────────────────────── */

const COUNT_TEXT: Record<DocKind, (n: number) => string> = {
  receipt: (n) => (n === 1 ? 'קבלה אחת נרשמה' : `${fmtNum(n)} קבלות נרשמו`),
  shipment: (n) => (n === 1 ? 'משלוח אחד נרשם' : `${fmtNum(n)} משלוחים נרשמו`),
  adjustment: (n) => (n === 1 ? 'התאמה אחת נרשמה' : `${fmtNum(n)} התאמות נרשמו`),
  transfer: (n) => (n === 1 ? 'העברה אחת נרשמה' : `${fmtNum(n)} העברות נרשמו`),
};

function ListSummary({
  kind,
  rows,
  ranged,
  loading,
  onShowDrafts,
}: {
  kind: DocKind;
  rows: DocSummary[];
  ranged: boolean;
  loading: boolean;
  onShowDrafts?: () => void;
}) {
  if (loading || !rows.length) return null;
  const month = dayKey(new Date()).slice(0, 7);
  const scope = ranged ? rows : rows.filter((d) => dayKey(d.occurred_at).slice(0, 7) === month);
  const posted = scope.filter((d) => d.status === 'posted');
  const drafts = rows.filter((d) => d.status === 'draft').length;
  const lines = posted.reduce((s, d) => s + d.line_count, 0);
  const draftText = drafts === 1 ? 'טיוטה אחת פתוחה' : `${fmtNum(drafts)} טיוטות פתוחות`;
  const dot = <span className="text-ink-3"> · </span>;
  // The scope reads quiet, the count reads strong, so the line does not blur into the subtitle above it.
  return (
    <p data-testid="list-summary" className="mb-4 text-[14px] text-ink-2 tnum">
      {ranged ? 'בטווח' : 'החודש'}:{' '}
      <span className="font-medium text-ink">{posted.length ? COUNT_TEXT[kind](posted.length) : 'עוד לא נרשם דבר'}</span>
      {posted.length > 0 && (
        <>
          {dot}
          {linesText(lines)}
        </>
      )}
      {drafts > 0 && (
        <>
          {dot}
          {onShowDrafts ? (
            // The open-drafts count is also the way to see them.
            <button
              type="button"
              onClick={onShowDrafts}
              className="rounded-s font-medium text-bag underline decoration-bag/40 underline-offset-4 transition-colors hover:decoration-bag"
            >
              {draftText}
            </button>
          ) : (
            draftText
          )}
        </>
      )}
    </p>
  );
}

/* ── cells that need the document's lines (fetched when the row is in view) ── */

function DetailCell({ id, children }: { id: string; children: (doc: Doc) => ReactNode }) {
  const [ref, seen] = useSeen<HTMLSpanElement>();
  const { data } = useDocDetail(id, seen);
  return <span ref={ref}>{data ? children(data) : <span className="text-ink-3">…</span>}</span>;
}

/** "מחסן ראשי ← מחסן משני" from the lines' locations; "2 מסלולים" when they differ. */
function RouteText({ doc, location }: { doc: Doc; location: Map<string, { name: string }> }) {
  const routes = [...new Set(doc.lines.map((l) => `${l.location_from_id ?? ''}>${l.location_to_id ?? ''}`))];
  if (!routes.length) return <span className="text-ink-3">—</span>;
  if (routes.length > 1) return <span className="text-ink-2">{fmtNum(routes.length)} מסלולים</span>;
  const [from, to] = routes[0]!.split('>');
  const name = (id?: string) => (id ? (location.get(id)?.name ?? '…') : '—');
  return (
    <span className="whitespace-nowrap">
      {name(from)} <span className="text-ink-3">←</span> {name(to)}
    </span>
  );
}

const reasonName = (doc: Doc, reasons: { code: string; name_he: string }[]) =>
  doc.reason_code ? (reasons.find((r) => r.code === doc.reason_code)?.name_he ?? doc.reason_code) : '—';

function ReasonBadge({ doc, reasons }: { doc: Doc; reasons: { code: string; name_he: string }[] }) {
  if (!doc.reason_code) return <>—</>;
  return <Chip tone="neutral">{reasonName(doc, reasons)}</Chip>;
}

/** "שקית אשפה 50×60 +2 נוספים" (DOC-3). */
export function MainItems({ doc, items }: { doc: Doc; items: Map<string, Item> }) {
  const ids = [...new Set(doc.lines.map((l) => l.item_id))];
  if (!ids.length) return <span className="text-ink-3">אין שורות</span>;
  const first = items.get(ids[0]!);
  return (
    <span
      className="block max-w-[14rem] truncate"
      title={ids.map((id) => items.get(id)?.name_he).filter(Boolean).join(' · ') || linesText(doc.lines.length)}
    >
      {first ? <BidiText text={shortName(first.name_he)} /> : '…'}
      {ids.length > 1 && <span className="text-ink-2"> +{fmtNum(ids.length - 1)} נוספים</span>}
    </span>
  );
}

/** Total per unit as one chip each, e.g. [40 קר׳] [75 גל׳] [9,200 יח׳] (exact decimal sums). */
export function TotalQty({ doc }: { doc: Doc }) {
  const totals = new Map<string, string>();
  let neg = 0;
  let pos = 0;
  for (const l of doc.lines) {
    const q = l.qty.replace(/^-/, '');
    if (l.qty.startsWith('-')) neg++;
    else pos++;
    totals.set(l.uom_code, incQty(totals.get(l.uom_code) ?? '0', q));
  }
  if (!totals.size) return <span className="text-ink-3">—</span>;
  const sign = doc.kind === 'adjustment' ? (neg && !pos ? '−' : pos && !neg ? '+' : '') : '';
  const parts = [...totals];
  const shown = parts.slice(0, 3);
  return (
    <span className="tnum flex flex-wrap items-center justify-end gap-1" data-testid="qty-chips">
      {shown.map(([code, q]) => (
        <span
          key={code}
          className="inline-flex items-baseline gap-1 whitespace-nowrap rounded-full border border-line bg-mist/60 px-2 py-0.5 text-[13px]"
        >
          <span dir="ltr">
            {sign}
            {fmtNum(q)}
          </span>{' '}
          <span className="text-ink-2">{unitName(code, num(q), true)}</span>
        </span>
      ))}
      {parts.length > 3 && <span className="text-ink-3">+{parts.length - 3}</span>}
    </span>
  );
}
