import * as P from '@radix-ui/react-popover';
import { ArrowDownToLine, ArrowLeft, CalendarClock, CircleAlert, CircleCheck, EyeOff, FileClock, Info, PackageX, Truck } from 'lucide-react';
import { useEffect, useMemo, useState, type KeyboardEvent, type ReactNode } from 'react';
import { Link, useNavigate } from 'react-router';
import type { DocKind, DocSummary, Item, Move } from '@/api/client';
import { useAllItems, useDisplayFactors, useDocuments, useLookups, useRecentMoves } from '@/api/hooks';
import { BidiText } from '@/components/bidi';
import { Sparkline, StockGauge } from '@/components/charts';
import { Delta } from '@/components/numbers';
import { Button, ErrorState, IconButton, OverflowMenu, PageHeader, SectionTitle, Skeleton } from '@/components/ui';
import { ItemSpecLine, Qty, shortName } from '@/features/explain';
import { cx } from '@/lib/cx';
import { addDays, dayStart, todayKey, whenShort } from '@/lib/dates';
import { dayKey, linesText, fmtDate, fmtDay, fmtNum, fmtNum1, fmtWeekday, fmtWhen, num, unitName } from '@/lib/format';
import { DOC_KIND } from '@/lib/labels';
import { coverageByItem, seriesByItem, stockState } from '@/lib/stock';
import { toastUndo } from '@/lib/undo';
import { useMedia } from '@/lib/use-media';

const WINDOW = 30;
const DAY = 86_400_000;

type Pulsed = 'receipt' | 'shipment' | 'adjustment';

/** "קבלה אחת" / "2 קבלות" / "משלוח אחד". */
function kindCount(kind: Pulsed, n: number): string {
  if (n === 1) return kind === 'shipment' ? 'משלוח אחד' : `${DOC_KIND[kind].one} אחת`;
  return `${fmtNum(n)} ${DOC_KIND[kind].many}`;
}

/** Distinct documents per kind among `moves`. */
function docsByKind(moves: Move[]): Record<Pulsed, number> {
  const sets: Record<Pulsed, Set<string>> = { receipt: new Set(), shipment: new Set(), adjustment: new Set() };
  moves.forEach((m) => sets[m.document_kind as Pulsed]?.add(m.document_id));
  return { receipt: sets.receipt.size, shipment: sets.shipment.size, adjustment: sets.adjustment.size };
}

function docsText(counts: Record<Pulsed, number>): string[] {
  return (['receipt', 'shipment', 'adjustment'] as const).filter((k) => counts[k] > 0).map((k) => kindCount(k, counts[k]));
}

