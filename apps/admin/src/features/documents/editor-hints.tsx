import { CalendarClock, Check, CopyCheck } from 'lucide-react';
import { Link } from 'react-router';
import type { DocKind } from '@/api/client';
import { useDocList } from './shared';
import { cx } from '@/lib/cx';
import { fmtDate, fmtNum, linesText, num, unitName } from '@/lib/format';
import { DOC_KIND } from '@/lib/labels';

/*
 * Small notes around the document editor's form: what is still missing before posting, a reused
 * delivery-note number, a back-dated draft and the lines' totals. Each says one thing next to the
 * field it is about, so the person sees it before pressing post rather than in an error toast.
 */

/** The side panel's checks say what is done; the strip says what is left, as a fix. */
const FIX: Record<string, string> = {
  'נבחר ספק': 'בחר ספק',
  'נבחר לקוח': 'בחר לקוח',
  'נבחרה סיבה': 'בחר סיבה',
  'נבחרו מקור ויעד שונים': 'בחר מקור ויעד שונים',
  'לכל שורה מוצר וכמות': 'השלם מוצר וכמות בכל שורה',
  'אין יתרה שלילית': 'תקן שורה שתגרום ליתרה שלילית',
  'המשאיות בתוך המשקל והמקום': 'פנה מקום או משקל במשאית',
  'ההפרש מהצפוי אושר': 'אשר את ההפרש מהכמות הצפויה',
};

/**
 * Below xl the "לפני הרישום" checklist (side panel) is hidden, so the post button is the first place
 * a missing field shows up — as a toast. This strip sits beside the button: one tick per check and the
 * next thing to fix; tapping it marks the fields that need attention.
 */
export function ReadinessStrip({ checks, onShow }: { checks: [string, boolean][]; onShow: () => void }) {
  const done = checks.filter(([, ok]) => ok).length;
  const next = checks.find(([, ok]) => !ok);
  const ticks = (
    <span className="flex shrink-0 gap-1" aria-hidden>
      {checks.map(([label, ok]) => (
        <span
          key={label}
          className={cx('h-1.5 w-4 rounded-full motion-safe:transition-colors motion-safe:duration-150', ok ? 'bg-bag' : 'bg-line-strong')}
        />
      ))}
    </span>
  );
  return (
    <div className="flex min-w-0 items-center xl:hidden max-sm:order-first max-sm:basis-full" data-testid="readiness-strip">
      {next ? (
        <button
          type="button"
          onClick={onShow}
          className="flex min-h-10 min-w-0 items-center gap-2.5 rounded-s px-2 text-start text-[13.5px] text-ink hover:bg-mist"
        >
          {ticks}
          <span className="tnum shrink-0 text-ink-3">
            {done}/{checks.length}
          </span>
          <span className="truncate font-medium">{FIX[next[0]] ?? next[0]}</span>
          <span className="sr-only">. הצג מה חסר</span>
        </button>
      ) : (
        <span role="status" className="flex min-h-10 items-center gap-2.5 px-2 text-[13.5px] font-medium text-bag">
          {ticks}
          <Check className="size-4" aria-hidden />
          מוכן לרישום
        </span>
      )}
    </div>
  );
}

/**
 * The delivery-note (or customer order) number the person typed is already on another document of the
 * same partner. 02 §7.1 asks for exactly this warning; the list endpoint already filters by partner,
 * so it is one cached request per partner, not per keystroke.
 */
export function DuplicateRefNote({
  kind,
  partnerId,
  externalRef,
  selfId,
}: {
  kind: DocKind;
  partnerId: string;
  externalRef: string;
  selfId?: string;
}) {
  const ref = externalRef.trim();
  const on = (kind === 'receipt' || kind === 'shipment') && Boolean(partnerId);
  const list = useDocList({ kind, partner_id: partnerId, limit: 100 }, on);
  if (!on || !ref) return null;
  const hit = list.data?.pages
    .flatMap((p) => p.items)
    .find((d) => d.id !== selfId && d.status !== 'cancelled' && (d.external_ref ?? '').trim() === ref);
  if (!hit) return null;
  const what = kind === 'receipt' ? 'התעודה' : 'ההזמנה';
  const where = hit.status === 'posted' ? 'כבר נרשמה' : 'כבר נמצאת בטיוטה';
  return (
    <p role="alert" className="mt-1.5 flex items-start gap-1.5 text-[12.5px] font-medium text-signal" data-testid="duplicate-ref">
      <CopyCheck className="mt-px size-3.5 shrink-0" aria-hidden />
      <span>
        {what} <span className="ltr tnum">{ref}</span> {where} ב-<span className="tnum">{fmtDate(hit.occurred_at)}</span>{' '}
        <Link to={`/documents/${hit.id}`} className="underline hover:text-ink">
          ({hit.display_number ? <span className="ltr tnum">{hit.display_number}</span> : `טיוטת ${DOC_KIND[kind].one}`})
        </Link>
      </span>
    </p>
  );
}

/**
 * A draft keeps the date it was started on, so a receipt begun on Sunday and posted on Tuesday lands
 * on Sunday unless someone notices. Say it under the field, with a one-tap fix.
 */
export function DateNotToday({ date, today, onToday }: { date: string; today: string; onToday: () => void }) {
  if (!date || date === today) return null;
  return (
    <p className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[12.5px] text-signal" data-testid="date-not-today">
      <CalendarClock className="size-3.5 shrink-0" aria-hidden />
      <span>
        יירשם בתאריך <span className="tnum font-medium">{date.split('-').reverse().join('.')}</span>, לא היום.
      </span>
      <button type="button" onClick={onToday} className="rounded-s font-medium text-bag underline-offset-2 hover:underline">
        קבע להיום
      </button>
    </p>
  );
}

type TotalLine = { item_id: string | null; qty: string; uom_code: string };

/**
 * The count the person checks against the paper: lines and quantity per unit, right under the table.
 * The side panel has totals too, but only at xl and only while editing.
 */
export function LinesTotal({ lines }: { lines: TotalLine[] }) {
  const counted = lines.filter((l) => l.item_id && Math.abs(num(l.qty)) > 0);
  if (!counted.length) return null;
  const totals = new Map<string, number>();
  for (const l of counted) totals.set(l.uom_code, (totals.get(l.uom_code) ?? 0) + Math.abs(num(l.qty)));
  return (
    <div
      className="mt-2 flex flex-wrap items-baseline gap-x-5 gap-y-1 rounded-s bg-mist px-4 py-2.5 text-[14px]"
      data-testid="lines-total"
      aria-live="polite"
    >
      <span className="font-medium text-ink-2">סה״כ {linesText(counted.length)}</span>
      {[...totals].map(([code, q]) => (
        <span key={code} className="flex items-baseline gap-1.5">
          <span className="tnum text-[16px] font-semibold text-ink" dir="ltr">
            {fmtNum(Math.round(q * 100) / 100)}
          </span>
          <span className="text-ink-2">{unitName(code, q, true)}</span>
        </span>
      ))}
    </div>
  );
}
