import { Check, Circle, TrendingDown, TrendingUp, TriangleAlert } from 'lucide-react';
import type { ReactNode } from 'react';
import { Link } from 'react-router';
import type { Doc, DocKind, Item } from '@/api/client';
import { useCustomers, useSuppliers } from '@/api/hooks';
import { BidiText } from '@/components/bidi';
import { StockGauge } from '@/components/charts';
import { cx } from '@/lib/cx';
import { fmtDateTime, fmtNum, num, unitName } from '@/lib/format';
import { CUSTOMER_KIND, PAYMENT_TERMS } from '@/lib/labels';
import { shortName } from './explain';

type SummaryLine = { key: string; item_id: string | null; qty: string; uom_code: string; sign: 1 | -1 };
type Effect = { negative: boolean; itemId: string | null; before: number; after: number; reorder: number; unit: string };

/** What a line does to its item against the reorder point; shared by this panel and the post dialog (EDT-5). */
export function crossing(eff: Pick<Effect, 'negative' | 'before' | 'after' | 'reorder'>): 'negative' | 'down' | 'up' | null {
  if (eff.negative) return 'negative';
  if (eff.reorder > 0 && eff.before >= eff.reorder && eff.after < eff.reorder) return 'down';
  if (eff.before < eff.reorder && eff.after >= eff.reorder) return 'up';
  return null;
}

/**
 * Desktop side panel for a document (xl+). While editing it answers "what will posting do?":
 * totals per unit, each item's balance before → after against its reorder point, and what is
 * still missing before the post button will work. After posting it summarises the record.
 */
