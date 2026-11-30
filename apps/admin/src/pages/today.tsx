import * as P from '@radix-ui/react-popover';
import { ArrowLeft, CalendarClock, ChevronDown, CircleAlert, CircleCheck, EyeOff, FileClock, Hourglass, Info, PackageX } from 'lucide-react';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Link, useNavigate } from 'react-router';
import type { DocKind, DocSummary, Item, Move } from '@/api/client';
import { useAllItems, useDisplayFactors, useDocuments, useLookups, useRecentMoves } from '@/api/hooks';
import { BidiText } from '@/components/bidi';
import { Sparkline, StockGauge } from '@/components/charts';
import { Button, ErrorState, IconButton, OverflowMenu, PageHeader, SectionTitle, Skeleton } from '@/components/ui';
import { ItemSpecLine, Qty, shortName } from '@/features/explain';
import { QueueTally } from '@/features/today/queue-tally';
import { QuickActions } from '@/features/today/quick-actions';
import { DOT, kindCount, Pulse, PULSE_WINDOW } from '@/features/today/pulse';
import { SinceStrip } from '@/features/today/since-strip';
import { cx } from '@/lib/cx';
import { addDays, dayStart, todayKey, whenShort } from '@/lib/dates';
import { dayKey, linesText, fmtDate, fmtDay, fmtNum, fmtNum1, fmtWeekday, fmtWhen, num, unitName } from '@/lib/format';
import { DOC_KIND } from '@/lib/labels';
import { coverageByItem, seriesByItem, stockState } from '@/lib/stock';
import { toastUndo } from '@/lib/undo';
import { useMedia } from '@/lib/use-media';

const WINDOW = 30;
const DAY = 86_400_000;
/** An item whose cover at the current shipping pace is shorter than this shows in the queue. */
const RUNWAY_DAYS = 7;

type Pulsed = 'receipt' | 'shipment' | 'adjustment';

/** Distinct documents per kind among `moves`. */
function docsByKind(moves: Move[]): Record<Pulsed, number> {
  const sets: Record<Pulsed, Set<string>> = { receipt: new Set(), shipment: new Set(), adjustment: new Set() };
  moves.forEach((m) => sets[m.document_kind as Pulsed]?.add(m.document_id));
  return { receipt: sets.receipt.size, shipment: sets.shipment.size, adjustment: sets.adjustment.size };
}

