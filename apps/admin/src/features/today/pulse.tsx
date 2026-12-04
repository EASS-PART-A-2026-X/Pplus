import { useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { Link } from 'react-router';
import type { Move } from '@/api/client';
import { Delta } from '@/components/numbers';
import { cx } from '@/lib/cx';
import { addDays, dayStart, todayKey } from '@/lib/dates';
import { dayKey, fmtDate, fmtNum, fmtWeekday } from '@/lib/format';
import { DOC_KIND } from '@/lib/labels';

/*
 * The 30-day pulse (TDY-4): three totals with their change against the 30 days before, over one
 * small calendar of the same days. A calendar reads well with little data (a quiet month is an
 * honest grid of empty days, not a row of lonely bars) and shows the week's rhythm once there is
 * more: which weekday the trucks go out, when the supplier delivers.
 */

export const PULSE_WINDOW = 30;

type Pulsed = 'shipment' | 'receipt' | 'adjustment';
const KINDS: readonly Pulsed[] = ['shipment', 'receipt', 'adjustment'];

/** Whether a rise is good news: more shipments are, more adjustments are not. */
const GOOD: Record<Pulsed, 'up' | 'down' | 'none'> = { shipment: 'up', receipt: 'none', adjustment: 'down' };

/** One colour per kind, shared by the totals (as the legend) and the calendar's dots. */
export const DOT: Record<Pulsed, string> = { shipment: 'bg-ink-2', receipt: 'bg-bag', adjustment: 'bg-signal' };

/** Sunday first, as an Israeli week (and calendar) runs. */
const WEEKDAYS = ['א׳', 'ב׳', 'ג׳', 'ד׳', 'ה׳', 'ו׳', 'ש׳'];
const WEEKDAY_NAMES = ['ראשון', 'שני', 'שלישי', 'רביעי', 'חמישי', 'שישי', 'שבת'];

/** At most this many dots in a day; a busier day shows the rest as "+N". */
const MAX_DOTS = 4;

/** "קבלה אחת" / "2 קבלות" / "משלוח אחד". */
export function kindCount(kind: Pulsed, n: number): string {
  if (n === 1) return kind === 'shipment' ? 'משלוח אחד' : `${DOC_KIND[kind].one} אחת`;
  return `${fmtNum(n)} ${DOC_KIND[kind].many}`;
}

const weekday = (ymd: string) => new Date(`${ymd}T12:00:00Z`).getUTCDay();
const dayOfMonth = (ymd: string) => Number(ymd.slice(8, 10));
const monthOf = (ymd: string) => Number(ymd.slice(5, 7));

type Day = {
  day: string;
  /** Document numbers per kind, in the order they were seen. */
  docs: Record<Pulsed, string[]>;
  total: number;
};

export function Pulse({ moves }: { moves: Move[] }) {
  const today = todayKey();
  const first = addDays(today, -(PULSE_WINDOW - 1));

  const { days, totals, previous } = useMemo(() => {
    const prevFrom = addDays(first, -PULSE_WINDOW);
    const per = new Map<string, Record<Pulsed, Map<string, string>>>();
    const totalIds: Record<Pulsed, Set<string>> = { shipment: new Set(), receipt: new Set(), adjustment: new Set() };
    const prevIds: Record<Pulsed, Set<string>> = { shipment: new Set(), receipt: new Set(), adjustment: new Set() };
    for (const m of moves) {
      const kind = m.document_kind as Pulsed;
      if (!KINDS.includes(kind)) continue;
      const k = dayKey(m.occurred_at);
      if (k > today) continue;
      if (k >= first) {
        if (!per.has(k)) per.set(k, { shipment: new Map(), receipt: new Map(), adjustment: new Map() });
        per.get(k)![kind].set(m.document_id, m.document_number ?? '');
        totalIds[kind].add(m.document_id);
      } else if (k >= prevFrom) prevIds[kind].add(m.document_id);
    }
    const days: Day[] = Array.from({ length: PULSE_WINDOW }, (_, i) => {
      const day = addDays(first, i);
      const p = per.get(day);
      const docs = {
        shipment: [...(p?.shipment.values() ?? [])],
        receipt: [...(p?.receipt.values() ?? [])],
        adjustment: [...(p?.adjustment.values() ?? [])],
      };
      return { day, docs, total: docs.shipment.length + docs.receipt.length + docs.adjustment.length };
    });
    const count = (s: Record<Pulsed, Set<string>>) => ({ shipment: s.shipment.size, receipt: s.receipt.size, adjustment: s.adjustment.size });
    return { days, totals: count(totalIds), previous: count(prevIds) };
  }, [moves, first, today]);

  const quiet = KINDS.every((k) => totals[k] === 0 && previous[k] === 0);
  return (
    <div>
      <ul className="grid grid-cols-3 gap-2" aria-label={`סיכום ${PULSE_WINDOW} הימים האחרונים`}>
        {KINDS.map((kind) => (
          <Total key={kind} kind={kind} total={totals[kind]} previous={previous[kind]} first={first} today={today} />
        ))}
      </ul>
      <p className="mt-2 text-[12px] text-ink-3" data-testid="pulse-vs">
        {quiet
          ? 'עוד לא נרשמו מסמכים בתקופה. כל מסמך שיירשם יסומן בלוח בנקודה בצבע שלו.'
          : `השינוי לעומת ${PULSE_WINDOW} הימים שלפניהם`}
      </p>
      <Calendar days={days} first={first} today={today} />
    </div>
  );
}

function Total({ kind, total, previous, first, today }: { kind: Pulsed; total: number; previous: number; first: string; today: string }) {
  const quiet = total === 0 && previous === 0;
  return (
    <li className="min-w-0">
      {/* Named by its own text (WCAG 2.5.3): "משלוחים: 2 ב־30 הימים האחרונים, עלייה של 100%". */}
      <Link
        to={`/moves?kind=${kind}&from=${first}&to=${today}`}
        className="group flex h-full flex-col rounded-m border border-line px-3 pt-2 pb-2.5 transition-colors hover:border-line-strong hover:bg-mist"
        data-testid={`pulse-total-${kind}`}
      >
        <span className="sr-only">{`${DOC_KIND[kind].many}: ${total} ב־${PULSE_WINDOW} הימים האחרונים${quiet ? '' : ', '}`}</span>
        <span aria-hidden className="flex min-w-0 items-center gap-1.5 text-[13px] text-ink-2 group-hover:text-ink">
          <span className={cx('size-2 shrink-0 rounded-full', DOT[kind])} />
          <span className="truncate">{DOC_KIND[kind].many}</span>
        </span>
        <span aria-hidden className="tnum mt-1 text-[24px] leading-none font-semibold text-ink">
          {fmtNum(total)}
        </span>
        {quiet ? (
          <span aria-hidden className="mt-1.5 text-[12.5px] text-ink-3">
            —
          </span>
        ) : (
          <Delta current={total} previous={previous} good={GOOD[kind]} className="mt-1.5" />
        )}
      </Link>
    </li>
  );
}

function dayLabel(d: Day): string {
  const parts = KINDS.filter((k) => d.docs[k].length).map((k) => kindCount(k, d.docs[k].length));
  return `יום ${WEEKDAY_NAMES[weekday(d.day)]}, ${fmtDate(dayStart(d.day))}: ${parts.length ? parts.join(', ') : 'לא נרשמו מסמכים'}`;
}

/**
 * The window as a month-style calendar, Sunday on the right. One dot per document, in its kind's
 * colour. A single tab stop: the arrows walk the days (left is later, as the page reads), up and
 * down a week, Home / End the first day and today; Enter opens that day in the ledger.
 */
function Calendar({ days, first, today }: { days: Day[]; first: string; today: string }) {
  const [hover, setHover] = useState<number | null>(null);
  const [active, setActive] = useState(days.length - 1);
  const refs = useRef<(HTMLAnchorElement | null)[]>([]);
  const lead = weekday(first);
  const trail = 6 - weekday(today);
  const cells: (Day | null)[] = [...Array<null>(lead).fill(null), ...days, ...Array<null>(trail).fill(null)];

  const move = (to: number) => {
    const i = Math.min(days.length - 1, Math.max(0, to));
    setActive(i);
    setHover(i);
    refs.current[i]?.focus();
  };
  const onKey = (e: KeyboardEvent<HTMLElement>, i: number) => {
    const step = { ArrowLeft: 1, ArrowRight: -1, ArrowDown: 7, ArrowUp: -7 }[e.key];
    if (step !== undefined) {
      e.preventDefault();
      move(i + step);
    } else if (e.key === 'Home' || e.key === 'End') {
      e.preventDefault();
      move(e.key === 'Home' ? 0 : days.length - 1);
    } else if (e.key === 'Escape') setHover(null);
  };

  return (
    <div className="mt-4">
      <div aria-hidden className="grid grid-cols-7 gap-1 pb-1 text-center text-[11.5px] text-ink-3">
        {WEEKDAYS.map((w) => (
          <span key={w}>{w}</span>
        ))}
      </div>
      <div
        role="group"
        aria-label="פעילות לפי יום"
        aria-describedby="pulse-calendar-help"
        className="grid grid-cols-7 gap-1"
        onPointerLeave={() => setHover(null)}
      >
        {cells.map((d, ci) => {
          if (!d) return <span key={`pad-${ci}`} aria-hidden />;
          const i = ci - lead;
          const isToday = d.day === today;
          const col = ci % 7;
          const showMonth = dayOfMonth(d.day) === 1 || i === 0;
          const dots = KINDS.flatMap((k) => d.docs[k].map((_, n) => ({ k, n })));
          const shown = dots.length > MAX_DOTS ? dots.slice(0, MAX_DOTS - 1) : dots;
          const open = hover === i;
          return (
            <div key={d.day} className="relative">
              <Link
                ref={(el) => {
                  refs.current[i] = el;
                }}
                to={`/moves?from=${d.day}&to=${d.day}`}
                tabIndex={i === active ? 0 : -1}
                aria-label={dayLabel(d)}
                data-day={d.day}
                data-count={d.total}
                onPointerEnter={() => setHover(i)}
                onFocus={() => {
                  setActive(i);
                  setHover(i);
                }}
                onBlur={() => setHover((h) => (h === i ? null : h))}
                onKeyDown={(e) => onKey(e, i)}
                className={cx(
                  'flex h-10 flex-col items-center justify-center gap-1 rounded-s text-[12px] leading-none transition-colors',
                  d.total ? 'bg-mist text-ink hover:bg-bag-tint' : 'text-ink-3 hover:bg-mist',
                  isToday && 'ring-1 ring-bag ring-inset',
                  open && 'bg-bag-tint',
                )}
              >
                <span aria-hidden className={cx('tnum', d.total > 0 && 'font-medium', isToday && 'font-semibold text-bag')}>
                  {showMonth ? `${dayOfMonth(d.day)}.${monthOf(d.day)}` : dayOfMonth(d.day)}
                </span>
                <span aria-hidden className="flex h-1.5 items-center gap-[3px]">
                  {shown.map(({ k, n }) => (
                    <span key={`${k}${n}`} className={cx('size-1.5 rounded-full', DOT[k])} />
                  ))}
                  {dots.length > MAX_DOTS && (
                    <span className="tnum text-[9.5px] leading-none font-semibold text-ink-2">+{dots.length - shown.length}</span>
                  )}
                </span>
              </Link>
              {open && <DayTip d={d} col={col} />}
            </div>
          );
        })}
      </div>
      <ul
        aria-label="מקרא"
        data-testid="pulse-legend"
        className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-[12px] text-ink-2"
      >
        {KINDS.map((k) => (
          <li key={k} className="flex items-center gap-1.5">
            <span aria-hidden className={cx('size-1.5 shrink-0 rounded-full', DOT[k])} />
            {DOC_KIND[k].one}
          </li>
        ))}
        <li className="flex items-center gap-1.5">
          <span aria-hidden className="size-3 shrink-0 rounded-[3px] bg-mist ring-1 ring-line" />
          יום עם פעילות
        </li>
      </ul>
      <p id="pulse-calendar-help" className="sr-only">
        החצים עוברים בין הימים, Enter פותח את היום בתנועות.
      </p>
    </div>
  );
}

function DayTip({ d, col }: { d: Day; col: number }) {
  // Kept inside the column: the first two (right) columns anchor right, the last two anchor left.
  const place = col <= 1 ? 'start-0' : col >= 5 ? 'end-0' : 'start-1/2 translate-x-1/2';
  return (
    <div
      role="tooltip"
      className={cx(
        'pointer-events-none absolute bottom-full z-10 mb-1.5 flex min-w-36 flex-col items-start gap-1 rounded-s bg-ink px-3 py-2 text-[12.5px] whitespace-nowrap text-on-accent shadow-float',
        place,
      )}
    >
      <span className="text-on-accent/75">
        {fmtWeekday(dayStart(d.day))}, <span className="tnum">{fmtDate(dayStart(d.day))}</span>
      </span>
      {d.total === 0 ? (
        <span>לא נרשמו מסמכים</span>
      ) : (
        KINDS.filter((k) => d.docs[k].length).map((k) => (
          <span key={k} className="flex items-center gap-1.5">
            <span className={cx('size-2 shrink-0 rounded-full ring-1 ring-on-accent/40', DOT[k])} />
            {kindCount(k, d.docs[k].length)}
            <span className="ltr tnum text-on-accent/75">
              {d.docs[k].slice(0, 2).join(', ')}
              {d.docs[k].length > 2 ? ' …' : ''}
            </span>
          </span>
        ))
      )}
    </div>
  );
}