export function TodayPage() {
  const items = useAllItems();
  const drafts = useDocuments({ status: 'draft' });
  const recentDocs = useDocuments({ status: 'posted' });
  // Two windows: the last 30 days for coverage and the pulse, the 30 before them for the comparison (TDY-4).
  const history = useRecentMoves(WINDOW * 2);
  const look = useLookups();
  const factors = useDisplayFactors(items.data);
  const visit = useLastVisit();
  const hidden = useHiddenCards();

  const moves = useMemo(() => {
    if (!history.data) return undefined;
    const start = new Date(Date.now() - WINDOW * DAY).toISOString();
    return history.data.filter((m) => m.occurred_at >= start);
  }, [history.data]);

  const coverage = useMemo(
    () => (items.data && moves && look.ready ? coverageByItem(moves, items.data, look.internal, WINDOW) : null),
    [items.data, moves, look],
  );

  const series = useMemo(
    () => (items.data && moves && look.ready ? seriesByItem(moves, items.data, look.internal, WINDOW) : null),
    [items.data, moves, look],
  );

  const out = items.data?.filter((it) => it.is_active && stockState(it) === 'out') ?? [];
  const low = items.data?.filter((it) => it.is_active && stockState(it) === 'low') ?? [];
  const draftList = drafts.data?.pages.flatMap((p) => p.items) ?? [];

  // "Since your last visit" (TDY-5): documents dated after it, and items that ran out since.
  const since = useMemo(() => {
    if (visit === null || !history.data || !items.data || !look.ready) return null;
    const iso = new Date(visit).toISOString();
    const newer = history.data.filter((m) => m.occurred_at > iso);
    const parts = docsText(docsByKind(newer));
    const outIds = new Set(out.map((i) => i.id));
    const ranOut = new Set(newer.filter((m) => outIds.has(m.item_id) && look.internal.has(m.location_from_id)).map((m) => m.item_id));
    if (ranOut.size) parts.push(ranOut.size === 1 ? 'מוצר אחד אזל' : `${fmtNum(ranOut.size)} מוצרים אזלו`);
    return { when: whenShort(visit), text: parts.length ? parts.join(', ') : 'לא נרשם דבר חדש' };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visit, history.data, items.data, look]);

  const yesterday = useMemo(() => {
    if (!history.data) return null;
    const k = addDays(todayKey(), -1);
    return docsText(docsByKind(history.data.filter((m) => dayKey(m.occurred_at) === k)));
  }, [history.data]);

  const today = new Date();
  return (
    <div className="page">
      <PageHeader
        title="היום"
        meta={
          <>
            {fmtWeekday(today)}, <span className="tnum">{fmtDate(today)}</span>
            {since && (
              <span className="mt-0.5 block text-[13px] text-ink-2" data-testid="since-last-visit">
                מאז הביקור האחרון (<span className="tnum">{since.when}</span>): {since.text}
              </span>
            )}
          </>
        }
      />

      {/* One grid, three shapes: stacked on a phone; queue on top of stock + side column on a laptop;
          three columns on a wide screen — the queue becomes an inbox on the start side. */}
      <div className="grid grid-cols-[minmax(0,1fr)] gap-x-8 gap-y-10 xl:grid-cols-[minmax(0,1fr)_340px] 2xl:grid-cols-[380px_minmax(0,1fr)_320px]">
        <section aria-labelledby="queue" className="xl:col-span-2 2xl:col-span-1">
          <SectionTitle aside={draftList.length + out.length + low.length > 0 ? 'מסודר לפי דחיפות' : undefined}>
            <span id="queue">דורש טיפול</span>
          </SectionTitle>
          {items.isLoading || drafts.isLoading ? (
            <div className="space-y-2">
              <Skeleton className="h-16" />
              <Skeleton className="h-16" />
            </div>
          ) : items.error || drafts.error ? (
            <ErrorState error={items.error ?? drafts.error} onRetry={() => void (items.error ? items.refetch() : drafts.refetch())} />
          ) : (
            <Queue out={out} low={low} drafts={draftList} partner={look.partner} hidden={hidden} yesterday={yesterday} />
          )}
        </section>

        <section aria-labelledby="stock" className="min-w-0">
          <SectionTitle
            aside={
              <Link to="/items" className="font-medium text-bag hover:underline">
                לכל המוצרים
              </Link>
            }
          >
            <span className="inline-flex items-center gap-1">
              <span id="stock">מלאי: המוצרים שזזים הכי הרבה</span>
              <StockHelp />
            </span>
          </SectionTitle>
          <Legend />
          {items.error || history.error ? (
            <ErrorState
              error={items.error ?? history.error}
              onRetry={() => void (items.error ? items.refetch() : history.refetch())}
            />
          ) : !items.data || !coverage ? (
            <Skeleton className="h-96" />
          ) : (
            <StockTable items={items.data} coverage={coverage} factors={factors} series={series} />
          )}
        </section>

        <aside className="space-y-10">
          <section aria-labelledby="pulse">
            <SectionTitle>
              <span id="pulse">{WINDOW} הימים האחרונים</span>
            </SectionTitle>
            {history.error ? (
              <ErrorState error={history.error} onRetry={() => void history.refetch()} />
            ) : history.data ? (
              <Pulse moves={history.data} />
            ) : (
              <Skeleton className="h-48" />
            )}
          </section>
          <section aria-labelledby="feed">
            <SectionTitle
              aside={
                <Link to="/moves" className="font-medium text-bag hover:underline">
                  כל התנועות
                </Link>
              }
            >
              <span id="feed">נרשם לאחרונה</span>
            </SectionTitle>
            {recentDocs.error ? (
              <ErrorState error={recentDocs.error} onRetry={() => void recentDocs.refetch()} />
            ) : (
              <Feed docs={recentDocs.data?.pages[0]?.items ?? []} partner={look.partner} loading={recentDocs.isLoading} />
            )}
          </section>
        </aside>
      </div>
    </div>
  );
}

/* ── Last visit (TDY-5) ─────────────────────────────────────────────── */

const VISIT_KEY = 'pplus.today.visit.v1';
/** Reloads closer together than this are the same visit: the baseline stays put. */
const SAME_VISIT = 30 * 60_000;

