import { useMemo, useState } from 'react';
import { Link } from 'react-router';
import type { Item } from '@/api/client';
import { Button, Skeleton } from '@/components/ui';
import { cx } from '@/lib/cx';
import { fmtQty } from '@/lib/format';
import { stockState, type StockState } from '@/lib/stock';
import type { ItemFlow } from './stats';

/** "6 קרטונים · 25 גלילים · ועוד 1" — quantities per unit as entered; units never mix. */
export function unitTotalsText(totals: readonly (readonly [string, string])[], max = 2): string | null {
  if (!totals.length) return null;
  const shown = totals.slice(0, max).map(([u, q]) => fmtQty(q, u));
  return shown.join(' · ') + (totals.length > max ? ` · ועוד ${totals.length - max}` : '');
}

const RANK: Record<StockState, number> = { out: 0, low: 1, ok: 2 };

/**
 * What a customer takes, or what a supplier delivers, in the window: the first few, the rest behind
 * "הצג עוד N". With `restockFirst` (suppliers) products that ran out or are below the reorder
 * point lead, since those are what the owner orders next. A product that is out or low says so
 * on its row, so the list answers "can I ship it / do I need it" without opening the product.
 */
export function PartnerProducts({
  title,
  windowDays,
  flows,
  items,
  loading,
  countText,
  empty,
  restockFirst = false,
  initial = 5,
}: {
  title: string;
  windowDays: number;
  flows: readonly ItemFlow[];
  items: readonly Item[] | undefined;
  loading: boolean;
  countText: (n: number) => string;
  empty: string;
  restockFirst?: boolean;
  initial?: number;
}) {
  const [all, setAll] = useState(false);
  const byId = useMemo(() => new Map((items ?? []).map((it) => [it.id, it] as const)), [items]);
  const rows = useMemo(() => {
    const r = flows.map((f, i) => {
      const it = byId.get(f.item_id);
      return { f, it, state: it ? stockState(it) : ('ok' as StockState), i };
    });
    return restockFirst ? r.sort((a, b) => RANK[a.state] - RANK[b.state] || a.i - b.i) : r;
  }, [flows, byId, restockFirst]);
  const shown = all ? rows : rows.slice(0, initial);

  return (
    <section aria-labelledby="sec-items">
      <h2 id="sec-items" className="mb-2 text-title-s font-semibold">
        {title}{' '}
        <span className="text-[13px] font-normal text-ink-3">
          ({rows.length > initial ? `${rows.length} · ` : ''}
          {windowDays} יום)
        </span>
      </h2>
      {loading ? (
        <Skeleton className="h-24" />
      ) : !rows.length ? (
        <p className="text-[14px] text-ink-2">{empty}</p>
      ) : (
        <>
          <ul className="divide-y divide-line border-y border-line text-[14px]">
            {shown.map(({ f, it, state }) => (
              <li key={f.item_id} className="py-2">
                <div className="flex items-baseline justify-between gap-3">
                  <Link to={`/items/${f.item_id}`} className="min-w-0 font-medium hover:underline">
                    {it?.name_he ?? 'מוצר לא פעיל'}
                  </Link>
                  {/* Only a problem is flagged (same words as the reorder callout); stock that is fine stays quiet. */}
                  {it && it.is_active && state !== 'ok' && (
                    <span className={cx('tnum shrink-0 text-[12.5px] whitespace-nowrap', state === 'out' ? 'font-medium text-danger' : 'text-signal')}>
                      {state === 'out' ? 'אזל' : `נותרו ${fmtQty(it.stat.available_display, it.stat.display_uom_code || it.display_uom_code)}`}
                    </span>
                  )}
                </div>
                <div className="tnum text-[13px] text-ink-2">
                  {unitTotalsText([...f.byUnit], 3)} · {countText(f.docs)}
                </div>
              </li>
            ))}
          </ul>
          {rows.length > initial && (
            <div className="mt-1">
              <Button variant="quiet" size="s" aria-expanded={all} onClick={() => setAll((x) => !x)}>
                {all ? 'הצג פחות' : `הצג עוד ${rows.length - initial}`}
              </Button>
            </div>
          )}
        </>
      )}
    </section>
  );
}
