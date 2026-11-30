import { ArrowDownToLine } from 'lucide-react';
import { Link } from 'react-router';
import type { Item, Supplier } from '@/api/client';
import { Button } from '@/components/ui';
import { cx } from '@/lib/cx';
import { fmtQty } from '@/lib/format';
import { stockState, type StockState } from '@/lib/stock';

export type RestockRow = { item: Item; state: Exclude<StockState, 'ok'> };

/** Products this supplier delivered in the window that are now out or below their reorder point; out first. */
export function restockRows(itemIds: readonly string[], items: readonly Item[] | undefined): RestockRow[] {
  const byId = new Map((items ?? []).map((it) => [it.id, it] as const));
  const out: RestockRow[] = [];
  for (const id of itemIds) {
    const it = byId.get(id);
    if (!it || !it.is_active) continue;
    const state = stockState(it);
    if (state !== 'ok') out.push({ item: it, state });
  }
  return out.sort((a, b) => (a.state === b.state ? a.item.name_he.localeCompare(b.item.name_he, 'he') : a.state === 'out' ? -1 : 1));
}

/**
 * What to order from this supplier now: their products that ran out or dropped below the reorder
 * point, with one link that opens a receipt from them with all of those already on it. This is
 * usually why the owner opened the supplier page in the first place.
 */
export function SupplierRestock({ supplierId, rows, max = 6 }: { supplierId: string; rows: readonly RestockRow[]; max?: number }) {
  if (!rows.length) return null;
  const ids = rows.map((r) => r.item.id).join(',');
  return (
    <section aria-labelledby="sec-restock" className="relative rounded-m border border-signal/50 bg-signal-tint/60 px-4 py-3.5" data-restock="">
      <span className="absolute inset-y-3 -start-px w-[3px] rounded-full bg-signal" aria-hidden />
      <h2 id="sec-restock" className="text-title-s font-semibold">
        להזמין שוב מהספק
      </h2>
      <p className="mt-0.5 text-[13px] text-ink-2">
        {rows.length === 1 ? 'מוצר אחד שהספק סיפק נגמר או ירד' : `${rows.length} מוצרים שהספק סיפק נגמרו או ירדו`} מתחת לנקודת ההזמנה.
      </p>
      <ul className="mt-2.5 divide-y divide-signal/20 text-[14px]">
        {rows.slice(0, max).map(({ item, state }) => (
          <li key={item.id} className="flex items-baseline justify-between gap-3 py-1.5">
            <Link to={`/items/${item.id}`} className="min-w-0 truncate font-medium hover:underline">
              {item.name_he}
            </Link>
            <span className={cx('tnum shrink-0 text-[13px]', state === 'out' ? 'font-medium text-danger' : 'text-signal')}>
              {state === 'out' ? 'אזל' : `נותרו ${fmtQty(item.stat.available_display, item.stat.display_uom_code || item.display_uom_code)}`}
            </span>
          </li>
        ))}
      </ul>
      {rows.length > max && <p className="mt-1 text-[13px] text-ink-2">ועוד {rows.length - max}.</p>}
      <Link
        to={`/receipts/new?partner=${supplierId}&items=${ids}`}
        className="mt-3 inline-flex h-8 items-center gap-1.5 rounded-s bg-bag px-3 text-[13.5px] font-medium text-on-accent transition-colors duration-150 hover:bg-bag-hover"
      >
        <ArrowDownToLine className="size-4" aria-hidden />
        {rows.length === 1 ? 'פתח קבלה למוצר' : `פתח קבלה ל-${Math.min(rows.length, 99)} המוצרים`}
      </Link>
    </section>
  );
}

/** Restock rows per supplier, from what each delivered in the window (`flowsByPartner`). */
export function restockBySupplier(
  flows: ReadonlyMap<string, readonly { item_id: string }[]>,
  items: readonly Item[] | undefined,
): Map<string, RestockRow[]> {
  const out = new Map<string, RestockRow[]>();
  if (!items) return out;
  for (const [sid, fl] of flows) {
    const rows = restockRows(fl.map((f) => f.item_id), items);
    if (rows.length) out.set(sid, rows);
  }
  return out;
}

/** "2 להזמין · 1 אזל" — short, for a table cell or a card's first line. */
export function restockText(rows: readonly RestockRow[]): string {
  const out = rows.filter((r) => r.state === 'out').length;
  const head = rows.length === 1 ? 'מוצר אחד להזמין' : `${rows.length} מוצרים להזמין`;
  return out ? `${head} · ${out === rows.length ? (out === 1 ? 'אזל' : 'כולם אזלו') : `${out} אזל${out === 1 ? '' : 'ו'}`}` : head;
}

