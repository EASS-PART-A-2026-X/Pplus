import { Chip } from '@/components/ui';
import { fmtNum } from '@/lib/format';

/**
 * Counts by urgency beside "דורש טיפול", so the size of the morning is readable before a single
 * row is. Zero counts are left out; with nothing to do there is no tally at all.
 */
export function QueueTally({ out, low, drafts, soon }: { out: number; low: number; drafts: number; soon: number }) {
  const parts = [
    out > 0 && (
      <Chip key="out" tone="danger">
        <span className="tnum">{fmtNum(out)}</span> אזלו
      </Chip>
    ),
    low > 0 && (
      <Chip key="low" tone="signal">
        <span className="tnum">{fmtNum(low)}</span> נמוכים
      </Chip>
    ),
    soon > 0 && (
      <Chip key="soon" tone="signal">
        <span className="tnum">{fmtNum(soon)}</span> ייגמרו השבוע
      </Chip>
    ),
    drafts > 0 && (
      <Chip key="drafts" tone="draft">
        <span className="tnum">{fmtNum(drafts)}</span> {drafts === 1 ? 'טיוטה' : 'טיוטות'}
      </Chip>
    ),
  ].filter(Boolean);
  if (!parts.length) return null;
  return (
    <span className="inline-flex flex-wrap justify-end gap-1.5" data-testid="queue-tally">
      {parts}
    </span>
  );
}
