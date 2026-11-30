import { Check, TriangleAlert } from 'lucide-react';
import type { BalanceCheck } from '@/api/client';
import { cx } from '@/lib/cx';
import { fmtDateTime, fmtNum, fmtWhen } from '@/lib/format';

/** How many checks the ledger tab lists before "show all": once a newer run passed, older ones rarely matter. */
export const LEDGER_RECENT = 5;

export const driftText = (n: number) => (n === 1 ? 'פער אחד' : `${fmtNum(n)} פערים`);

/** The newest check, whatever order the API lists them in. */
export const latestCheck = (checks: readonly BalanceCheck[] | undefined): BalanceCheck | undefined =>
  checks?.reduce<BalanceCheck | undefined>((a, c) => (!a || c.run_at > a.run_at ? c : a), undefined);

/** Newest first; `run_at` is ISO UTC, so string order is time order. */
export const newestFirst = (checks: readonly BalanceCheck[]): BalanceCheck[] =>
  [...checks].sort((a, b) => (a.run_at < b.run_at ? 1 : a.run_at > b.run_at ? -1 : 0));

/** The one answer the owner comes for: do the balances match, and as of when. */
export function LedgerVerdict({ check }: { check: BalanceCheck }) {
  const drift = check.drift_count > 0;
  const when = fmtWhen(check.run_at);
  const exact = fmtDateTime(check.run_at);
  return (
    <div
      role="status"
      className={cx(
        'flex items-start gap-3 rounded-m border-s-4 px-4 py-3.5',
        drift ? 'border-danger bg-danger-tint' : 'border-bag bg-bag-tint',
      )}
    >
      {drift ? (
        <TriangleAlert className="mt-0.5 size-5 shrink-0 text-danger" aria-hidden />
      ) : (
        <Check className="mt-0.5 size-5 shrink-0 text-bag" aria-hidden />
      )}
      <div className="min-w-0">
        <div className={cx('text-[16px] font-semibold', drift ? 'text-danger' : 'text-ink')}>
          {drift ? `נמצאו ${driftText(check.drift_count)} בבדיקה האחרונה` : 'היתרות תואמות את התנועות'}
        </div>
        <div className="text-[13px] text-ink-2">
          נבדק <span className="tnum">{when}</span>
          {when !== exact && <span className="text-ink-3"> ({exact})</span>}
          {drift && '. הפירוט ברשימה למטה; הערך שחושב מהתנועות הוא הנכון.'}
        </div>
      </div>
    </div>
  );
}
