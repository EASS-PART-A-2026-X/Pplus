import { Briefcase, GraduationCap, Hospital, Landmark, Leaf, Truck } from 'lucide-react';
import type { Customer } from '@/api/client';
import { Button } from '@/components/ui';
import { cx } from '@/lib/cx';
import { fmtDate } from '@/lib/format';
import { cadence, daysText, dueOf, dueRank, dueText, fmtAgo, stripMarks, type Cadence } from './stats';

export const KIND_ICON: Record<Customer['kind'], typeof Landmark> = {
  municipality: Landmark,
  healthcare: Hospital,
  landscaping: Leaf,
  institution: GraduationCap,
  other: Briefcase,
};

export function KindGlyph({ kind, className }: { kind: Customer['kind']; className?: string }) {
  const Icon = KIND_ICON[kind];
  return (
    <span className={cx('grid size-9 shrink-0 place-items-center rounded-m bg-mist text-ink-2', className)} aria-hidden>
      <Icon className="size-[18px]" />
    </span>
  );
}

/** A customer's rhythm, worked out once per row (list, due lane, panel's customer picker). */
export type Rhythm = { dates: string[]; cad: Cadence | null; lastAt: string | null };

export const rhythmOf = (dates: string[] | undefined): Rhythm => {
  const d = dates ?? [];
  return { dates: d, cad: cadence(d), lastAt: d[0] ?? null };
};

/** "כל ~14 ימים, צפוי בעוד 3 ימים" — the strip's caption and its accessible name. */
export function rhythmText(r: Rhythm): string {
  if (!r.dates.length) return 'עוד לא נשלחה סחורה';
  if (!r.cad || !r.lastAt) return 'משלוח אחד, עוד אין קצב';
  return `כל ~${daysText(Math.max(1, Math.round(r.cad.everyDays)))}, ${dueText(r.cad, r.lastAt)}`;
}

/**
 * The last 90 days of shipments on one line, read right to left like the page: dots are shipment
 * days, the dashed line is today, the dashed ring (on a soft band) is when the next order is
 * expected at this customer's own pace. Amber once that day has passed.
 */
export function RhythmStrip({ rhythm, fresh }: { rhythm: Rhythm; fresh?: boolean }) {
  const m = stripMarks(rhythm.dates, rhythm.cad);
  const due = dueOf(rhythm.cad);
  const overdue = due === 'late' || due === 'lapsed';
  const pct = (x: number) => `${(x * 100).toFixed(2)}%`;
  const text = rhythmText(rhythm);
  return (
    <div className="min-w-0" data-testid="rhythm">
      <div className="relative h-7" role="img" aria-label={`קצב משלוחים: ${text}`}>
        <span className="absolute inset-x-0 top-1/2 h-px bg-line" />
        {m.band && (
          <span
            className={cx('absolute inset-y-1 rounded-s', overdue ? 'bg-signal/15' : 'bg-bag/10')}
            style={{ left: pct(m.band[0]), width: pct(m.band[1] - m.band[0]) }}
          />
        )}
        <span className="absolute inset-y-0 border-s border-dashed border-ink-3" style={{ left: pct(m.today) }} />
        {m.dots.map((d) => (
          <span
            key={d.x}
            className={cx('absolute top-1/2 size-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-bag', d.today && fresh && 'rhythm-land')}
            style={{ left: pct(d.x) }}
          />
        ))}
        {m.next !== null && (
          <span
            className={cx(
              'absolute top-1/2 size-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-[1.5px] border-dashed',
              overdue ? 'border-signal' : 'border-bag',
            )}
            style={{ left: pct(m.next) }}
          />
        )}
      </div>
      <div className="flex justify-between gap-2 text-[12.5px] leading-tight text-ink-3" aria-hidden>
        <span className="shrink-0">90 יום</span>
        <span className={cx('truncate', overdue ? 'font-medium text-signal' : 'text-ink-2')}>{text}</span>
      </div>
    </div>
  );
}

/**
 * "מי צריך משלוח עכשיו": customers who are late, or due within a week, at their own pace — the
 * most urgent first. Lapsed customers (gone quiet for over twice their gap) come last.
 */
export function DueLane({
  customers,
  rhythms,
  onShip,
  max = 6,
}: {
  customers: readonly Customer[];
  rhythms: ReadonlyMap<string, Rhythm>;
  onShip: (c: Customer) => void;
  max?: number;
}) {
  const due = customers
    .filter((c) => c.is_active)
    .map((c) => ({ c, r: rhythms.get(c.id) }))
    .filter((x): x is { c: Customer; r: Rhythm & { cad: Cadence; lastAt: string } } => Boolean(x.r?.cad && x.r.lastAt && dueOf(x.r.cad)))
    .sort((a, b) => dueRank(a.r.cad) - dueRank(b.r.cad));
  if (!due.length) return null;
  return (
    <section aria-labelledby="due-title" className="mb-8">
      <h2 id="due-title" className="text-title-s font-semibold">
        מי צריך משלוח עכשיו
      </h2>
      <p className="mt-0.5 mb-3 text-[13.5px] text-ink-2 max-sm:hidden">לפי קצב ההזמנות של כל לקוח: מי שאיחר, ומי שצפוי להזמין בשבוע הקרוב.</p>
      <ul
        className={cx(
          'grid grid-cols-[repeat(auto-fill,minmax(230px,1fr))] gap-3',
          'max-sm:-mx-4 max-sm:mt-3 max-sm:flex max-sm:snap-x max-sm:snap-mandatory max-sm:overflow-x-auto max-sm:px-4 max-sm:pb-1',
        )}
      >
        {due.slice(0, max).map(({ c, r }) => {
          const d = dueOf(r.cad)!;
          const amber = d !== 'soon';
          return (
            <li
              key={c.id}
              className={cx(
                'relative grid gap-2.5 rounded-m border bg-paper px-4 py-3.5 max-sm:w-[78%] max-sm:shrink-0 max-sm:snap-start',
                amber ? 'border-signal/50' : 'border-line',
              )}
            >
              <span className={cx('absolute inset-y-3 -start-px w-[3px] rounded-full', amber ? 'bg-signal' : 'bg-bag')} aria-hidden />
              <div className={cx('text-[13px] font-medium', amber ? 'text-signal' : 'text-bag')}>{dueText(r.cad, r.lastAt)}</div>
              <div>
                <div className="text-[15.5px] leading-snug font-semibold">{c.name}</div>
                <div className="text-[13px] text-ink-2">
                  משלוח אחרון {fmtAgo(r.lastAt)} <span className="tnum text-ink-3">({fmtDate(r.lastAt)})</span>
                </div>
              </div>
              <Button
                size="s"
                variant="primary"
                className="justify-self-start"
                icon={<Truck className="size-4" />}
                aria-label={`הכן משלוח ל${c.name}`}
                onClick={() => onShip(c)}
              >
                הכן משלוח
              </Button>
            </li>
          );
        })}
      </ul>
      {due.length > max && <p className="mt-2 text-[13px] text-ink-2">ועוד {due.length - max} ברשימה למטה.</p>}
    </section>
  );
}