/**
 * When the person last opened "היום" before this visit, or null on the first one. Stored per
 * device as `{ since, seen }`: `seen` is the latest open, `since` the baseline this visit compares to.
 */
function useLastVisit(): number | null {
  const [state] = useState(() => {
    const now = Date.now();
    let prev: { since: number | null; seen: number } | null = null;
    try {
      prev = JSON.parse(localStorage.getItem(VISIT_KEY) ?? 'null');
    } catch {
      prev = null;
    }
    const since = !prev ? null : now - prev.seen > SAME_VISIT ? prev.seen : prev.since;
    return { since, write: { since, seen: now } };
  });
  useEffect(() => {
    try {
      localStorage.setItem(VISIT_KEY, JSON.stringify(state.write));
    } catch {
      /* storage full or blocked: no "since" line next time */
    }
  }, [state]);
  return state.since;
}

/* ── Snoozed and ignored queue cards (TDY-3) ────────────────────────── */

const HIDDEN_KEY = 'pplus.today.hidden.v1';
const IGNORE_DAYS = 30;

type Hidden = ReturnType<typeof useHiddenCards>;

/** Card key → hidden until (ms). Expired entries drop out on read. */
function useHiddenCards() {
  const [map, setMap] = useState<Record<string, number>>(() => {
    try {
      const raw = JSON.parse(localStorage.getItem(HIDDEN_KEY) ?? '{}') as Record<string, number>;
      const now = Date.now();
      return Object.fromEntries(Object.entries(raw).filter(([, until]) => typeof until === 'number' && until > now));
    } catch {
      return {};
    }
  });
  const save = (next: Record<string, number>) => {
    setMap(next);
    try {
      localStorage.setItem(HIDDEN_KEY, JSON.stringify(next));
    } catch {
      /* kept for this visit only */
    }
  };
  return {
    count: Object.keys(map).length,
    isHidden: (key: string) => (map[key] ?? 0) > Date.now(),
    hide: (key: string, until: number) => save({ ...map, [key]: until }),
    restore: (key: string) =>
      setMap((m) => {
        const next = { ...m };
        delete next[key];
        try {
          localStorage.setItem(HIDDEN_KEY, JSON.stringify(next));
        } catch {
          /* ignore */
        }
        return next;
      }),
    restoreAll: () => save({}),
  };
}

/* ── The queue: one action per row (02 §4) ──────────────────────────── */

type QueueRow = {
  /** Hiding key. Lists of items carry their ids, so a new item running out brings the card back. */
  key: string;
  tone: 'danger' | 'signal' | 'neutral';
  icon: ReactNode;
  title: ReactNode;
  detail: ReactNode;
  action: ReactNode;
};

function receiptUrl(items: Item[]) {
  const q = new URLSearchParams();
  q.set('items', items.map((i) => i.id).join(','));
  return `/receipts/new?${q.toString()}`;
}

