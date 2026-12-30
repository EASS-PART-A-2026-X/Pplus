import { Undo2 } from 'lucide-react';
import { useMemo, useState, type ReactNode } from 'react';
import { Link, useNavigate } from 'react-router';
import { type ItemFull, type Move } from '@/api/client';
import { useDocIndex, useLookups, useRecentMoves } from '@/api/hooks';
import { FlowBars, StepChart } from '@/components/charts';
import { UnitToggle, useUnitPref } from '@/components/numbers';
import { Button, EmptyState, Skeleton } from '@/components/ui';
import { Qty, unitFactor } from '@/features/explain';
import { MoveKindChips, type MoveKind } from '@/features/item/move-kind-chips';
import { StockRunway } from '@/features/item/stock-runway';
import { TopCustomers } from '@/features/item/top-customers';
import { cx } from '@/lib/cx';
import { dayKey, fmtDay, fmtNum, fmtSigned, fmtTime, num, unitName } from '@/lib/format';
import { DOC_KIND } from '@/lib/labels';
import { dailyOnHand, signedBase, withRunningBalance } from '@/lib/stock';
import { useMedia } from '@/lib/use-media';

/** The moves table and the chart read one year of moves; the chart shows a part of it. */
export const HISTORY_DAYS = 365;
const RANGES = [30, 90, 365] as const;
type Range = (typeof RANGES)[number];
const MOVES_PAGE = 20;

/* ── KPI strip: available first and largest, one unit switch for the row (ITEM-2) ── */

export function useDailyDemandBase(item: ItemFull) {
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

export function Kpis({ item }: { item: ItemFull }) {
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

export function StockTab({ item }: { item: ItemFull }) {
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