export const restockHref = (supplierId: string, rows: readonly RestockRow[]) =>
  `/receipts/new?partner=${supplierId}&items=${rows.map((r) => r.item.id).join(',')}`;

/**
 * "ממי להזמין עכשיו": suppliers whose products ran out or dropped below the reorder point, one
 * card each with the receipt already filled — the suppliers list's answer to the customers'
 * "מי צריך משלוח עכשיו". Most products out first.
 */
export function RestockLane({
  suppliers,
  restock,
  onOpen,
  max = 6,
}: {
  suppliers: readonly Supplier[];
  restock: ReadonlyMap<string, readonly RestockRow[]>;
  onOpen: (href: string) => void;
  max?: number;
}) {
  const due = suppliers
    .filter((s) => s.is_active && restock.get(s.id)?.length)
    .map((s) => ({ s, rows: restock.get(s.id)! }))
    .sort(
      (a, b) =>
        b.rows.filter((r) => r.state === 'out').length - a.rows.filter((r) => r.state === 'out').length ||
        b.rows.length - a.rows.length ||
        a.s.name.localeCompare(b.s.name, 'he'),
    );
  if (!due.length) return null;
  return (
    <section aria-labelledby="restock-lane-title" className="mb-8">
      <h2 id="restock-lane-title" className="text-title-s font-semibold">
        ממי להזמין עכשיו
      </h2>
      <p className="mt-0.5 mb-3 text-[13.5px] text-ink-2 max-sm:hidden">ספקים שמוצרים שהם סיפקו נגמרו או ירדו מתחת לנקודת ההזמנה. הקבלה נפתחת עם המוצרים כבר בפנים.</p>
      <ul
        className={cx(
          'grid grid-cols-[repeat(auto-fill,minmax(250px,1fr))] gap-3',
          'max-sm:-mx-4 max-sm:mt-3 max-sm:flex max-sm:snap-x max-sm:snap-mandatory max-sm:overflow-x-auto max-sm:px-4 max-sm:pb-1',
        )}
      >
        {due.slice(0, max).map(({ s, rows }) => {
          const anyOut = rows.some((r) => r.state === 'out');
          return (
            <li
              key={s.id}
              className={cx(
                'relative grid content-start gap-2.5 rounded-m border border-signal/50 bg-paper px-4 py-3.5 max-sm:shrink-0 max-sm:snap-start',
                due.length > 1 ? 'max-sm:w-[82%]' : 'max-sm:w-full',
              )}
            >
              <span className="absolute inset-y-3 -start-px w-[3px] rounded-full bg-signal" aria-hidden />
              <div className={cx('text-[13px] font-medium', anyOut ? 'text-danger' : 'text-signal')}>{restockText(rows)}</div>
              <div>
                <Link to={`/suppliers/${s.id}`} className="text-[15.5px] leading-snug font-semibold hover:underline">
                  {s.name}
                </Link>
                <div className="text-[13px] text-ink-2">אספקה תוך {s.lead_time_days} ימים</div>
              </div>
              <ul className="space-y-0.5 text-[13px]">
                {rows.slice(0, 3).map(({ item, state }) => (
                  <li key={item.id} className="flex items-baseline justify-between gap-2">
                    <span className="min-w-0 truncate">{item.name_he}</span>
                    <span className={cx('tnum shrink-0', state === 'out' ? 'font-medium text-danger' : 'text-signal')}>
                      {state === 'out' ? 'אזל' : `נותרו ${fmtQty(item.stat.available_display, item.stat.display_uom_code || item.display_uom_code)}`}
                    </span>
                  </li>
                ))}
                {rows.length > 3 && <li className="text-ink-3">ועוד {rows.length - 3}</li>}
              </ul>
              <Button
                size="s"
                variant="primary"
                className="justify-self-start"
                icon={<ArrowDownToLine className="size-4" />}
                onClick={() => onOpen(restockHref(s.id, rows))}
              >
                {/* The visible words start the accessible name; the supplier is added for screen readers (WCAG 2.5.3). */}
                {rows.length === 1 ? 'פתח קבלה למוצר' : `פתח קבלה ל-${rows.length} המוצרים`}
                <span className="sr-only"> מ{s.name}</span>
              </Button>
            </li>
          );
        })}
      </ul>
      {due.length > max && <p className="mt-2 text-[13px] text-ink-2">ועוד {due.length - max} ברשימה למטה.</p>}
    </section>
  );
}