function Queue({
  out,
  low,
  drafts,
  partner,
  hidden,
  yesterday,
}: {
  out: Item[];
  low: Item[];
  drafts: DocSummary[];
  partner: Map<string, string>;
  hidden: Hidden;
  yesterday: string[] | null;
}) {
  const navigate = useNavigate();
  const rows: QueueRow[] = [];
  const ids = (list: Item[]) => list.map((i) => i.id).sort().join(',');

  if (out.length)
    rows.push({
      key: `out:${ids(out)}`,
      tone: 'danger',
      icon: <PackageX />,
      title: out.length === 1 ? 'מוצר אחד אזל מהמלאי' : `${out.length} מוצרים אזלו מהמלאי`,
      detail: <NameList items={out} />,
      // The API has no preferred supplier per item yet: one draft for all of them (S12 once it does).
      action: (
        <Button size="s" variant="primary" onClick={() => navigate(receiptUrl(out))}>
          {out.length === 1 ? 'רשום קבלה' : 'צור טיוטת קבלה לכולם'}
        </Button>
      ),
    });
  drafts.forEach((d) =>
    rows.push({
      key: `draft:${d.id}`,
      tone: 'neutral',
      icon: <FileClock />,
      title: (
        <>
          טיוטת {DOC_KIND[d.kind].one}
          {d.partner_id && partner.get(d.partner_id) ? ` ${d.kind === 'receipt' ? 'מ' : 'ל'}${partner.get(d.partner_id)}` : ''}{' '}
          ממתינה לרישום
        </>
      ),
      detail: (
        <>
          {linesText(d.line_count)}
          {d.external_ref && (
            <>
              , אסמכתא <span className="ltr tnum whitespace-nowrap">{d.external_ref}</span>
            </>
          )}
          , נפתחה <span className="whitespace-nowrap">{fmtWhen(d.occurred_at)}</span>
        </>
      ),
      action: (
        <Button size="s" onClick={() => navigate(`/documents/${d.id}`)}>
          בדוק ורשום
        </Button>
      ),
    }),
  );
  if (low.length)
    rows.push({
      key: `low:${ids(low)}`,
      tone: 'signal',
      icon: <CircleAlert />,
      title: low.length === 1 ? 'מוצר אחד מתחת לנקודת הזמנה' : `${low.length} מוצרים מתחת לנקודת הזמנה`,
      detail: <NameList items={low} />,
      action: (
        <Button size="s" onClick={() => navigate('/items?filter=low')}>
          פתח רשימה
        </Button>
      ),
    });

  const visible = rows.filter((r) => !hidden.isHidden(r.key));
  const hiddenHere = rows.length - visible.length;

  const hide = (key: string, mode: 'tomorrow' | 'ignore') => {
    const until = mode === 'tomorrow' ? dayStart(addDays(todayKey(), 1)).getTime() : Date.now() + IGNORE_DAYS * DAY;
    hidden.hide(key, until);
    toastUndo({
      message: mode === 'tomorrow' ? 'הכרטיס נדחה למחר' : 'הכרטיס הוסתר',
      description: mode === 'ignore' ? `יחזור אם המצב ישתנה, או בעוד ${IGNORE_DAYS} יום.` : undefined,
      undo: () => hidden.restore(key),
      undoneMessage: false,
    });
  };

  const restore =
    hiddenHere > 0 ? (
      <Button variant="quiet" size="s" className="mt-2" onClick={hidden.restoreAll}>
        {hiddenHere === 1 ? 'הצג כרטיס מוסתר אחד' : `הצג ${hiddenHere} כרטיסים מוסתרים`}
      </Button>
    ) : null;

  if (!visible.length)
    return (
      <div>
        <div
          className="flex items-start gap-3 rounded-m border border-bag/30 bg-bag-tint px-5 py-4"
          data-testid="queue-clear"
        >
          <CircleCheck className="mt-0.5 size-5 shrink-0 text-bag" aria-hidden />
          <div>
            <p className="text-[15px] font-medium text-ink">הכול מטופל ✓</p>
            <p className="mt-0.5 text-[13px] text-ink-2">
              {rows.length
                ? 'כל מה שנשאר נדחה או הוסתר.'
                : 'אין מוצרים מתחת לנקודת הזמנה ואין טיוטות פתוחות.'}
              {yesterday && (yesterday.length ? ` אתמול נרשמו ${yesterday.join(', ')}.` : ' אתמול לא נרשמו מסמכים.')}
            </p>
          </div>
        </div>
        {restore}
      </div>
    );

  return (
    <div>
      <ul className="overflow-hidden rounded-m border border-line">
        {visible.map((r) => (
          <li
            key={r.key}
            className="relative flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-line py-3.5 ps-5 pe-2 last:border-b-0 sm:flex-nowrap 2xl:flex-wrap"
            data-attention-row
          >
            <span
              aria-hidden
              className={cx(
                'absolute inset-y-0 start-0 w-1',
                r.tone === 'danger' ? 'bg-danger' : r.tone === 'signal' ? 'bg-signal' : 'bg-line-strong',
              )}
            />
            <span
              aria-hidden
              className={cx(
                'hidden size-9 shrink-0 items-center justify-center rounded-s sm:flex [&_svg]:size-[18px]',
                r.tone === 'danger' ? 'bg-danger-tint text-danger' : r.tone === 'signal' ? 'bg-signal-tint text-signal' : 'bg-mist text-ink-2',
              )}
            >
              {r.icon}
            </span>
            <div className="min-w-0 flex-1">
              <div className="text-[15px] font-medium text-ink">{r.title}</div>
              <div className="mt-0.5 line-clamp-2 text-[13px] text-ink-2">{r.detail}</div>
            </div>
            <div className="flex basis-full items-center gap-1 min-[480px]:basis-auto 2xl:basis-full 2xl:ps-[52px]">
              <span className="flex min-w-0 flex-1 max-[479px]:[&>*]:h-11 max-[479px]:[&>*]:w-full min-[480px]:contents">{r.action}</span>
              <OverflowMenu
                size="s"
                label="אפשרויות לכרטיס"
                items={[
                  { label: 'דחה למחר', icon: <CalendarClock />, onSelect: () => hide(r.key, 'tomorrow') },
                  { label: 'התעלם', icon: <EyeOff />, onSelect: () => hide(r.key, 'ignore') },
                ]}
              />
            </div>
          </li>
        ))}
      </ul>
      {restore}
    </div>
  );
}

