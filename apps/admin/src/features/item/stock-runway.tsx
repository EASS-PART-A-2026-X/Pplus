import { ArrowDownToLine } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { Button, Skeleton } from '@/components/ui';
import { cx } from '@/lib/cx';
import { fmtDate, fmtNum, fmtNum1 } from '@/lib/format';

const DAY_MS = 86_400_000;
/** Past this many days the runway is "long enough"; the bar stops growing. */
const HORIZON_MAX = 120;

type Tone = 'danger' | 'signal' | 'bag';
const FILL: Record<Tone, string> = { danger: 'bg-danger', signal: 'bg-signal', bag: 'bg-bag' };
const TEXT: Record<Tone, string> = { danger: 'text-danger', signal: 'text-signal', bag: 'text-ink-2' };

/**
 * Days of cover, as one cell of the item's stock card: how long the available stock lasts at the
 * last 30 days' pace, a bar to that day, and the last day to order so a delivery (lead time) lands
 * before it runs out. Quantities arrive in the base unit; `factor` / `unitLabel` are the unit the
 * card is showing. When that day is close or past, the receipt button sits in the cell.
 */
export function StockRunway({
  availableBase,
  dailyBase,
  leadDays,
  unitLabel,
  factor,
  onReceipt,
  className,
}: {
  availableBase: number;
  /** Shipped per day over the last 30 days, base unit; null while loading. */
  dailyBase: number | null;
  leadDays: number;
  /** Plural short unit ("קר׳"). */
  unitLabel: string;
  /** Base units per shown unit. */
  factor: number;
  onReceipt: () => void;
  className?: string;
}) {
  // The bar grows in once on mount so the eye lands on it; reduced motion skips the transition.
  const [grown, setGrown] = useState(false);
  useEffect(() => {
    const t = window.requestAnimationFrame(() => setGrown(true));
    return () => window.cancelAnimationFrame(t);
  }, []);

  const shell = (attrs: Record<string, string | undefined>, children: ReactNode) => (
    <section aria-label="כמה זמן המלאי יחזיק" data-kpi="cover" className={cx('flex flex-col gap-2 px-5 py-4', className)} {...attrs}>
      {children}
    </section>
  );
  const figure = (text: string, tone: string) => (
    <span className={cx('tnum text-[26px] leading-none font-semibold', tone)}>
      {text}
      <span className="ms-1.5 text-[14px] font-normal text-ink-2">ימים</span>
    </span>
  );

  if (dailyBase === null)
    return shell({ 'data-runway': 'loading' }, <>
      <Skeleton className="h-[26px] w-28" />
      <Skeleton className="mt-2 h-2" />
    </>);

  const pace = `${fmtNum1(dailyBase / factor)} ${unitLabel} ליום`;

  if (dailyBase <= 0)
    return shell(
      { 'data-runway': 'idle' },
      <>
        <span className="text-[14px] font-medium text-ink">אין צפי לסיום המלאי</span>
        <span className="text-[13px] text-ink-2">אין יציאות ב-30 יום, אז אין קצב לחשב לפיו</span>
      </>,
    );

  const today = Date.now();
  const days = Math.max(0, availableBase / dailyBase);
  const slack = days - leadDays; // days left to place the order
  const out = new Date(today + days * DAY_MS);
  const orderBy = new Date(today + Math.max(0, slack) * DAY_MS);
  const empty = availableBase <= 0;
  const short = leadDays > 0 && slack < 0;
  const tone: Tone = empty || slack <= 0 ? 'danger' : slack <= 7 ? 'signal' : 'bag';
  const urgent = tone !== 'bag';
  const capped = days > HORIZON_MAX;

  const horizon = Math.min(HORIZON_MAX, Math.max(days, leadDays, 14) * 1.15);
  const pct = (d: number) => `${Math.min(100, (d / horizon) * 100)}%`;
  const marker = leadDays > 0 && slack > 0 && !capped;

  // One short line under the bar: what to do, and by when.
  let todo: ReactNode;
  if (empty) todo = 'המלאי אזל. כל הזמנה חדשה תחכה לקבלה.';
  else if (short) todo = `הזמן היום: פחות מזמן האספקה (${fmtNum(leadDays)} ימים)`;
  else if (slack <= 0) todo = 'הזמן מהספק היום';
  else if (capped) todo = 'אין צורך להזמין בקרוב';
  else if (leadDays > 0)
    todo = (
      <span className="inline-flex items-center gap-1.5">
        <span className="h-3 w-0.5 rounded-full bg-ink" aria-hidden />
        הזמן מהספק עד <span className="tnum">{fmtDate(orderBy)}</span>
      </span>
    );

  return shell(
    { 'data-runway': tone, 'data-short': short ? 'true' : undefined },
    <>
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <span className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
          {figure(days > 365 ? '365+' : fmtNum(Math.round(days)), tone === 'bag' ? 'text-ink' : TEXT[tone])}
          <span className="text-[13px] text-ink-2">{empty ? `ביקוש ${pace}` : `מספיק לפי ${pace}`}</span>
        </span>
        {urgent && (
          <Button size="s" icon={<ArrowDownToLine className="size-4" />} onClick={onReceipt}>
            פתח קבלה
          </Button>
        )}
      </div>
      {!empty && (
        <div className="relative mt-1 h-2 rounded-full bg-mist" aria-hidden>
          <div
            className={cx(
              'absolute inset-y-0 start-0 rounded-full motion-safe:transition-[width] motion-safe:duration-700 motion-safe:ease-out',
              FILL[tone],
            )}
            style={{ width: grown ? pct(days) : '0%' }}
          />
          {marker && (
            <span className="absolute -top-1 -bottom-1 w-0.5 rounded-full bg-ink" style={{ insetInlineStart: pct(slack) }} />
          )}
        </div>
      )}
      <p className={cx('flex flex-wrap justify-between gap-x-4 gap-y-1 text-[12.5px]', urgent && 'font-medium')}>
        {todo && <span className={TEXT[tone]}>{todo}</span>}
        {!empty && !capped && (
          <span className="text-ink-2">
            נגמר בערך ב-<span className="tnum">{fmtDate(out)}</span>
          </span>
        )}
      </p>
    </>,
  );
}
