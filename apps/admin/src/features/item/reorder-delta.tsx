import { cx } from '@/lib/cx';
import { fmtNum } from '@/lib/format';

/**
 * How far the suggested reorder point is from the one in use, and what that means, so the owner
 * can tell whether applying the suggestion matters.
 */
export function ReorderDelta({ current, suggested, unitLabel }: { current: number; suggested: number; unitLabel: string }) {
  const diff = Math.round((suggested - current) * 10) / 10;
  if (!Number.isFinite(diff)) return null;
  return (
    <p className="mt-2 text-[13px] text-ink-2" data-reorder-delta="">
      {diff === 0 ? (
        <>הנקודה הנוכחית כבר תואמת להצעה.</>
      ) : (
        <>
          הנוכחית: <span className="tnum font-medium text-ink">{fmtNum(current)}</span> {unitLabel}. ההצעה{' '}
          <span className={cx('font-medium', diff > 0 ? 'text-signal' : 'text-ink')}>
            {diff > 0 ? 'גבוהה' : 'נמוכה'} ב-<span className="tnum">{fmtNum(Math.abs(diff))}</span>
          </span>
          {diff > 0 ? ', כלומר הנקודה הנוכחית עלולה להתריע מאוחר מדי.' : ', כלומר אפשר להחזיק פחות מלאי.'}
        </>
      )}
    </p>
  );
}