function NameList({ items }: { items: Item[] }) {
  return (
    <>
      {items.slice(0, 3).map((it, i) => (
        <span key={it.id}>
          {i > 0 && ', '}
          <Link to={`/items/${it.id}`} className="hover:text-ink hover:underline">
            <BidiText text={shortName(it.name_he)} />
          </Link>
        </span>
      ))}
      {items.length > 3 && ` ועוד ${items.length - 3}`}
    </>
  );
}

/* ── Stock: available vs reorder point, with days of cover ──────────── */

/** The explanation lives behind (i) (TDY-2): read once, then out of the way. */
function StockHelp() {
  return (
    <P.Root>
      <P.Trigger asChild>
        <IconButton size="s" label="איך לקרוא את הטבלה">
          <Info className="size-4" aria-hidden />
        </IconButton>
      </P.Trigger>
      <P.Portal>
        <P.Content
          align="start"
          sideOffset={6}
          collisionPadding={12}
          className="anim-pop z-50 w-[min(340px,calc(100vw-24px))] rounded-m border border-line bg-paper p-4 text-[13px] leading-relaxed text-ink-2 shadow-float"
        >
          <p>
            הסרגל מראה את הזמין מול נקודת ההזמנה (הקו השחור). „מספיק ל־” מחושב מקצב המשלוחים ב־{WINDOW} הימים האחרונים.
          </p>
          <p className="mt-2">כל כמות נפתחת לפירוט התנועות שיצרו אותה.</p>
        </P.Content>
      </P.Portal>
    </P.Root>
  );
}

function Legend() {
  return (
    <div className="-mt-1 mb-3 flex items-center gap-4 text-[12.5px] text-ink-2" aria-label="מקרא" data-testid="stock-legend">
      <span className="inline-flex items-center gap-1.5">
        <span aria-hidden className="inline-block h-3 w-[3px] rounded-[1px] bg-ink" />
        נקודת הזמנה
      </span>
      <span className="inline-flex items-center gap-1.5">
        <span aria-hidden className="inline-block h-2 w-4 rounded-[2px] bg-bag" />
        זמין
      </span>
    </div>
  );
}

