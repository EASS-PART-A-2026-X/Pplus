import type { DocKind } from '@/api/client';
import { dayKey, fmtDate, fmtNum, fmtWeekday } from '@/lib/format';
import { DOC_KIND } from '@/lib/labels';

const DAY = 86_400_000;

/** Whole calendar days (Israel time) from `iso` to `now`; negative for a future date. */
function daysBetween(iso: string, now: Date): number {
  return Math.round((Date.parse(dayKey(now)) - Date.parse(dayKey(iso))) / DAY);
}

const ago = (n: number, one: string, two: string, many: string) => (n === 1 ? `לפני ${one}` : n === 2 ? `לפני ${two}` : `לפני ${fmtNum(n)} ${many}`);

/**
 * How long ago a document date was, in the words the owner uses: "היום", "אתמול", the weekday for the
 * last week ("the delivery from Tuesday"), then weeks, months and years. It is the second line under the
 * full date, so the date column always reads the same way.
 */
export function dayAge(iso: string, now = new Date()): string {
  const days = daysBetween(iso, now);
  if (days === 0) return 'היום';
  if (days === 1) return 'אתמול';
  if (days === -1) return 'מחר';
  if (days < 0) return `בעוד ${fmtNum(-days)} ימים`;
  if (days < 7) return fmtWeekday(new Date(iso));
  if (days < 30) return ago(Math.floor(days / 7), 'שבוע', 'שבועיים', 'שבועות');
  if (days < 365) return ago(Math.floor(days / 30), 'חודש', 'חודשיים', 'חודשים');
  return ago(Math.floor(days / 365), 'שנה', 'שנתיים', 'שנים');
}

/**
 * The date column: the full date on top (one format for every row, so the column scans and sorts by eye)
 * and how long ago under it. A draft whose date is more than a day old has its age in amber: stock that
 * should have moved and has not.
 */
export function DocDate({ iso, stale = false }: { iso: string; stale?: boolean }) {
  return (
    <time dateTime={iso} className="block leading-tight">
      <span className="block tnum text-ink">{fmtDate(iso)}</span>
      <span className={`mt-0.5 block text-[12.5px] ${stale ? 'font-medium text-signal' : 'text-ink-3'}`}>{dayAge(iso)}</span>
    </time>
  );
}

/**
 * The supplier or customer name in a row narrows the list to that partner, instead of opening the filter
 * popover and finding them in a select. It stops the click so the row does not open the document.
 */
export function PartnerFilterButton({ name, kind, onPick }: { name: string; kind: DocKind; onPick: () => void }) {
  return (
    <button
      type="button"
      title={`הצג רק ${DOC_KIND[kind].many} של ${name}`}
      onClick={(e) => {
        e.stopPropagation();
        onPick();
      }}
      onDoubleClick={(e) => e.stopPropagation()}
      className="-mx-1 rounded-s px-1 text-start underline decoration-line-strong decoration-dotted underline-offset-4 transition-colors hover:text-bag hover:decoration-bag"
    >
      {name}
    </button>
  );
}
