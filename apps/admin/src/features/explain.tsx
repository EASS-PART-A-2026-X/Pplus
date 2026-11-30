import { ArrowUpRight, Wrench } from 'lucide-react';
import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react';
import { Link, useNavigate } from 'react-router';
import type { Item, ItemFull } from '@/api/client';
import { useDocIndex, useExplain, useItem, useLookups, useRecentMoves } from '@/api/hooks';
import { Drawer } from '@/components/overlay';
import { Button, Skeleton, SpecDimension } from '@/components/ui';
import { StepChart } from '@/components/charts';
import { BidiText } from '@/components/bidi';
import { DOC_KIND } from '@/lib/labels';
import { cx } from '@/lib/cx';
import { breakdown, convertQty, fmtDay, fmtNum, fmtQty, fmtSigned, fmtTime, num, unitName, type UnitFactor } from '@/lib/format';
import { withRunningBalance } from '@/lib/stock';

/* "Every number has a why" (02 §2.1, §5). Any stock figure is a control that opens this drawer. */

type Figure = 'on_hand' | 'reserved' | 'available';
type Target = { itemId: string; figure: Figure };
const Ctx = createContext<(t: Target) => void>(() => {});
export const useExplainNumber = () => useContext(Ctx);

export function ExplainProvider({ children }: { children: ReactNode }) {
  const [target, setTarget] = useState<Target | null>(null);
  const open = useCallback((t: Target) => setTarget(t), []);
  return (
    <Ctx.Provider value={open}>
      {children}
      {target && <ExplainDrawer target={target} onClose={() => setTarget(null)} />}
    </Ctx.Provider>
  );
}

/** A stock figure as a control. `E` on the focused figure opens it too (02 §13). */
export function Qty({
  item,
  figure = 'available',
  short = true,
  className,
  emphasize,
  unit,
  units,
}: {
  item: Pick<Item, 'id' | 'stat' | 'display_uom_code'>;
  figure?: Figure;
  short?: boolean;
  className?: string;
  emphasize?: boolean;
  /** Show the figure in this unit instead of the item's display unit (needs `units`). */
  unit?: string;
  units?: readonly UnitFactor[];
}) {
  const open = useExplainNumber();
  const node = unit && unit !== item.display_uom_code ? units?.find((u) => u.uom_code === unit) : undefined;
  const code = node ? node.uom_code : item.display_uom_code;
  const v = node
    ? Math.round(convertQty(num(item.stat[figure]), node.factor_to_base) * 1000) / 1000
    : item.stat[`${figure}_display` as const];
  const label = { on_hand: 'במלאי', reserved: 'משוריין', available: 'זמין' }[figure];
  return (
    <button
      type="button"
      data-qty
      className={cx('qty', emphasize && 'font-semibold', className)}
      // The name carries the figure as shown too (WCAG 2.5.3, label in name): "30 קר׳" in a table.
      aria-label={`${label}: ${fmtQty(v, code)}${short ? ` · ${fmtNum(v)} ${unitName(code, num(v), true)}` : ''} — הצג מה הרכיב את המספר`}
      onClick={(e) => {
        e.stopPropagation();
        open({ itemId: item.id, figure });
      }}
      onKeyDown={(e) => {
        if (e.key === 'e' || e.key === 'E' || e.key === 'י') {
          e.preventDefault();
          open({ itemId: item.id, figure });
        }
      }}
    >
      <span className={cx(num(v) < 0 && 'text-danger')}>{fmtNum(v)}</span>{' '}
      <span className="qty-unit">{unitName(code, num(v), short)}</span>
    </button>
  );
}

export function ItemSpecLine({ item, className }: { item: Pick<Item, 'spec'>; className?: string }) {
  const s = item.spec;
  const parts: ReactNode[] = [];
  if (s.size_w_cm) parts.push(<SpecDimension key="d" w={s.size_w_cm} h={s.size_h_cm} />);
  if (s.micron) parts.push(<span key="m" className="tnum">{Number(s.micron)} מיקרון</span>);
  if (s.volume_l) parts.push(<span key="v" className="tnum">{Number(s.volume_l)} ל׳</span>);
  if (s.material) parts.push(<span key="t" className="ltr">{s.material}</span>);
  if (s.color) parts.push(<span key="c">{s.color}</span>);
  if (!parts.length) return null;
  return <span className={cx('inline-flex flex-wrap items-baseline gap-x-3 gap-y-0.5', className)}>{parts}</span>;
}

