import { useMemo } from 'react';
import { Link } from 'react-router';
import type { DocSummary, Move } from '@/api/client';
import { fmtDay, fmtNum } from '@/lib/format';
import { signedBase } from '@/lib/stock';

const DAY_MS = 86_400_000;
const SHOWN = 5;

/**
 * Who takes this product, from the shipments in the chart's range, so the owner knows whom a
 * shortage would hit. Reversed shipments and their reversals are left out, so a cancelled
 * delivery does not count.
 */
export function TopCustomers({
  moves,
  rangeDays,
  internal,
  partnerName,
  docIndex,
  factor,
  unitLabel,
}: {
  moves: readonly Move[];
  rangeDays: number;
  internal: Set<string>;
  partnerName: ReadonlyMap<string, string>;
  docIndex: ReadonlyMap<string, DocSummary>;
  factor: number;
  unitLabel: string;
}) {
  const rows = useMemo(() => {
    const cutoff = Date.now() - rangeDays * DAY_MS;
    const reversed = new Set(moves.filter((m) => m.reverses_move_id).map((m) => m.reverses_move_id!));
    const by = new Map<string, { qty: number; docs: Set<string>; last: string }>();
    for (const m of moves) {
      if (m.document_kind !== 'shipment' || m.reverses_move_id || reversed.has(m.id)) continue;
      if (new Date(m.occurred_at).getTime() < cutoff) continue;
      const qty = -signedBase(m, internal);
      if (qty <= 0) continue;
      const key = docIndex.get(m.document_id)?.partner_id ?? '';
      const r = by.get(key) ?? { qty: 0, docs: new Set<string>(), last: m.occurred_at };
      r.qty += qty;
      r.docs.add(m.document_id);
      if (m.occurred_at > r.last) r.last = m.occurred_at;
      by.set(key, r);
    }
    return [...by.entries()].map(([id, r]) => ({ id, ...r })).sort((a, b) => b.qty - a.qty);
  }, [moves, rangeDays, internal, docIndex]);

  if (!rows.length) return null;
  const total = rows.reduce((s, r) => s + r.qty, 0);
  const top = rows.slice(0, SHOWN);
  const others = rows.length - top.length;

  return (
    <section aria-labelledby="item-top-customers" data-top-customers="">
      <div className="mb-3 flex items-baseline justify-between gap-4">
        <h2 id="item-top-customers" className="text-title-s font-semibold">
          מי לוקח את המוצר
        </h2>
        <span className="text-[13px] text-ink-2">משלוחים ב-{rangeDays} הימים האחרונים</span>
      </div>
      <ol className="divide-y divide-line border-y border-line">
        {top.map((r) => {
          const share = total ? r.qty / total : 0;
          const name = r.id ? (partnerName.get(r.id) ?? 'לקוח') : 'ללא לקוח';
          return (
            <li
              key={r.id || 'none'}
              className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1 py-2.5 sm:grid-cols-[minmax(0,1fr)_120px_auto]"
            >
              <span className="min-w-0">
                {r.id ? (
                  <Link to={`/customers/${r.id}`} className="font-medium text-ink hover:text-bag hover:underline">
                    {name}
                  </Link>
                ) : (
                  <span className="text-ink-2">{name}</span>
                )}
                <span className="ms-2 text-[12.5px] text-ink-3">
                  {r.docs.size === 1 ? 'משלוח אחד' : `${fmtNum(r.docs.size)} משלוחים`}, אחרון ב-
                  <span className="tnum">{fmtDay(r.last)}</span>
                </span>
              </span>
              <span className="hidden h-1.5 rounded-full bg-mist sm:block" aria-hidden>
                <span className="block h-full rounded-full bg-bag" style={{ width: `${Math.max(4, share * 100)}%` }} />
              </span>
              <span className="tnum text-end text-[14px] font-medium">
                {fmtNum(Math.round((r.qty / factor) * 10) / 10)} <span className="font-normal text-ink-2">{unitLabel}</span>
                <span className="ms-2 text-[12.5px] font-normal text-ink-3">{fmtNum(Math.round(share * 100))}%</span>
              </span>
            </li>
          );
        })}
      </ol>
      {others > 0 && (
        <p className="mt-2 text-[12.5px] text-ink-3">ועוד {others === 1 ? 'לקוח אחד' : `${fmtNum(others)} לקוחות`}.</p>
      )}
    </section>
  );
}
