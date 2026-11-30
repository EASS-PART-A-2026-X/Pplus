import { ArrowDownToLine, ArrowUpFromLine } from 'lucide-react';
import { Link } from 'react-router';
import { BidiText } from '@/components/bidi';
import { cx } from '@/lib/cx';
import { dayStart } from '@/lib/dates';
import { fmtDate, fmtNum } from '@/lib/format';

const r3 = (v: number) => Math.round(v * 1000) / 1000;

/**
 * The stock card read as one sum: opening + in − out = closing. The question on this screen is
 * "why is the number what it is", so the answer sits above the table instead of in its footer.
 * Quantities arrive in base units; `factor` turns them into the card's display unit.
 */
export function BalanceEquation({
  itemId,
  itemName,
  unit,
  factor,
  from,
  to,
  opening,
  inQty,
  outQty,
  closing,
  complete,
}: {
  itemId: string;
  itemName: string;
  unit: string;
  factor: number;
  from: string;
  to: string;
  opening: number;
  inQty: number;
  outQty: number;
  closing: number;
  complete: boolean;
}) {
  const show = (v: number) => fmtNum(r3(v / factor));
  const cell = 'flex min-w-0 flex-col gap-1 px-4 py-3';
  const caption = 'text-[12.5px] text-ink-2';
  const figure = 'flex items-baseline gap-1.5 text-[22px] leading-none font-semibold text-ink';
  const op = 'text-[18px] font-normal text-ink-3';
  return (
    <section aria-labelledby="mv-eq-title" data-testid="balance-equation" className="mb-4 overflow-hidden rounded-m border border-line bg-paper">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 border-b border-line px-4 py-2.5">
        <h2 id="mv-eq-title" className="min-w-0 truncate text-[15px] font-semibold text-ink">
          <Link to={`/items/${itemId}`} className="hover:text-bag hover:underline">
            <BidiText text={itemName.split(',')[0]!} />
          </Link>
        </h2>
        <p className="text-[12.5px] text-ink-2">
          {from || to
            ? `${from ? fmtDate(dayStart(from)) : 'תחילת התנועות'} עד ${to ? fmtDate(dayStart(to)) : 'היום'}`
            : 'כל התנועות עד היום'}
        </p>
      </div>
      {complete ? (
        <dl className="grid grid-cols-2 sm:grid-cols-4 [&>div]:border-line max-sm:[&>div:nth-child(n+3)]:border-t sm:[&>div+div]:border-s max-sm:[&>div:nth-child(even)]:border-s">
          <div className={cell}>
            <dt className={caption}>יתרת פתיחה</dt>
            <dd className={figure}>
              <span className="ltr tnum">{show(opening)}</span>
            </dd>
          </div>
          <div className={cell}>
            <dt className={cx(caption, 'inline-flex items-center gap-1')}>
              <ArrowDownToLine className="size-3.5 text-bag" aria-hidden />
              נכנס
            </dt>
            <dd className={cx(figure, 'text-bag')}>
              <span className={op} aria-hidden>
                +
              </span>
              <span className="ltr tnum">{show(inQty)}</span>
            </dd>
          </div>
          <div className={cell}>
            <dt className={cx(caption, 'inline-flex items-center gap-1')}>
              <ArrowUpFromLine className="size-3.5" aria-hidden />
              יצא
            </dt>
            <dd className={figure}>
              <span className={op} aria-hidden>
                −
              </span>
              <span className="ltr tnum">{show(outQty)}</span>
            </dd>
          </div>
          <div className={cx(cell, 'bg-bag-tint')}>
            <dt className={cx(caption, 'text-ink')}>יתרת סגירה</dt>
            <dd className={cx(figure, 'text-[26px]')}>
              <span className={op} aria-hidden>
                =
              </span>
              <span className="ltr tnum" data-testid="eq-closing">
                {show(closing)}
              </span>
              <span className="text-[14px] font-normal text-ink-2">{unit}</span>
            </dd>
          </div>
        </dl>
      ) : (
        <p className="bg-signal-tint px-4 py-3 text-[13.5px] text-signal">
          יש יותר מדי תנועות כדי לחשב את היתרה. בחר טווח תאריכים קצר יותר.
        </p>
      )}
    </section>
  );
}