export function DocSummary({
  kind,
  doc,
  editable,
  partnerId,
  reason,
  lines,
  effects,
  allItems,
  checks,
}: {
  kind: DocKind;
  doc?: Doc;
  editable: boolean;
  partnerId: string;
  reason: string | null;
  lines: SummaryLine[];
  effects: Record<string, Effect>;
  allItems: Item[];
  checks: [string, boolean][];
}) {
  const customers = useCustomers().data ?? [];
  const suppliers = useSuppliers().data ?? [];
  const sign = kind === 'shipment' ? -1 : 1;

  const totals = new Map<string, number>();
  lines
    .filter((l) => l.item_id && num(l.qty) > 0)
    .forEach((l) => totals.set(l.uom_code, (totals.get(l.uom_code) ?? 0) + num(l.qty) * (kind === 'adjustment' ? l.sign : sign)));

  const impacts = lines
    .map((l) => ({ line: l, eff: effects[l.key] }))
    .filter((x): x is { line: SummaryLine; eff: Effect } => !!x.eff?.itemId && num(x.line.qty) > 0);

  const customer = kind === 'shipment' ? customers.find((c) => c.id === partnerId) : undefined;
  const supplier = kind === 'receipt' ? suppliers.find((s) => s.id === partnerId) : undefined;
  const ready = checks.every(([, ok]) => ok);

  return (
    <aside aria-label="סיכום המסמך" className="hidden xl:block">
      <div className="sticky top-20 space-y-6 rounded-m border border-line bg-paper p-5">
        {(customer || supplier || reason) && (
          <Block title={kind === 'receipt' ? 'ספק' : kind === 'shipment' ? 'לקוח' : kind === 'transfer' ? 'מסלול' : 'סיבה'}>
            {customer && (
              <>
                <Link to={`/customers/${customer.id}`} className="text-[15px] font-medium hover:text-bag">
                  {customer.name}
                </Link>
                <p className="mt-0.5 text-[13px] text-ink-2">
                  {CUSTOMER_KIND[customer.kind]}
                  {customer.payment_terms && <>, {PAYMENT_TERMS[customer.payment_terms]}</>}
                </p>
                {customer.contacts[0]?.phone && (
                  <a href={`tel:${customer.contacts[0].phone}`} className="ltr tnum text-[13px] text-bag hover:underline">
                    {customer.contacts[0].phone}
                  </a>
                )}
              </>
            )}
            {supplier && (
              <>
                <Link to={`/suppliers/${supplier.id}`} className="text-[15px] font-medium hover:text-bag">
                  {supplier.name}
                </Link>
                <p className="mt-0.5 text-[13px] text-ink-2">זמן אספקה {supplier.lead_time_days} ימים</p>
              </>
            )}
            {(kind === 'adjustment' || kind === 'transfer') && reason && <p className="text-[15px] font-medium">{reason}</p>}
          </Block>
        )}

        <Block title="סה״כ">
          {totals.size === 0 ? (
            <p className="text-[13.5px] text-ink-3">עוד אין שורות עם כמות.</p>
          ) : (
            <ul className="space-y-1">
              {[...totals].map(([code, q]) => (
                <li key={code} className="flex items-baseline justify-between text-[14px]">
                  <span className="text-ink-2">{unitName(code, 2)}</span>
                  <span className="tnum text-[18px] font-semibold" dir="ltr">
                    {q > 0 && kind === 'adjustment' ? '+' : ''}
                    {fmtNum(q)}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Block>

        {editable && kind !== 'transfer' && impacts.length > 0 && (
          <Block title="מה יקרה למלאי">
            <ul className="space-y-4">
              {impacts.map(({ line, eff }) => {
                const it = allItems.find((i) => i.id === eff.itemId);
                const cross = crossing(eff);
                const crossesDown = cross === 'down';
                const crossesUp = cross === 'up';
                return (
                  <li key={line.key}>
                    <div className="truncate text-[13.5px] font-medium">{it ? <BidiText text={shortName(it.name_he)} /> : ''}</div>
                    <div className="mt-1 flex items-baseline gap-2 text-[13px]">
                      <span className="tnum text-ink-3">{fmtNum(round(eff.before))}</span>
                      <span className="text-ink-3" aria-hidden>
                        ←
                      </span>
                      <span className={cx('tnum text-[15px] font-semibold', eff.negative ? 'text-danger' : 'text-ink')} dir="ltr">
                        {fmtNum(round(eff.after))}
                      </span>
                      <span className="text-ink-2">{unitName(eff.unit, eff.after, true)}</span>
                    </div>
                    <StockGauge available={eff.after} reorder={eff.reorder} className="mt-1.5" />
                    {eff.negative ? (
                      <Note tone="danger" icon={<TriangleAlert />}>
                        יתרה שלילית
                      </Note>
                    ) : crossesDown ? (
                      <Note tone="signal" icon={<TrendingDown />}>
                        יירד מתחת לנקודת ההזמנה ({fmtNum(round(eff.reorder))})
                      </Note>
                    ) : crossesUp ? (
                      <Note tone="bag" icon={<TrendingUp />}>
                        יחזור מעל נקודת ההזמנה
                      </Note>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          </Block>
        )}

        {editable ? (
          <Block title={ready ? 'מוכן לרישום' : 'לפני הרישום'}>
            <ul className="space-y-1.5">
              {checks.map(([label, ok]) => (
                <li key={label} className={cx('flex items-center gap-2 text-[13.5px]', ok ? 'text-ink' : 'text-ink-2')}>
                  {ok ? <Check className="size-4 text-bag" aria-label="בוצע" /> : <Circle className="size-4 text-line-strong" aria-label="חסר" />}
                  {label}
                </li>
              ))}
            </ul>
          </Block>
        ) : (
          doc && (
            <Block title="רישום">
              <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5 text-[13.5px]">
                {doc.posted_at && (
                  <>
                    <dt className="text-ink-2">נרשם</dt>
                    <dd className="tnum">{fmtDateTime(doc.posted_at)}</dd>
                  </>
                )}
                <dt className="text-ink-2">תנועות</dt>
                <dd className="tnum">{doc.lines.reduce((s, l) => s + l.moves.length, 0)}</dd>
                <dt className="text-ink-2">מקור</dt>
                <dd>{doc.source === 'reversal' ? 'תנועה הפוכה' : doc.source === 'seed' ? 'הקמה' : 'ידני'}</dd>
              </dl>
              <Link to={`/moves?document=${doc.id}`} className="mt-3 inline-block text-[13.5px] font-medium text-bag hover:underline">
                התנועות בספר התנועות
              </Link>
            </Block>
          )
        )}
      </div>
    </aside>
  );
}

export const round = (v: number) => Math.round(v * 10) / 10;

function Block({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section>
      <h2 className="mb-2 text-[13px] font-medium text-ink-2">{title}</h2>
      {children}
    </section>
  );
}

function Note({ tone, icon, children }: { tone: 'danger' | 'signal' | 'bag'; icon: ReactNode; children: ReactNode }) {
  return (
    <p
      className={cx(
        'mt-1.5 flex items-center gap-1.5 text-[12.5px] font-medium [&_svg]:size-3.5',
        tone === 'danger' ? 'text-danger' : tone === 'signal' ? 'text-signal' : 'text-bag',
      )}
    >
      {icon}
      {children}
    </p>
  );
}