function ExplainDrawer({ target, onClose }: { target: Target; onClose: () => void }) {
  const { data: item } = useItem(target.itemId);
  const { data: explain, isLoading } = useExplain(target.itemId);
  const { data: moves } = useRecentMoves(120, target.itemId);
  const look = useLookups();
  const docIndex = useDocIndex();
  const navigate = useNavigate();
  const [shown, setShown] = useState(25);

  const factor = useMemo(() => unitFactor(item), [item]);
  const rows = useMemo(
    () => (item && moves && look.ready ? withRunningBalance(moves, num(item.stat.on_hand), look.internal) : []),
    [item, moves, look],
  );
  const trail = useMemo(
    () =>
      [...rows]
        .reverse()
        .slice(-40)
        .map((r) => ({ x: new Date(r.move.occurred_at), y: r.after / factor })),
    [rows, factor],
  );

  const disp = item?.display_uom_code ?? 'unit';
  const figureLabel = { on_hand: 'במלאי', reserved: 'משוריין', available: 'זמין' }[target.figure];
  const figureValue = item?.stat[`${target.figure}_display` as const];
  const mainLocation = [...look.location.values()].find((l) => l.kind === 'internal' && l.is_default);

  return (
    <Drawer
      open
      onOpenChange={(o) => !o && onClose()}
      width={520}
      title={item ? <BidiText text={shortName(item.name_he)} /> : <Skeleton className="h-6 w-56" />}
      subtitle={
        item && (
          <span className="flex flex-wrap items-baseline gap-x-3">
            <ItemSpecLine item={item} />
            <span>
              {figureLabel}:{' '}
              <strong className="tnum font-semibold text-ink">{fmtQty(figureValue ?? 0, disp)}</strong>
            </span>
          </span>
        )
      }
      footer={
        <>
          <Button
            variant="secondary"
            icon={<Wrench className="size-4" />}
            onClick={() => {
              onClose();
              navigate(`/adjustments/new?items=${target.itemId}`);
            }}
          >
            תקן יתרה
          </Button>
          <Link
            to={`/moves?item=${target.itemId}`}
            onClick={onClose}
            className="ms-auto inline-flex items-center gap-1 text-[14px] font-medium text-bag hover:underline"
          >
            כל התנועות לפריט
            <ArrowUpRight className="size-4 rtl:-scale-x-100" aria-hidden />
          </Link>
        </>
      }
    >
      {isLoading || !item || !explain ? (
        <div className="space-y-4">
          <Skeleton className="h-20" />
          <Skeleton className="h-40" />
        </div>
      ) : (
        <div className="space-y-7">
          {/* The arithmetic line is literal: on hand − reserved = available. */}
          <section aria-label="החשבון">
            <div className="grid grid-cols-[1fr_auto_1fr_auto_1fr] items-stretch overflow-hidden rounded-m border border-line">
              {explain.arithmetic.map((row, i) => {
                const key = (['on_hand', 'reserved', 'available'] as const)[i];
                const active = key === target.figure;
                return [
                  i > 0 && (
                    <div key={`op${i}`} className="flex items-center bg-mist px-1 text-[18px] text-ink-2" aria-hidden>
                      {i === 1 ? '−' : '='}
                    </div>
                  ),
                  <div key={row.label_he} className={cx('px-3 py-3', active ? 'bg-bag-tint' : 'bg-paper')}>
                    <div className={cx('text-[13px]', active ? 'font-medium text-bag' : 'text-ink-2')}>
                      {i === 1 ? 'משוריין' : row.label_he}
                    </div>
                    <div className="tnum mt-1 text-[26px] leading-none font-semibold text-ink">
                      {fmtNum(row.qty_display)}
                    </div>
                    <div className="mt-1 text-[12.5px] text-ink-2">{unitName(disp, num(row.qty_display))}</div>
                  </div>,
                ];
              })}
            </div>
            <p className="mt-2 text-[13px] text-ink-2">
              {mainLocation ? `ב${mainLocation.name}` : null}
              {item.units.length > 1 && (
                <>
                  {mainLocation ? '. ' : ''}
                  {fmtQty(item.stat.on_hand_display, disp)} במלאי ={' '}
                  {breakdownText(num(item.stat.on_hand), item)}
                </>
              )}
            </p>
          </section>

          <section aria-labelledby="ex-res">
            <h3 id="ex-res" className="mb-2 text-title-s font-semibold">
              משוריין ({fmtNum(item.stat.reserved_display)})
            </h3>
            {explain.reservations.length === 0 ? (
              <p className="text-[14px] text-ink-2">אין שריונים פתוחים: כל מה שבמלאי זמין למכירה.</p>
            ) : (
              <ul className="divide-y divide-line">
                {explain.reservations.map((r, i) => (
                  <li key={i} className="py-2 text-[14px]">
                    {JSON.stringify(r)}
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section aria-labelledby="ex-moves">
            <h3 id="ex-moves" className="mb-1 text-title-s font-semibold">
              תנועות שהובילו ל-{fmtNum(item.stat.on_hand_display)} במלאי
            </h3>
            <p className="mb-3 text-[13px] text-ink-2">החדשות למעלה. כל שורה מראה את היתרה מיד אחרי התנועה.</p>
            {trail.length > 1 && (
              <div className="mb-3 rounded-m border border-line px-2 pt-2">
                <StepChart
                  points={trail}
                  height={88}
                  reference={num(item.reorder_point) / factor}
                  referenceLabel="נקודת הזמנה"
                  unit={unitName(disp, 2, true)}
                  compact
                />
              </div>
            )}
            <ol className="divide-y divide-line">
              {rows.slice(0, shown).map(({ move, delta, after }) => {
                const kind = DOC_KIND[move.document_kind as keyof typeof DOC_KIND];
                const reason = move.reason_code ? look.reason.get(move.reason_code)?.name_he : null;
                return (
                  <li key={move.id} className="grid grid-cols-[64px_1fr_auto_auto] items-center gap-x-3 py-2.5">
                    <div className="tnum text-[13px] leading-tight text-ink-2">
                      {fmtDay(move.occurred_at)}
                      <div className="text-[12px] text-ink-3">{fmtTime(move.occurred_at)}</div>
                    </div>
                    <div className="min-w-0 text-[14px]">
                      <Link
                        to={`/documents/${move.document_id}`}
                        className="font-medium text-ink hover:text-bag hover:underline"
                        onClick={onClose}
                      >
                        {kind?.one ?? move.document_kind}{' '}
                        <span className="ltr tnum">{move.document_number}</span>
                      </Link>
                      <div className="truncate text-[12.5px] text-ink-2">
                        {move.reverses_move_id
                          ? 'תנועה הפוכה'
                          : reason ?? look.partner.get(docIndex.get(move.document_id)?.partner_id ?? '') ?? moveRoute(move, look)}
                      </div>
                    </div>
                    <div
                      className={cx(
                        'tnum text-end text-[14px] font-semibold',
                        delta > 0 ? 'text-bag' : delta < 0 ? 'text-ink' : 'text-ink-3',
                      )}
                    >
                      <span dir="ltr">{fmtSigned(delta / factor)}</span>
                    </div>
                    <div className="tnum w-14 text-end text-[13px] text-ink-2" title="יתרה אחרי התנועה">
                      {fmtNum(Math.round((after / factor) * 100) / 100)}
                    </div>
                  </li>
                );
              })}
            </ol>
            {rows.length > shown && (
              <Button variant="quiet" size="s" className="mt-2" onClick={() => setShown((s) => s + 25)}>
                הצג עוד {Math.min(25, rows.length - shown)} תנועות
              </Button>
            )}
            {rows.length === 0 && moves && (
              <p className="text-[14px] text-ink-2">אין תנועות ב-120 הימים האחרונים.</p>
            )}
          </section>
        </div>
      )}
    </Drawer>
  );
}

function moveRoute(
  m: { location_from_id: string; location_to_id: string },
  look: ReturnType<typeof useLookups>,
) {
  const from = look.location.get(m.location_from_id)?.name ?? '';
  const to = look.location.get(m.location_to_id)?.name ?? '';
  return `${from} ← ${to}`.trim() === '←' ? '' : `${from} ← ${to}`;
}

export function unitFactor(item: ItemFull | undefined): number {
  if (!item) return 1;
  const node = item.units.find((u) => u.uom_code === item.display_uom_code);
  return node ? num(node.factor_to_base) || 1 : 1;
}

function breakdownText(base: number, item: ItemFull): string {
  const units = item.units.map((u) => ({ uom_code: u.uom_code, factor_to_base: u.factor_to_base }));
  const sorted = [...units].sort((a, b) => num(a.factor_to_base) - num(b.factor_to_base));
  // "30 קרטונים = 300 גלילים = 7,500 יח׳": the same stock in each smaller unit.
  const display = num(item.units.find((u) => u.uom_code === item.display_uom_code)?.factor_to_base ?? 1);
  const parts = sorted
    .filter((u) => num(u.factor_to_base) < display)
    .reverse()
    .map((u) => fmtQty(base / num(u.factor_to_base), u.uom_code));
  if (parts.length) return parts.join(' = ');
  return breakdown(base, units)
    .map((p) => fmtQty(p.qty, p.code))
    .join(', ');
}

/** Item names carry the full spec ("שקית אשפה 75×90 ס״מ, 28 מיקרון…"); the drawer title takes the part before the first comma. */
export function shortName(name: string) {
  return name.split(',')[0] ?? name;
}
