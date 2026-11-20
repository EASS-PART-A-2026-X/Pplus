import { ArrowDownToLine, ArrowLeft, CircleAlert, FileClock, PackageX, Truck } from 'lucide-react';
import { useMemo, useState, type ReactNode } from 'react';
import { Link, useNavigate } from 'react-router';
import type { DocSummary, Item } from '@/api/client';
import { useAllItems, useDisplayFactors, useDocuments, useLookups, useRecentMoves } from '@/api/hooks';
import { BidiText } from '@/components/bidi';
import { Sparkline, StockGauge } from '@/components/charts';
import { Button, EmptyState, ErrorState, PageHeader, SectionTitle, Skeleton } from '@/components/ui';
import { ItemSpecLine, Qty, shortName } from '@/features/explain';
import { cx } from '@/lib/cx';
import { dayKey, linesText, fmtDate, fmtNum, fmtNum1, fmtWeekday, fmtWhen, num, unitName } from '@/lib/format';
import { DOC_KIND } from '@/lib/labels';
import { coverageByItem, seriesByItem, stockState } from '@/lib/stock';

const WINDOW = 30;

export function TodayPage() {
  const items = useAllItems();
  const drafts = useDocuments({ status: 'draft' });
  const recentDocs = useDocuments({ status: 'posted' });
  const moves = useRecentMoves(WINDOW);
  const look = useLookups();
  const factors = useDisplayFactors(items.data);

  const coverage = useMemo(
    () => (items.data && moves.data && look.ready ? coverageByItem(moves.data, items.data, look.internal, WINDOW) : null),
    [items.data, moves.data, look],
  );

  const series = useMemo(
    () => (items.data && moves.data && look.ready ? seriesByItem(moves.data, items.data, look.internal, WINDOW) : null),
    [items.data, moves.data, look],
  );

  const out = items.data?.filter((it) => it.is_active && stockState(it) === 'out') ?? [];
  const low = items.data?.filter((it) => it.is_active && stockState(it) === 'low') ?? [];
  const draftList = drafts.data?.pages.flatMap((p) => p.items) ?? [];

  const today = new Date();
  return (
    <div className="page">
      <PageHeader
        title="היום"
        meta={
          <>
            {fmtWeekday(today)}, <span className="tnum">{fmtDate(today)}</span>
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
          ) : items.error ? (
            <ErrorState error={items.error} onRetry={() => items.refetch()} />
          ) : (
            <Queue out={out} low={low} drafts={draftList} partner={look.partner} />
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
            <span id="stock">מלאי: המוצרים שזזים הכי הרבה</span>
          </SectionTitle>
          <p className="-mt-1 mb-3 max-w-[70ch] text-[13px] text-ink-2">
            הסרגל מראה את הזמין מול נקודת ההזמנה (הקו השחור). „מספיק ל־” מחושב מקצב המשלוחים ב־{WINDOW} הימים האחרונים.
            כל כמות נפתחת לפירוט התנועות.
          </p>
          {!items.data || !coverage ? (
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
            {moves.data ? <Pulse moves={moves.data} /> : <Skeleton className="h-48" />}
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
            <Feed docs={recentDocs.data?.pages[0]?.items ?? []} partner={look.partner} loading={recentDocs.isLoading} />
          </section>
        </aside>
      </div>
    </div>
  );
}

/* ── The queue: one action per row (02 §4) ──────────────────────────── */

function Queue({
  out,
  low,
  drafts,
  partner,
}: {
  out: Item[];
  low: Item[];
  drafts: DocSummary[];
  partner: Map<string, string>;
}) {
  const navigate = useNavigate();
  const rows: { key: string; tone: 'danger' | 'signal' | 'neutral'; icon: ReactNode; title: ReactNode; detail: ReactNode; action: ReactNode }[] = [];

  if (out.length)
    rows.push({
      key: 'out',
      tone: 'danger',
      icon: <PackageX />,
      title: out.length === 1 ? 'מוצר אחד אזל מהמלאי' : `${out.length} מוצרים אזלו מהמלאי`,
      detail: <NameList items={out} />,
      action: (
        <Button size="s" variant="primary" onClick={() => navigate(`/receipts/new?items=${out.map((i) => i.id).join(',')}`)}>
          רשום קבלה
        </Button>
      ),
    });
  drafts.forEach((d) =>
    rows.push({
      key: d.id,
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
              , אסמכתא <span className="ltr tnum">{d.external_ref}</span>
            </>
          )}
          , נפתחה {fmtWhen(d.occurred_at)}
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
      key: 'low',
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

  if (!rows.length)
    return <EmptyState text="הכול מטופל. אין מוצרים מתחת לנקודת הזמנה ואין טיוטות פתוחות." />;

  return (
    <ul className="overflow-hidden rounded-m border border-line">
      {rows.map((r) => (
        <li
          key={r.key}
          className="relative flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-line py-3.5 ps-5 pe-4 last:border-b-0 sm:flex-nowrap 2xl:flex-wrap"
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
            <div className="mt-0.5 truncate text-[13px] text-ink-2">{r.detail}</div>
          </div>
          <div className="2xl:basis-full 2xl:ps-[52px]">{r.action}</div>
        </li>
      ))}
    </ul>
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
  const [all, setAll] = useState(false);
  const active = items.filter((it) => it.is_active);
  const rows = useMemo(
    () =>
      items
        .filter((it) => it.is_active)
        .sort((a, b) => (coverage.get(b.id)?.shippedBase ?? 0) - (coverage.get(a.id)?.shippedBase ?? 0))
        .slice(0, all ? undefined : 10)
        .sort((a, b) => (coverage.get(a.id)?.daysLeft ?? 1e9) - (coverage.get(b.id)?.daysLeft ?? 1e9)),
    [items, coverage, all],
  );
  return (
    <div className="@container overflow-x-auto">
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
            const days = cov?.daysLeft ?? null;
            return (
              <tr key={it.id} data-href onClick={() => navigate(`/items/${it.id}`)}>
                <td className="py-2">
                  <Link
                    to={`/items/${it.id}`}
                    onClick={(e) => e.stopPropagation()}
                    className="font-medium text-ink hover:text-bag"
                  >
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
                <td className="num">
                  {days === null ? (
                    <span className="text-ink-3">אין יציאות</span>
                  ) : (
                    <span
                      className={cx(
                        'font-medium',
                        days < 7 ? 'text-danger' : days < 14 || state === 'low' ? 'text-signal' : 'text-ink',
                      )}
                    >
                      {days > 365 ? 'שנה+' : `${fmtNum(Math.round(days))} ימים`}
                    </span>
                  )}
                </td>
                <td className="num hidden text-ink-2 @min-[620px]:table-cell">
                  {cov ? `${fmtNum1(cov.shippedBase / f)} ${unitName(it.display_uom_code, 2, true)}` : '—'}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {active.length > 10 && (
        <Button variant="quiet" size="s" className="mt-2" onClick={() => setAll((v) => !v)}>
          {all ? 'הצג רק את 10 הפעילים' : `הצג את כל ${active.length} המוצרים`}
        </Button>
      )}
    </div>
  );
}

/* ── 30-day pulse: documents per day, by kind ───────────────────────── */

function Pulse({ moves }: { moves: { document_id: string; document_kind: string; occurred_at: string }[] }) {
  const series = useMemo(() => {
    const days: string[] = [];
    for (let i = WINDOW - 1; i >= 0; i--) days.push(dayKey(new Date(Date.now() - i * 86_400_000)));
    const per: Record<string, Map<string, Set<string>>> = { receipt: new Map(), shipment: new Map(), adjustment: new Map() };
    for (const m of moves) {
      const k = dayKey(m.occurred_at);
      const bucket = per[m.document_kind];
      if (!bucket) continue;
      if (!bucket.has(k)) bucket.set(k, new Set());
      bucket.get(k)!.add(m.document_id);
    }
    return (['shipment', 'receipt', 'adjustment'] as const).map((kind) => {
      const counts = days.map((d) => per[kind]!.get(d)?.size ?? 0);
      return { kind, counts, total: counts.reduce((a, b) => a + b, 0) };
    });
  }, [moves]);
  const icons = { shipment: <Truck />, receipt: <ArrowDownToLine />, adjustment: <CircleAlert /> };
  return (
    <ul className="space-y-4">
      {series.map((s) => {
        const max = Math.max(1, ...s.counts);
        return (
          <li key={s.kind}>
            <Link to={DOC_KIND[s.kind].path} className="group block">
              <div className="flex items-baseline justify-between">
                <span className="flex items-center gap-2 text-[14px] text-ink-2 group-hover:text-ink [&_svg]:size-4">
                  {icons[s.kind]}
                  {DOC_KIND[s.kind].many}
                </span>
                <span className="tnum text-[22px] leading-none font-semibold text-ink">{s.total}</span>
              </div>
              <div className="mt-2 flex h-7 items-end gap-[2px]" dir="ltr" aria-hidden>
                {s.counts.map((c, i) => (
                  <span
                    key={i}
                    className={cx('flex-1 rounded-t-[2px]', c ? (s.kind === 'receipt' ? 'bg-bag' : 'bg-ink-2') : 'bg-mist')}
                    style={{ height: c ? `${18 + (c / max) * 82}%` : '12%' }}
                  />
                ))}
              </div>
            </Link>
          </li>
        );
      })}
      <li className="text-[12.5px] text-ink-3">מסמכים שנרשמו בכל יום. העמודה הימנית ביותר היא היום.</li>
    </ul>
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
                {DOC_KIND[d.kind].one} <span className="ltr tnum">{d.display_number}</span>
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
