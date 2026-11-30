import { Clock } from 'lucide-react';
import { Link } from 'react-router';
import type { DocKind, DocSummary } from '@/api/client';
import { Button } from '@/components/ui';
import { fmtDate, fmtNum } from '@/lib/format';

const DAY = 86_400_000;

/** Drafts whose document date is more than a day old: stock that should have moved and has not. */
export function staleDrafts(rows: readonly DocSummary[], now = Date.now()): DocSummary[] {
  return rows
    .filter((d) => d.status === 'draft' && now - new Date(d.occurred_at).getTime() > DAY)
    .sort((a, b) => a.occurred_at.localeCompare(b.occurred_at));
}

const STALE_TEXT: Record<DocKind, (n: number) => string> = {
  receipt: (n) => (n === 1 ? 'קבלה אחת מחכה לרישום יותר מיום.' : `${fmtNum(n)} קבלות מחכות לרישום יותר מיום.`),
  shipment: (n) => (n === 1 ? 'משלוח אחד מחכה לרישום יותר מיום.' : `${fmtNum(n)} משלוחים מחכים לרישום יותר מיום.`),
  adjustment: (n) => (n === 1 ? 'התאמה אחת מחכה לרישום יותר מיום.' : `${fmtNum(n)} התאמות מחכות לרישום יותר מיום.`),
  transfer: (n) => (n === 1 ? 'העברה אחת מחכה לרישום יותר מיום.' : `${fmtNum(n)} העברות מחכות לרישום יותר מיום.`),
};

/**
 * One amber line above the table when drafts have been sitting for more than a day, with the oldest one a
 * tap away. A draft does not touch stock, so a forgotten one means the numbers on every other screen are wrong.
 */
export function StaleDraftsNotice({
  kind,
  rows,
  showingDrafts,
  onShowDrafts,
}: {
  kind: DocKind;
  rows: readonly DocSummary[];
  showingDrafts: boolean;
  onShowDrafts: () => void;
}) {
  const stale = staleDrafts(rows);
  const oldest = stale[0];
  if (!oldest) return null;
  return (
    <div
      role="status"
      data-testid="stale-drafts"
      className="mb-3 flex flex-wrap items-center gap-x-4 gap-y-2 rounded-m border-s-[3px] border-signal bg-signal-tint px-4 py-2.5 text-[14px] text-ink"
    >
      <Clock className="size-[18px] shrink-0 text-signal" aria-hidden />
      <p className="min-w-0 flex-1">
        <span className="font-medium">{STALE_TEXT[kind](stale.length)}</span>{' '}
        <span className="text-ink-2">המלאי לא משתנה עד שהן נרשמות. הוותיקה מ־<span className="tnum">{fmtDate(oldest.occurred_at)}</span>.</span>
      </p>
      <div className="flex gap-2">
        {!showingDrafts && stale.length > 1 && (
          <Button size="s" variant="quiet" onClick={onShowDrafts}>
            הצג טיוטות
          </Button>
        )}
        <Link
          to={`/documents/${oldest.id}`}
          className="inline-flex h-8 items-center rounded-s border border-control bg-paper px-3 text-[13px] font-medium text-ink transition-colors hover:bg-mist pointer-coarse:h-11"
        >
          המשך את הוותיקה
        </Link>
      </div>
    </div>
  );
}