function StockTable({
  items,
  coverage,
  factors,
  series,
}: {
  items: Item[];
  coverage: ReturnType<typeof coverageByItem>;
  factors: Map<string, number>;
  series: Map<string, number[]> | null;
}) {
  const navigate = useNavigate();
  const phone = useMedia('(max-width: 767px)');
  const [all, setAll] = useState(false);
  const active = items.filter((it) => it.is_active);
  // Only items that actually shipped in the window rank as "top movers" (TDY-1).
  const movers = active.filter((it) => (coverage.get(it.id)?.shippedBase ?? 0) > 0);
  const rows = useMemo(
    () =>
      items
        .filter((it) => it.is_active && (all || (coverage.get(it.id)?.shippedBase ?? 0) > 0))
        .sort((a, b) => (coverage.get(b.id)?.shippedBase ?? 0) - (coverage.get(a.id)?.shippedBase ?? 0))
        .slice(0, all ? undefined : 10)
        .sort((a, b) => (coverage.get(a.id)?.daysLeft ?? 1e9) - (coverage.get(b.id)?.daysLeft ?? 1e9)),
    [items, coverage, all],
  );

  const daysCell = (it: Item) => {
    const days = coverage.get(it.id)?.daysLeft ?? null;
    const state = stockState(it);
    if (days === null) return <span className="text-ink-3">אין יציאות</span>;
    return (
      <span className={cx('font-medium', days < 7 ? 'text-danger' : days < 14 || state === 'low' ? 'text-signal' : 'text-ink')}>
        {days > 365 ? 'שנה+' : `${fmtNum(Math.round(days))} ימים`}
      </span>
    );
  };

  const few = !all && movers.length < 3 && (
    <p className="mb-2 text-[13px] text-ink-2" data-testid="few-movers">
      עוד אין מספיק תנועות כדי לדרג.{' '}
      <Link to="/items" className="font-medium text-bag hover:underline">
        כל המוצרים
      </Link>
    </p>
  );
  const more = active.length > Math.min(movers.length, 10) && (
    <Button variant="quiet" size="s" className="mt-2" onClick={() => setAll((v) => !v)}>
      {all ? 'הצג רק את המוצרים שזזו' : `הצג את כל ${active.length} המוצרים`}
    </Button>
  );

  // A phone gets cards: name, available, days of cover — the table would scroll sideways (TDY-6).
  if (phone)
    return (
      <div>
        {few}
        <ul className="divide-y divide-line overflow-hidden rounded-m border border-line" data-testid="stock-cards">
          {rows.map((it) => {
            const f = factors.get(it.id) ?? 1;
            const rp = num(it.reorder_point) / f;
            return (
              <li key={it.id} className="px-4 py-3">
                <div className="flex items-baseline justify-between gap-3">
                  <Link to={`/items/${it.id}`} className="min-w-0 truncate font-medium text-ink hover:text-bag">
                    <BidiText text={shortName(it.name_he)} />
                  </Link>
                  <span className="shrink-0 text-[13px]">{daysCell(it)}</span>
                </div>
                <div className="mt-2 flex items-center gap-3">
                  <span className="shrink-0 text-[13px] text-ink-2">
                    זמין <Qty item={it} emphasize={stockState(it) !== 'ok'} />
                  </span>
                  <StockGauge available={num(it.stat.available_display)} reorder={rp} className="flex-1" />
                </div>
              </li>
            );
          })}
        </ul>
        {more}
      </div>
    );

  return (
    <div className="@container overflow-x-auto">
      {few}
      <table className="dt">
        <thead>
          <tr>
            <th scope="col">מוצר</th>
            <th scope="col" className="num hidden @min-[860px]:table-cell">
              במלאי
            </th>
            <th scope="col" className="num">
              זמין
            </th>
            <th scope="col" className="w-[28%]">
              מול נקודת הזמנה
            </th>
            <th scope="col" className="hidden @min-[760px]:table-cell">
              {WINDOW} יום
            </th>
            <th scope="col" className="num">
              מספיק ל־
            </th>
            <th scope="col" className="num hidden @min-[620px]:table-cell">
              יצא ב־{WINDOW} יום
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((it) => {
            const f = factors.get(it.id) ?? 1;
            const cov = coverage.get(it.id);
            const avail = num(it.stat.available_display);
            const rp = num(it.reorder_point) / f;
            const state = stockState(it);
            return (
              <tr key={it.id} data-href onClick={() => navigate(`/items/${it.id}`)}>
                <td className="py-2">
                  <Link to={`/items/${it.id}`} onClick={(e) => e.stopPropagation()} className="font-medium text-ink hover:text-bag">
                    <BidiText text={shortName(it.name_he)} />
                  </Link>
                  <div className="cell-sub hidden text-[12.5px] text-ink-2 sm:block">
                    <ItemSpecLine item={it} />
                  </div>
                </td>
                <td className="num hidden @min-[860px]:table-cell">
                  <Qty item={it} figure="on_hand" />
                </td>
                <td className="num">
                  <Qty item={it} emphasize={state !== 'ok'} />
                </td>
                <td>
                  <div className="flex items-center gap-3">
                    <StockGauge available={avail} reorder={rp} className="flex-1" />
                    <span className="tnum hidden w-14 text-[12.5px] text-ink-2 sm:inline" title="נקודת הזמנה">
                      {fmtNum(Math.round(rp * 10) / 10)} {unitName(it.display_uom_code, rp, true)}
                    </span>
                  </div>
                </td>
                <td className="hidden @min-[760px]:table-cell">
                  {series?.get(it.id) ? (
                    <Sparkline
                      values={series.get(it.id)!.map((v) => v / f)}
                      reference={rp}
                      tone={state === 'ok' ? 'bag' : state === 'low' ? 'signal' : 'danger'}
                    />
                  ) : null}
                </td>
                <td className="num">{daysCell(it)}</td>
                <td className="num hidden text-ink-2 @min-[620px]:table-cell">
                  {cov ? `${fmtNum1(cov.shippedBase / f)} ${unitName(it.display_uom_code, 2, true)}` : '—'}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {more}
    </div>
  );
}

/* ── 30-day pulse: documents per day, by kind, against the 30 before (TDY-4) ── */

const GOOD: Record<Pulsed, 'up' | 'down' | 'none'> = { shipment: 'up', receipt: 'none', adjustment: 'down' };

function Pulse({ moves }: { moves: Move[] }) {
  const today = todayKey();
  const first = addDays(today, -(WINDOW - 1));
  const series = useMemo(() => {
    const days = Array.from({ length: WINDOW }, (_, i) => addDays(first, i));
    const per: Record<Pulsed, Map<string, Map<string, string>>> = { receipt: new Map(), shipment: new Map(), adjustment: new Map() };
    const prev: Record<Pulsed, Set<string>> = { receipt: new Set(), shipment: new Set(), adjustment: new Set() };
    const prevFrom = addDays(first, -WINDOW);
    for (const m of moves) {
      const kind = m.document_kind as Pulsed;
      if (!per[kind]) continue;
      const k = dayKey(m.occurred_at);
      if (k >= first) {
        const bucket = per[kind];
        if (!bucket.has(k)) bucket.set(k, new Map());
        bucket.get(k)!.set(m.document_id, m.document_number ?? '');
      } else if (k >= prevFrom) prev[kind].add(m.document_id);
    }
    return (['shipment', 'receipt', 'adjustment'] as const).map((kind) => {
      const bars = days.map((d) => ({ day: d, docs: [...(per[kind].get(d)?.values() ?? [])] }));
      const total = new Set(bars.flatMap((b) => [...(per[kind].get(b.day)?.keys() ?? [])])).size;
      return { kind, bars, total, previous: prev[kind].size };
    });
  }, [moves, first]);
  const icons = { shipment: <Truck />, receipt: <ArrowDownToLine />, adjustment: <CircleAlert /> };
  return (
    <ul className="space-y-5">
      {series.map((s) => (
        <PulseRow key={s.kind} {...s} icon={icons[s.kind]} first={first} today={today} />
      ))}
      <li className="text-[12.5px] text-ink-3">מסמכים שנרשמו בכל יום. העמודה הימנית ביותר היא היום. לחיצה על עמודה פותחת את תנועות היום.</li>
    </ul>
  );
}

function PulseRow({
  kind,
  bars,
  total,
  previous,
  icon,
  first,
  today,
}: {
  kind: Pulsed;
  bars: { day: string; docs: string[] }[];
  total: number;
  previous: number;
  icon: ReactNode;
  first: string;
  today: string;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const max = Math.max(1, ...bars.map((b) => b.docs.length));
  const range = (from: string, to: string) => `/moves?kind=${kind}&from=${from}&to=${to}`;
  const h = hover !== null ? bars[hover] : undefined;
  const navigate = useNavigate();
  const busiest = bars.reduce<(typeof bars)[number] | undefined>((best, x) => (!best || x.docs.length > best.docs.length ? x : best), undefined);
  const summary = `${DOC_KIND[kind].many} ב־${WINDOW} הימים האחרונים: ${total}${
    busiest?.docs.length ? `. הכי הרבה: ${fmtDay(dayStart(busiest.day))} · ${kindCount(kind, busiest.docs.length)}` : ''
  }`;
  // Arrow keys walk the bars from the summary line, so a keyboard reader reaches every day's value.
  const onKey = (e: KeyboardEvent<HTMLElement>) => {
    const step = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
    if (step !== undefined) {
      e.preventDefault();
      setHover((i) => Math.min(bars.length - 1, Math.max(0, (i ?? bars.length) + step)));
    } else if (e.key === 'Home' || e.key === 'End') {
      e.preventDefault();
      setHover(e.key === 'Home' ? 0 : bars.length - 1);
    } else if (e.key === 'Enter' && h) {
      navigate(range(h.day, h.day));
    } else if (e.key === 'Escape') setHover(null);
  };
  return (
    <li>
      {/* Named by its own text (WCAG 2.5.3): "משלוחים: 2 ב־30 הימים האחרונים, עלייה של 100%". */}
      <Link to={range(first, today)} className="group flex items-baseline justify-between gap-2">
        <span className="sr-only">{`${DOC_KIND[kind].many}: ${total} ב־${WINDOW} הימים האחרונים, `}</span>
        <span aria-hidden className="flex items-center gap-2 text-[14px] text-ink-2 group-hover:text-ink [&_svg]:size-4">
          {icon}
          {DOC_KIND[kind].many}
        </span>
        <span className="flex items-baseline gap-2">
          <Delta current={total} previous={previous} good={GOOD[kind]} vs={`לעומת ${WINDOW} הימים הקודמים`} />
          <span aria-hidden className="tnum text-[22px] leading-none font-semibold text-ink">
            {total}
          </span>
          <span aria-hidden className="text-[12.5px] text-ink-3">
            ב־{WINDOW} יום
          </span>
        </span>
      </Link>
      <div className="relative mt-2" onPointerLeave={() => setHover(null)}>
        <div className="flex h-7 items-end gap-[2px]" dir="ltr" role="group" aria-label={`${DOC_KIND[kind].many} לפי יום`}>
          {bars.map((b, i) => {
            const c = b.docs.length;
            const label = `${fmtDay(dayStart(b.day))}: ${c ? kindCount(kind, c) : `אין ${DOC_KIND[kind].many}`}`;
            return (
              <Link
                key={b.day}
                to={range(b.day, b.day)}
                tabIndex={-1}
                aria-label={label}
                data-day={b.day}
                onPointerEnter={() => setHover(i)}
                onFocus={() => setHover(i)}
                className="flex h-full flex-1 items-end"
              >
                <span
                  className={cx(
                    'w-full rounded-t-[2px] transition-opacity',
                    c ? (kind === 'receipt' ? 'bg-bag' : 'bg-ink-2') : 'bg-mist',
                    hover !== null && hover !== i && 'opacity-60',
                  )}
                  style={{ height: c ? `${18 + (c / max) * 82}%` : '12%' }}
                />
              </Link>
            );
          })}
        </div>
        <p
          tabIndex={0}
          data-testid={`pulse-summary-${kind}`}
          onKeyDown={onKey}
          onBlur={() => setHover(null)}
          className="mt-1 rounded-xs text-[12px] text-ink-3"
          aria-describedby={`pulse-tip-${kind}`}
        >
          {h && hover !== null
            ? `${fmtDay(dayStart(h.day))} · ${h.docs.length ? kindCount(kind, h.docs.length) : `אין ${DOC_KIND[kind].many}`}`
            : summary}
        </p>
        <span id={`pulse-tip-${kind}`} className="sr-only">
          החצים עוברים בין הימים, Enter פותח את היום בתנועות.
        </span>
        {h && hover !== null && (
          <div
            role="tooltip"
            dir="rtl"
            className="pointer-events-none absolute -top-2 z-10 flex -translate-x-1/2 -translate-y-full flex-col items-start gap-0.5 rounded-s bg-ink px-2.5 py-1.5 text-[12.5px] whitespace-nowrap text-on-accent shadow-float"
            style={{ left: `clamp(60px, ${((hover + 0.5) / bars.length) * 100}%, calc(100% - 60px))` }}
          >
            <span className="text-on-accent/70">
              {fmtWeekday(dayStart(h.day))}, <span className="tnum">{fmtDate(dayStart(h.day))}</span>
            </span>
            <span>{h.docs.length ? kindCount(kind, h.docs.length) : `אין ${DOC_KIND[kind].many}`}</span>
            {h.docs.length > 0 && (
              <span className="ltr tnum text-on-accent/80">
                {h.docs.slice(0, 3).join(', ')}
                {h.docs.length > 3 ? ' …' : ''}
              </span>
            )}
          </div>
        )}
      </div>
    </li>
  );
}

function Feed({ docs, partner, loading }: { docs: DocSummary[]; partner: Map<string, string>; loading: boolean }) {
  if (loading) return <Skeleton className="h-64" />;
  const latest = [...docs].sort((a, b) => b.occurred_at.localeCompare(a.occurred_at)).slice(0, 7);
  if (!latest.length) return <p className="text-[14px] text-ink-2">עוד לא נרשם אף מסמך.</p>;
  return (
    <ol className="divide-y divide-line border-y border-line">
      {latest.map((d) => (
        <li key={d.id}>
          <Link to={`/documents/${d.id}`} className="group flex items-center gap-3 py-2.5">
            <span className="min-w-0 flex-1">
              <span className="block text-[14px] text-ink group-hover:text-bag">
                {DOC_KIND[d.kind as DocKind].one} <span className="ltr tnum">{d.display_number}</span>
              </span>
              <span className="block truncate text-[12.5px] text-ink-2">
                {d.partner_id ? partner.get(d.partner_id) : linesText(d.line_count)}
              </span>
            </span>
            <span className="tnum text-[12.5px] text-ink-3">{fmtWhen(d.occurred_at)}</span>
            <ArrowLeft className="size-4 text-ink-3 group-hover:text-bag ltr:rotate-180" aria-hidden />
          </Link>
        </li>
      ))}
    </ol>
  );
}
