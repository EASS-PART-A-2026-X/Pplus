import { addDays, dayStart, todayKey } from '@/lib/dates';
import { fmtWeekday } from '@/lib/format';

export type DayHeading = {
  /** "27.11" (the year only when it is not this year's). */
  date: string;
  /** "היום" / "אתמול" / "יום שישי". */
  name: string;
};

/**
 * The heading of one day in the ledger. The ledger is read by day ("what happened on Thursday"),
 * so the date is said once per day instead of on every row.
 */
export function dayHeading(ymd: string, today = todayKey()): DayHeading {
  const [y, m, d] = ymd.split('-').map(Number) as [number, number, number];
  const date = y === Number(today.slice(0, 4)) ? `${d}.${m}` : `${d}.${m}.${y}`;
  const name = ymd === today ? 'היום' : ymd === addDays(today, -1) ? 'אתמול' : fmtWeekday(dayStart(ymd));
  return { date, name };
}
