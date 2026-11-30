import { StickyNote } from 'lucide-react';
import type { PartnerNote } from '@/features/partners/notes';
import { fmtAgo } from '@/features/partners/stats';
import { fmtDate } from '@/lib/format';

/**
 * The newest shared note, above the figures, so "deliver on Sundays only" is read before preparing
 * a shipment instead of being buried in the timeline.
 */
export function LatestNote({ note, total, onShowAll }: { note: PartnerNote; total: number; onShowAll: () => void }) {
  return (
    <aside aria-label="הערה אחרונה" className="mb-4 flex items-start gap-3 rounded-m bg-signal-tint px-4 py-3 text-[14px]" data-latest-note="">
      <StickyNote className="mt-0.5 size-4 shrink-0 text-signal" aria-hidden />
      <div className="min-w-0 flex-1">
        <p className="line-clamp-3 whitespace-pre-wrap">{note.text}</p>
        <p className="mt-1 text-[12.5px] text-ink-2">
          <span title={fmtDate(note.at)}>{fmtAgo(note.at)}</span>
          {note.author && <>, {note.author}</>}
        </p>
      </div>
      {total > 1 && (
        <button type="button" onClick={onShowAll} className="shrink-0 text-[13px] font-medium text-bag hover:underline">
          כל ההערות ({total})
        </button>
      )}
    </aside>
  );
}