/** A section's retry: reload every one of its queries that failed, not only the first. */
function retryFailed(...queries: { error: unknown; refetch: () => Promise<unknown> }[]) {
  for (const q of queries) if (q.error) void q.refetch();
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
  const phone = useMedia('(max-width: 767px)');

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
  // Still above the reorder point, but the last 30 days' shipping empties it within a week: the
  // reorder point alone reacts too late for a fast mover.
  const soon =
    coverage && items.data
      ? items.data
          .filter((it) => it.is_active && stockState(it) === 'ok')
          .filter((it) => {
            const d = coverage.get(it.id)?.daysLeft;
            return d != null && d < RUNWAY_DAYS;
          })
          .sort((a, b) => (coverage.get(a.id)?.daysLeft ?? 0) - (coverage.get(b.id)?.daysLeft ?? 0))
      : [];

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
      {/* On a phone the three actions get the full width under the title, so neither the date nor
          the labels are squeezed into what is left beside "היום". */}
      <PageHeader
        title="היום"
        actions={phone ? undefined : <QuickActions />}
        meta={
          <span className="whitespace-nowrap">
            {fmtWeekday(today)}, <span className="tnum">{fmtDate(today)}</span>
          </span>
        }
      />
      {phone && (
        <div className="-mt-1 mb-6">
          <QuickActions />
        </div>
      )}
      {since && <SinceStrip when={since.when} text={since.text} />}

      {/* One grid, three shapes: stacked on a phone; queue on top of stock + side column on a laptop;
          three columns on a wide screen — the queue becomes an inbox on the start side. */}
      <div className="grid grid-cols-[minmax(0,1fr)] gap-x-8 gap-y-10 xl:grid-cols-[minmax(0,1fr)_340px] 2xl:grid-cols-[380px_minmax(0,1fr)_320px]">
        <section aria-labelledby="queue" className="xl:col-span-2 2xl:col-span-1">
          <SectionTitle aside={<QueueTally {...tallyOf({ out, low, soon, drafts: draftList }, hidden)} />}>
            <span id="queue">דורש טיפול</span>
          </SectionTitle>
          {items.isLoading || drafts.isLoading ? (
            <div className="space-y-2">
              <Skeleton className="h-16" />
              <Skeleton className="h-16" />
            </div>
          ) : items.error || drafts.error ? (
            <ErrorState error={items.error ?? drafts.error} onRetry={() => retryFailed(items, drafts)} />
          ) : (
            <Queue
              out={out}
              low={low}
              drafts={draftList}
              partner={look.partner}
              hidden={hidden}
              yesterday={yesterday}
              soon={soon}
              daysLeft={(id) => coverage?.get(id)?.daysLeft ?? null}
            />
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
          {items.error || history.error ? (
            <ErrorState error={items.error ?? history.error} onRetry={() => retryFailed(items, history)} />
          ) : !items.data || !coverage ? (
            <Skeleton className="h-96" />
          ) : (
            <StockTable items={items.data} coverage={coverage} factors={factors} series={series} />
          )}
        </section>

        <aside className="space-y-10">
          <section aria-labelledby="pulse">
            <SectionTitle>
              <span id="pulse">{PULSE_WINDOW} הימים האחרונים</span>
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

const ids = (list: Item[]) => list.map((i) => i.id).sort().join(',');

/** The tally beside the title counts what the queue shows: a snoozed or ignored card drops out of it too. */
function tallyOf(q: { out: Item[]; low: Item[]; soon: Item[]; drafts: DocSummary[] }, hidden: Hidden) {
  const shown = (list: Item[], kind: string) => (list.length && !hidden.isHidden(`${kind}:${ids(list)}`) ? list.length : 0);
  const drafts =
    q.drafts.length > 2
      ? hidden.isHidden(`drafts:${q.drafts.map((d) => d.id).sort().join(',')}`)
        ? 0
        : q.drafts.length
      : q.drafts.filter((d) => !hidden.isHidden(`draft:${d.id}`)).length;
  return { out: shown(q.out, 'out'), low: shown(q.low, 'low'), soon: shown(q.soon, 'soon'), drafts };
}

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
  soon,
  daysLeft,
}: {
  out: Item[];
  low: Item[];
  drafts: DocSummary[];
  partner: Map<string, string>;
  hidden: Hidden;
  yesterday: string[] | null;
  /** Items that run out within a week at the current shipping pace. */
  soon: Item[];
  daysLeft: (id: string) => number | null;
}) {
  const navigate = useNavigate();
  const [draftsOpen, setDraftsOpen] = useState(false);
  const rows: QueueRow[] = [];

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
  // More than two open drafts fold into one row that opens in place, so a week of half-finished
  // documents cannot push the out-of-stock and low-stock cards off screen.
  const folded = drafts.length > 2;
  if (folded) {
    const oldest = drafts.reduce((a, b) => (b.occurred_at < a.occurred_at ? b : a));
    const byKind = (['receipt', 'shipment', 'adjustment', 'transfer'] as const)
      .map((k) => ({ k, n: drafts.filter((d) => d.kind === k).length }))
      .filter((x) => x.n > 0)
      .map(({ k, n }) => `${fmtNum(n)} ${n === 1 ? DOC_KIND[k].one : DOC_KIND[k].many}`);
    rows.push({
      key: `drafts:${drafts.map((d) => d.id).sort().join(',')}`,
      tone: 'neutral',
      icon: <FileClock />,
      title: `${fmtNum(drafts.length)} טיוטות ממתינות לרישום`,
      detail: (
        <>
          {byKind.join(', ')}, הוותיקה נפתחה <span className="whitespace-nowrap">{fmtWhen(oldest.occurred_at)}</span>
        </>
      ),
      action: (
        <Button
          size="s"
          aria-expanded={draftsOpen}
          icon={<ChevronDown className={cx('transition-transform', draftsOpen && 'rotate-180')} aria-hidden />}
          onClick={() => setDraftsOpen((v) => !v)}
        >
          {draftsOpen ? 'הסתר טיוטות' : 'הצג טיוטות'}
        </Button>
      ),
    });
  }
  (folded && !draftsOpen ? [] : drafts).forEach((d) =>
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
      // The fix, not a filtered list: the same prefilled receipt draft as the out-of-stock card.
      action: (
        <Button size="s" onClick={() => navigate(receiptUrl(low))}>
          {low.length === 1 ? 'רשום קבלה' : 'צור טיוטת קבלה לכולם'}
        </Button>
      ),
    });
  if (soon.length)
    rows.push({
      key: `soon:${ids(soon)}`,
      tone: 'signal',
      icon: <Hourglass />,
      title: soon.length === 1 ? 'מוצר אחד ייגמר בתוך שבוע' : `${fmtNum(soon.length)} מוצרים ייגמרו בתוך שבוע`,
      detail: (
        <>
          לפי קצב המשלוחים ב־{WINDOW} הימים האחרונים:{' '}
          {soon.slice(0, 3).map((it, i) => {
            const d = daysLeft(it.id);
            return (
              <span key={it.id}>
                {i > 0 && ', '}
                <Link to={`/items/${it.id}`} className="hover:text-ink hover:underline">
                  <BidiText text={shortName(it.name_he)} />
                </Link>
                {d != null && (
                  <span className="tnum whitespace-nowrap">
                    {' '}
                    ({d < 1 ? 'פחות מיום' : `${fmtNum(Math.floor(d))} ימים`})
                  </span>
                )}
              </span>
            );
          })}
          {soon.length > 3 && ` ועוד ${soon.length - 3}`}
        </>
      ),
      action: (
        <Button size="s" onClick={() => navigate(receiptUrl(soon))}>
          {soon.length === 1 ? 'רשום קבלה' : 'צור טיוטת קבלה לכולם'}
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

  // Nothing shipped in the window (a new business, or a quiet month): say so, instead of headers
  // over an empty table.
  if (!rows.length)
    return (
      <div className="rounded-m border border-dashed border-line-strong px-5 py-6 text-center" data-testid="no-movers">
        <p className="text-[15px] font-medium text-ink">
          {active.length ? `לא יצאו משלוחים ב־${WINDOW} הימים האחרונים` : 'עוד אין מוצרים בקטלוג'}
        </p>
        <p className="mx-auto mt-1 max-w-[46ch] text-[13px] text-ink-2">
          {active.length
            ? 'כשיירשמו משלוחים, יופיעו כאן המוצרים שיוצאים הכי הרבה ולכמה ימים המלאי שלהם מספיק.'
            : 'מוצר שנוסף יופיע כאן עם המלאי שלו מול נקודת ההזמנה.'}
        </p>
        <div className="mt-3 flex justify-center">
          {active.length ? (
            <Button size="s" onClick={() => setAll(true)}>
              {`הצג את כל ${active.length} המוצרים`}
            </Button>
          ) : (
            <Button size="s" variant="primary" onClick={() => navigate('/items/new')}>
              מוצר חדש
            </Button>
          )}
        </div>
      </div>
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

/** "לפני 3 שעות" today, "אתמול", "27.11" this year, the full date before that. */
function feedWhen(iso: string): string {
  const k = dayKey(iso);
  const today = todayKey();
  if (k === today) return fmtWhen(iso);
  if (k === addDays(today, -1)) return 'אתמול';
  return k.slice(0, 4) === today.slice(0, 4) ? fmtDay(new Date(iso)) : fmtDate(iso);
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
            {/* The same colour as the kind's dot in the pulse above. */}
            <span aria-hidden className={cx('size-2 shrink-0 rounded-full', DOT[d.kind as keyof typeof DOT] ?? 'bg-line-strong')} />
            <span className="min-w-0 flex-1">
              <span className="block text-[14px] text-ink group-hover:text-bag">
                {DOC_KIND[d.kind as DocKind].one} <span className="ltr tnum">{d.display_number}</span>
              </span>
              <span className="block truncate text-[12.5px] text-ink-2">
                {d.partner_id ? partner.get(d.partner_id) : linesText(d.line_count)}
              </span>
            </span>
            <time dateTime={d.occurred_at} className="tnum shrink-0 text-[12.5px] text-ink-3" title={fmtDate(d.occurred_at)}>
              {feedWhen(d.occurred_at)}
            </time>
            <ArrowLeft className="size-4 shrink-0 text-ink-3 group-hover:text-bag ltr:rotate-180" aria-hidden />
          </Link>
        </li>
      ))}
    </ol>
  );
}
