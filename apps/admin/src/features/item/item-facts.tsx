import { Pencil } from 'lucide-react';
import { type ReactNode } from 'react';
import { Link } from 'react-router';
import { type ItemFull } from '@/api/client';
import { useRecentMoves } from '@/api/hooks';
import { Button, Stamp } from '@/components/ui';
import { unitFactor } from '@/features/explain';
import { fmtDate, fmtNum, num, unitName } from '@/lib/format';

/* ── Side card (xl+): a read-only summary; each block's pencil opens its tab for editing (ITEM-1) ── */

export function ItemFacts({ item, onEdit }: { item: ItemFull; onEdit: (tab: string, field: string) => void }) {
  const moves = useRecentMoves(90, item.id).data;
  const f = unitFactor(item);
  const unit = item.display_uom_code;
  const lastOf = (kind: string) =>
    moves?.filter((m) => m.document_kind === kind && !m.reverses_move_id).sort((a, b) => b.occurred_at.localeCompare(a.occurred_at))[0];
  const lastIn = lastOf('receipt');
  const lastOut = lastOf('shipment');
  const chain = [...item.units].sort((a, b) => num(b.factor_to_base) - num(a.factor_to_base));
  const firstFactor = chain.find((u) => u.parent_uom_code);

  const row = (k: string, v: ReactNode) => (
    <>
      <dt className="text-ink-2">{k}</dt>
      <dd className="min-w-0 text-ink">{v}</dd>
    </>
  );
  const head = (title: string, editLabel: string, go: () => void) => (
    <div className="mb-3 flex items-center justify-between">
      <h2 className="text-[13px] font-medium text-ink-2">{title}</h2>
      <Button variant="quiet" size="s" onClick={go} className="-my-1 -me-2 px-2">
        <Pencil className="size-3.5" aria-hidden />
        עריכה<span className="sr-only"> {editLabel}</span>
      </Button>
    </div>
  );
  return (
    <aside aria-label="כרטיס המוצר" className="hidden xl:block">
      <div className="sticky top-20 divide-y divide-line rounded-m border border-line">
        {/* Category, SKU and barcode are in the page header already; the card keeps what isn't. */}
        <section className="p-5">
          <h2 className="mb-3 text-[13px] font-medium text-ink-2">פעילות</h2>
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-[13.5px]">
            {row('קבלה אחרונה', lastIn ? <Link to={`/documents/${lastIn.document_id}`} className="tnum hover:text-bag hover:underline">{fmtDate(lastIn.occurred_at)}</Link> : '—')}
            {row('משלוח אחרון', lastOut ? <Link to={`/documents/${lastOut.document_id}`} className="tnum hover:text-bag hover:underline">{fmtDate(lastOut.occurred_at)}</Link> : '—')}
            {row('באתר', item.is_published ? <Stamp>מפורסם</Stamp> : 'לא מפורסם')}
          </dl>
        </section>
        {firstFactor && (
          <section className="p-5">
            {head('יחידות', 'יחידות', () => onEdit('units', `unit:${firstFactor.uom_code}`))}
            <ul className="space-y-1.5 text-[13.5px]">
              {chain
                .filter((u) => u.parent_uom_code)
                .map((u) => (
                  <li key={u.uom_code} className="flex items-baseline justify-between gap-3">
                    <span>
                      1 {unitName(u.uom_code, 1)} = <span className="tnum">{fmtNum(u.factor_to_parent ?? 0)}</span>{' '}
                      {unitName(u.parent_uom_code!, num(u.factor_to_parent))}
                    </span>
                    <span className="tnum text-[12.5px] text-ink-3">
                      {fmtNum(u.factor_to_base)} {unitName(item.base_uom_code, 2, true)}
                    </span>
                  </li>
                ))}
            </ul>
          </section>
        )}
        <section className="p-5">
          {head('הזמנה מספק', 'הזמנת מספק', () => onEdit('reorder', 'reorder_point'))}
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-[13.5px]">
            {row('נקודת הזמנה', <span className="tnum">{fmtNum(Math.round((num(item.reorder_point) / f) * 10) / 10)} {unitName(unit, 2, true)}</span>)}
            {row('מלאי ביטחון', <span className="tnum">{fmtNum(Math.round((num(item.safety_stock) / f) * 10) / 10)} {unitName(unit, 2, true)}</span>)}
            {row('זמן אספקה', <span className="tnum">{item.lead_time_days} ימים</span>)}
          </dl>
        </section>
      </div>
    </aside>
  );
}
