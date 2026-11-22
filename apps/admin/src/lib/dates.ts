import { dayKey, fmtDate, fmtDay, fmtTime } from './format';

/*
 * Calendar days in Israel time, as `yyyy-mm-dd` strings (what <input type="date"> holds).
 * The ledger filters on instants; these turn a day into the instants that bound it, DST included.
 */

const TZ = 'Asia/Jerusalem';
const hourFmt = new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hour: '2-digit', hourCycle: 'h23' });

/** `yyyy-mm-dd` plus `n` calendar days (negative goes back). */
export function addDays(ymd: string, n: number): string {
  const t = new Date(`${ymd}T12:00:00Z`).getTime() + n * 86_400_000;
  return new Date(t).toISOString().slice(0, 10);
}

/** 00:00 of that day in Israel (UTC+3 in summer, +2 in winter). */
export function dayStart(ymd: string): Date {
  for (const off of ['+03:00', '+02:00']) {
    const t = new Date(`${ymd}T00:00:00${off}`);
    if (dayKey(t) === ymd && hourFmt.format(t) === '00') return t;
  }
  return new Date(`${ymd}T00:00:00+02:00`);
}

/** The last millisecond of that day in Israel. */
export const dayEnd = (ymd: string): Date => new Date(dayStart(addDays(ymd, 1)).getTime() - 1);

export const todayKey = () => dayKey(new Date());

export type DatePreset = { id: string; label: string; from: string; to: string };

/** Quick ranges for a date filter, ending today. */
export function datePresets(today = todayKey()): DatePreset[] {
  const monthStart = `${today.slice(0, 7)}-01`;
  const prevMonthEnd = addDays(monthStart, -1);
  return [
    { id: 'today', label: 'היום', from: today, to: today },
    { id: 'yesterday', label: 'אתמול', from: addDays(today, -1), to: addDays(today, -1) },
    { id: '7d', label: '7 ימים', from: addDays(today, -6), to: today },
    { id: '30d', label: '30 ימים', from: addDays(today, -29), to: today },
    { id: 'month', label: 'החודש', from: monthStart, to: today },
    { id: 'prev-month', label: 'החודש הקודם', from: `${prevMonthEnd.slice(0, 7)}-01`, to: prevMonthEnd },
  ];
}

/** "7 ימים" / "1.11.2026 – 5.11.2026" / "מ־1.11.2026" / "עד 5.11.2026". */
export function rangeLabel(from: string, to: string, today = todayKey()): string {
  const p = datePresets(today).find((x) => x.from === from && x.to === to);
  if (p) return p.label;
  const d = (ymd: string) => fmtDate(dayStart(ymd));
  if (from && to) return from === to ? d(from) : `${d(from)} – ${d(to)}`;
  if (from) return `מ־${d(from)}`;
  if (to) return `עד ${d(to)}`;
  return '';
}

/** "היום 09:10" / "אתמול 16:40" / "3.11 16:40". */
export function whenShort(at: number | Date, now = new Date()): string {
  const k = dayKey(at instanceof Date ? at : new Date(at));
  const today = dayKey(now);
  const day = k === today ? 'היום' : k === addDays(today, -1) ? 'אתמול' : fmtDay(new Date(at));
  return `${day} ${fmtTime(new Date(at))}`;
}
