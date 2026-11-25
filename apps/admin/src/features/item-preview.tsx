import { ArrowDownToLine, Maximize2, Truck, Wrench, X } from 'lucide-react';
import { useMemo } from 'react';
import { Link, useNavigate } from 'react-router';
import { useCategories, useDocIndex, useItem, useLookups, useRecentMoves } from '@/api/hooks';
import { BidiText } from '@/components/bidi';
import { StepChart } from '@/components/charts';
import { Button, Chip, IconButton, Skeleton, Stamp } from '@/components/ui';
import { cx } from '@/lib/cx';
import { fmtDay, fmtNum, fmtNum1, fmtSigned, num, unitName } from '@/lib/format';
import { DOC_KIND } from '@/lib/labels';
import { dailyOnHand, stockState, withRunningBalance } from '@/lib/stock';
import { ItemSpecLine, Qty, shortName, unitFactor } from './explain';
import { ProductIcon } from './product-icon';

const DAYS = 60;

/**
 * Desktop preview pane beside the items list: the item's three figures, 60 days of stock,
 * and the last moves — enough to answer "can we deliver 40 cartons next week?" without
 * leaving the list (02 §1, Owner A's two-click rule).
 */
export function ItemPreview({ id, onClose }: { id: string; onClose: () => void }) {
  const { data: item, error } = useItem(id);
  const { data: moves } = useRecentMoves(DAYS, id);
  const look = useLookups();
  const docIndex = useDocIndex();
  const categories = useCategories().data ?? [];
  const navigate = useNavigate();
  const f = unitFactor(item);

  const series = useMemo(
    () => (item && moves && look.ready ? dailyOnHand(moves, num(item.stat.on_hand), look.internal, DAYS) : []),
    [item, moves, look],
  );
  const rows = useMemo(
    () => (item && moves && look.ready ? withRunningBalance(moves, num(item.stat.on_hand), look.internal).slice(0, 8) : []),
    [item, moves, look],
  );
  const demand = useMemo(() => {
    if (!moves || !look.ready) return null;
    const from = Date.now() - 30 * 86_400_000;
    const shipped = moves
      .filter((m) => m.document_kind === 'shipment' && new Date(m.occurred_at).getTime() >= from)
      .reduce((s, m) => s + (look.internal.has(m.location_from_id) ? num(m.qty_base) : -num(m.qty_base)), 0);
    return shipped / 30 / f;
  }, [moves, look, f]);

  if (!item && error)
    return (
      <div className="flex items-start justify-between gap-3 p-5">
        <p className="text-[14px] text-ink-2" role="alert">
          המוצר לא נמצא. ייתכן שהושבת.
        </p>
        <IconButton label="סגור תצוגה מקדימה" size="s" onClick={onClose} className="-me-1.5">
          <X className="size-4" />
        </IconButton>
      </div>
    );
  if (!item)
    return (
      <div className="space-y-4 p-5">
        <Skeleton className="h-7 w-3/4" />
        <Skeleton className="h-20" />
        <Skeleton className="h-40" />
      </div>
    );

  const st = stockState(item);
  const unit = item.display_uom_code;
  const avail = num(item.stat.available_display);
  const days = demand && demand > 0 ? avail / demand : null;
  const rp = num(item.reorder_point) / f;
  const cat = categories.find((c) => c.id === item.category_id);

  return (
    <article aria-label="תצוגה מקדימה של המוצר" className="flex h-full flex-col">
      <header className="border-b border-line px-5 pt-4 pb-4">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="mb-0.5 text-[12.5px] text-ink-2">{cat?.name_he}</div>
            <h2 className="text-title-m font-semibold">
              <Link to={`/items/${item.id}`} className="hover:text-bag">
                <BidiText text={shortName(item.name_he)} />
              </Link>
            </h2>
          </div>
          <IconButton label="סגור תצוגה מקדימה" size="s" onClick={onClose} className="-me-1.5">
            <X className="size-4" />
          </IconButton>
        </div>
        <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-[13px] text-ink-2">
          <ItemSpecLine item={item} />
          <span className="ltr tnum text-ink-3">{item.sku}</span>
        </div>
        <div className="mt-2.5 flex flex-wrap gap-1.5">
          {st === 'out' && <Chip tone="danger">אזל</Chip>}
          {st === 'low' && <Chip tone="signal">מתחת לנקודת הזמנה</Chip>}
          {item.is_published && <Stamp>באתר</Stamp>}
        </div>
      </header>

      <div className="min-h-0 flex-1 space-y-6 overflow-y-auto px-5 py-5">
        <figure className="flex justify-center rounded-m bg-mist px-3 pt-2 pb-1" aria-label="המוצר בקנה מידה">
          <ProductIcon spec={item.spec} categorySlug={cat?.slug} name={item.name_he} box={190} />
        </figure>
        {/* The three figures, labelled and never sharing a column (02 §2.3). */}
        <dl className="grid grid-cols-3 overflow-hidden rounded-m border border-line">
          {(
            [
              ['on_hand', 'במלאי'],
              ['reserved', 'משוריין'],
              ['available', 'זמין'],
            ] as const
          ).map(([k, label]) => (
            <div key={k} className={cx('px-3 py-3', k === 'available' && 'bg-bag-tint/60')}>
              <dt className={cx('text-[12.5px]', k === 'available' ? 'font-medium text-ink' : 'text-ink-2')}>{label}</dt>
              <dd
                className={cx(
                  'mt-1 text-[24px] leading-none font-semibold',
                  k === 'available' && (avail <= 0 ? 'text-danger' : avail < rp ? 'text-signal' : ''),
                )}
              >
                <Qty item={item} figure={k} className="[&_.qty-unit]:text-[12.5px] [&_.qty-unit]:font-normal" />
              </dd>
            </div>
          ))}
        </dl>

        <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-[13.5px]">
          <dt className="text-ink-2">מספיק ל־</dt>
          <dd className="tnum font-medium">
            {days === null ? 'אין יציאות ב-30 יום' : days > 365 ? 'יותר משנה' : `${fmtNum(Math.round(days))} ימים`}
          </dd>
          <dt className="text-ink-2">ביקוש יומי</dt>
          <dd className="tnum">{demand ? `${fmtNum1(demand)} ${unitName(unit, 2, true)}` : '—'}</dd>
          <dt className="text-ink-2">נקודת הזמנה</dt>
          <dd className="tnum">
            {fmtNum(Math.round(rp * 10) / 10)} {unitName(unit, rp)}
          </dd>
        </dl>

        <section>
          <h3 className="mb-2 text-[13.5px] font-semibold">רמת המלאי ב-{DAYS} יום</h3>
          {series.length ? (
            <div className="rounded-m border border-line px-2 pt-3">
              <StepChart
                points={series.map((d) => ({ x: d.date, y: d.onHand / f }))}
                reference={rp}
                referenceLabel="נקודת הזמנה"
                unit={unitName(unit, 2, true)}
                height={150}
              />
            </div>
          ) : (
            <Skeleton className="h-[150px]" />
          )}
        </section>

        <section>
          <h3 className="mb-1 text-[13.5px] font-semibold">תנועות אחרונות</h3>
          {rows.length === 0 ? (
            <p className="text-[13.5px] text-ink-2">אין תנועות ב-{DAYS} הימים האחרונים.</p>
          ) : (
            <ol className="divide-y divide-line">
              {rows.map(({ move, delta, after }) => {
                const doc = docIndex.get(move.document_id);
                return (
                  <li key={move.id} className="grid grid-cols-[44px_1fr_auto_44px] items-baseline gap-x-2 py-2 text-[13px]">
                    <span className="tnum text-ink-3">{fmtDay(move.occurred_at)}</span>
                    <Link to={`/documents/${move.document_id}`} className="min-w-0 truncate hover:text-bag hover:underline">
                      {move.reverses_move_id
                        ? 'תנועה הפוכה'
                        : look.partner.get(doc?.partner_id ?? '') ??
                          (move.reason_code ? look.reason.get(move.reason_code)?.name_he : DOC_KIND[move.document_kind as keyof typeof DOC_KIND]?.one)}
                    </Link>
                    <span className={cx('tnum text-end font-semibold', delta > 0 ? 'text-bag' : 'text-ink')} dir="ltr">
                      {fmtSigned(delta / f)}
                    </span>
                    <span className="tnum text-end text-ink-3">{fmtNum(Math.round((after / f) * 10) / 10)}</span>
                  </li>
                );
              })}
            </ol>
          )}
        </section>
      </div>

      <footer className="flex flex-wrap items-center gap-2 border-t border-line px-5 py-3">
        <Button size="s" variant="primary" icon={<Maximize2 className="size-3.5" />} onClick={() => navigate(`/items/${item.id}`)}>
          כרטיס מלא
        </Button>
        <Button size="s" icon={<ArrowDownToLine className="size-3.5" />} onClick={() => navigate(`/receipts/new?items=${item.id}`)}>
          קבלה
        </Button>
        <Button size="s" icon={<Truck className="size-3.5" />} onClick={() => navigate(`/shipments/new?items=${item.id}`)}>
          משלוח
        </Button>
        <IconButton label="תקן יתרה" size="s" className="ms-auto" onClick={() => navigate(`/adjustments/new?items=${item.id}`)}>
          <Wrench className="size-4" />
        </IconButton>
      </footer>
    </article>
  );
}
