import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, ShieldCheck, TriangleAlert } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { api, unwrap } from '@/api/client';
import { useAllItems, useBalanceChecks } from '@/api/hooks';
import { LEDGER_RECENT, LedgerVerdict, latestCheck, newestFirst } from '@/features/settings/ledger-verdict';
import { Button, EmptyState, Skeleton } from '@/components/ui';
import { cx } from '@/lib/cx';
import { fmtDateTime, fmtNum } from '@/lib/format';
import { errText, TabHeader } from './shared';

/* ── Rebuild-and-compare (02 §8): the ledger is the truth ──────────── */

export function LedgerTab() {
  const checks = useBalanceChecks();
  const items = useAllItems().data ?? [];
  const qc = useQueryClient();
  const health = useQuery({ queryKey: ['health'], queryFn: () => unwrap(api.GET('/api/v1/health')) });
  const [allChecks, setAllChecks] = useState(false);
  const last = latestCheck(checks.data);
  const sortedChecks = newestFirst(checks.data ?? []);
  const shownChecks = allChecks ? sortedChecks : sortedChecks.slice(0, LEDGER_RECENT);
  const run = useMutation({
    mutationFn: () => unwrap(api.POST('/api/v1/admin/ledger/rebuild')),
    onSuccess: (r) => {
      qc.invalidateQueries({ queryKey: ['ledger-checks'] });
      const n = (r as { drift_count: number }).drift_count;
      if (n) toast.error(`נמצאו ${n} פערים בין היתרות לתנועות`);
      else toast.success('היתרות תואמות את התנועות במלואן');
    },
    onError: (e) => toast.error(errText(e, 'הבדיקה נכשלה.')),
  });
  const name = (id: string) => items.find((i) => i.id === id)?.name_he.split(',')[0] ?? id.slice(0, 8);
  return (
    <div id="ledger" className="space-y-5">
      <TabHeader
        title="בדיקת יתרות מול התנועות"
        text="מחשב מחדש כל יתרה מכל התנועות שנרשמו ומשווה ליתרה השמורה. הבדיקה רק קוראת ולא משנה דבר; אם יש פער, הערך שחושב מהתנועות הוא הנכון."
        aside={
          <Button variant="primary" icon={<ShieldCheck className="size-4" />} loading={run.isPending} onClick={() => run.mutate()}>
            הרץ בדיקה
          </Button>
        }
      />
      {last && <LedgerVerdict check={last} />}
      {checks.isLoading ? (
        <Skeleton className="h-32" />
      ) : !checks.data?.length ? (
        <EmptyState
          text={
            <>
              <span className="block font-medium text-ink">עוד לא הורצה בדיקה.</span>
              <span className="mt-1 block text-[13.5px]">כדאי להריץ אחרי ייבוא נתונים, או כשיתרה נראית לא נכונה. ״הרץ בדיקה״ למעלה, וזה לוקח כמה שניות.</span>
            </>
          }
        />
      ) : (
        <>
        <h3 className="text-[14px] font-semibold">בדיקות קודמות</h3>
        <ol className="divide-y divide-line rounded-m border border-line">
          {shownChecks.map((c) => (
            <li key={c.id} className="px-4 py-3">
              <div className="flex items-center gap-3">
                {c.drift_count ? (
                  <TriangleAlert className="size-4 text-danger" aria-hidden />
                ) : (
                  <Check className="size-4 text-bag" aria-hidden />
                )}
                <span className="tnum text-[14px]">{fmtDateTime(c.run_at)}</span>
                <span className={cx('text-[14px]', c.drift_count ? 'font-medium text-danger' : 'text-ink-2')}>
                  {c.drift_count ? `${c.drift_count} פערים` : 'תואם'}
                </span>
              </div>
              {c.drift.length > 0 && (
                <table className="dt dense mt-2">
                  <thead>
                    <tr>
                      <th scope="col">מוצר</th>
                      <th scope="col" className="num">
                        לפי התנועות (נכון)
                      </th>
                      <th scope="col" className="num">
                        יתרה שמורה
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {c.drift.map((d, i) => (
                      <tr key={i}>
                        <td>{name(d.item_id)}</td>
                        <td className="num font-medium">{fmtNum(d.ledger_on_hand)}</td>
                        <td className="num text-danger">{fmtNum(d.balance_on_hand)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </li>
          ))}
        </ol>
        </>
      )}
      {!allChecks && sortedChecks.length > LEDGER_RECENT && (
        <Button size="s" variant="quiet" onClick={() => setAllChecks(true)}>
          הצג את כל {fmtNum(sortedChecks.length)} הבדיקות
        </Button>
      )}
      <p className="text-[12.5px] text-ink-3">
        שרת:{' '}
        {health.data ? (
          <>
            פעיל, גרסה <bdi dir="ltr">{(health.data as { version: string }).version}</bdi>
          </>
        ) : (
          '…'
        )}
      </p>
    </div>
  );
}
