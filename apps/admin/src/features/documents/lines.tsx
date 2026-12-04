import { Trash2 } from 'lucide-react';
import { useEffect } from 'react';
import { Link } from 'react-router';
import type { DocKind, DocLine, ItemFull } from '@/api/client';
import { useItem } from '@/api/hooks';
import { BidiText } from '@/components/bidi';
import { ItemPicker } from '@/components/item-picker';
import { IconButton, Input, Select, Skeleton } from '@/components/ui';
import { Qty } from '@/features/explain';
import { UnitFactorsButton } from '@/features/unit-factors';
import { cx } from '@/lib/cx';
import { incQty } from './logic';
import { fmtNum, fmtQty, fmtSigned, num, unitName } from '@/lib/format';

export type Line = {
  key: string;
  item_id: string | null;
  qty: string;
  uom_code: string;
  sign: 1 | -1;
  /** Expected quantity in the line's unit (receipts, EDT-3). */
  expected: string;
  note: string;
  /** The truck a shipment line travels on (backlog F2); null elsewhere or not yet planned. */
  vehicle_id: string | null;
  /**
   * Transfers: this line's own route, when it came from a saved document. Empty means "the header's
   * route". Kept so a transfer with different routes per line is not rewritten by an autosave; choosing
   * a new route on the header clears them (the person asked for one route for all lines).
   */
  from?: string;
  to?: string;
};

/** A truck as the lines table lists it. */
export type TruckOption = { id: string; name: string; plate: string };

/** What a line does to its item's balance; reported up for the summary panel and the post dialog. */
export type LineEffect = {
  negative: boolean;
  deltaPct: number | null;
  afterText: string;
  itemId: string | null;
  before: number;
  after: number;
  reorder: number;
  unit: string;
};

let lineSeq = 0;
export const newLine = (p: Partial<Line> = {}): Line => ({
  key: `l${++lineSeq}`,
  item_id: null,
  qty: '',
  uom_code: '',
  sign: 1,
  expected: '',
  note: '',
  vehicle_id: null,
  ...p,
});

/** Adds one `uom` of an item on a truck: +1 on the same item and truck, else a new line. */
export function addPlannerLine(ls: Line[], itemId: string, vehicleId: string, uom = 'pallet', key?: string): Line[] {
  const hit = ls.find((l) => l.item_id === itemId && l.vehicle_id === vehicleId);
  if (hit) return ls.map((l) => (l === hit ? { ...l, qty: incQty(l.qty || '0') } : l));
  const fresh = newLine({ ...(key ? { key } : {}), item_id: itemId, uom_code: uom, qty: '1', sign: 1, vehicle_id: vehicleId });
  return [...ls.filter((l) => l.item_id), fresh];
}

/** Removes a line. The editor never shows an empty table (`keepBlank`: its last line becomes a blank row); the map may end up with none. */
export function removePlannerLine(ls: Line[], key: string, keepBlank = true): Line[] {
  return keepBlank && ls.length <= 1 ? [newLine({ sign: 1 })] : ls.filter((x) => x.key !== key);
}

export type PlannerLineInput = { item_id: string; qty: string; uom_code: string; vehicle_id: string };

export function replacePlannerLines(next: PlannerLineInput[], keepBlank = true): Line[] {
  return next.length || !keepBlank ? next.map((n) => newLine({ ...n, sign: 1 })) : [newLine({ sign: 1 })];
}


export const pickerId = (key: string) => `pick-${key}`;
export const qtyId = (key: string) => `qty-${key}`;

/* ── One editable line: item, quantity, unit, and what the balance becomes ── */

export function LineRow({
  n,
  kind,
  line,
  errors,
  exclude,
  showExpected,
  flash,
  onChange,
  onRemove,
  onEffect,
  onQtyEnter,
  trucks,
  defaultUom,
}: {
  n: number;
  kind: DocKind;
  line: Line;
  errors: Record<string, string>;
  exclude: string[];
  showExpected: boolean;
  flash?: boolean;
  onChange: (p: Partial<Line>) => void;
  onRemove?: () => void;
  onEffect: (e: LineEffect) => void;
  onQtyEnter: () => void;
  /** Shipments: the trucks this line may travel on (a column appears when there are any). */
  trucks?: TruckOption[];
  /** The unit a newly picked item starts in (shipments: `pallet`); missing units fall back to display. */
  defaultUom?: string;
}) {
  const { data: item } = useItem(line.item_id ?? undefined);
  const units = item?.units ?? [];
  const factor = num(units.find((u) => u.uom_code === line.uom_code)?.factor_to_base ?? 0);
  const dispFactor = num(units.find((u) => u.uom_code === item?.display_uom_code)?.factor_to_base ?? 1) || 1;
  // A transfer moves stock between locations: the item's total stays the same.
  const sign = kind === 'shipment' ? -1 : kind === 'adjustment' ? line.sign : kind === 'transfer' ? 0 : 1;
  const deltaBase = num(line.qty) * factor * sign;
  const afterBase = item ? num(item.stat.on_hand) + deltaBase : 0;
  const afterDisp = afterBase / dispFactor;
  const negative = !!item && afterBase < 0;
  const deltaPct =
    kind === 'receipt' && line.expected && num(line.expected) > 0 ? ((num(line.qty) - num(line.expected)) / num(line.expected)) * 100 : null;
  const afterRounded = Math.round(afterDisp * 100) / 100;
  const afterText = item ? fmtQty(afterRounded, item.display_uom_code, true) : '';
  const afterNode = item ? (
    <>
      <span dir="ltr">{fmtNum(afterRounded)}</span> {unitName(item.display_uom_code, afterRounded, true)}
    </>
  ) : null;

  useEffect(() => {
    onEffect({
      negative,
      deltaPct,
      afterText,
      itemId: item?.id ?? null,
      before: item ? num(item.stat.on_hand) / dispFactor : 0,
      after: afterRounded,
      reorder: item ? num(item.reorder_point) / dispFactor : 0,
      unit: item?.display_uom_code ?? '',
    });
  }, [negative, deltaPct, afterText, onEffect, item, afterRounded, dispFactor]);

  // A unit that the item does not have falls back to its display unit.
  useEffect(() => {
    if (item && !units.some((u) => u.uom_code === line.uom_code)) onChange({ uom_code: item.display_uom_code });
  }, [item, units, line.uom_code, onChange]);

  return (
    <tr className={cx(negative && 'bg-danger-tint/40', flash && 'doc-line-flash')} data-line={line.key}>
      <td data-n className="text-center text-ink-3">
        {n}
      </td>
      <td data-span="2" className="py-2">
        <ItemPicker
          id={pickerId(line.key)}
          value={line.item_id}
          exclude={exclude}
          onChange={(it) => onChange({ item_id: it.id, uom_code: defaultUom ?? it.display_uom_code })}
        />
        {negative && (
          <p className="mt-1 text-[12.5px] text-danger" role="alert">
            יגרום ליתרה שלילית ({afterNode}). מותר רק אם הכלל „מלאי שלילי” דלוק.
          </p>
        )}
        {deltaPct !== null && Math.abs(deltaPct) > 0 && (
          <p className={cx('mt-1 text-[12.5px]', Math.abs(deltaPct) > 20 ? 'text-signal' : 'text-ink-2')}>
            הפרש מהצפוי:{' '}
            <span dir="ltr" className="tnum">
              {fmtSigned(num(line.qty) - num(line.expected))} ({fmtSigned(Math.round(deltaPct))}%)
            </span>
          </p>
        )}
      </td>
      {kind === 'adjustment' && (
        <td data-span="2" data-label="כיוון">
          <div role="radiogroup" aria-label="כיוון" className="inline-flex rounded-s border border-control p-0.5">
            {(
              [
                [-1, 'הפחתה'],
                [1, 'הוספה'],
              ] as const
            ).map(([s, label]) => (
              <button
                key={s}
                type="button"
                role="radio"
                aria-checked={line.sign === s}
                onClick={() => onChange({ sign: s })}
                className={cx(
                  'h-8 rounded-[3px] px-2.5 text-[13px] font-medium',
                  line.sign === s ? (s < 0 ? 'bg-ink text-on-accent' : 'bg-bag text-on-accent') : 'text-ink-2',
                )}
              >
                {label}
              </button>
            ))}
          </div>
        </td>
      )}
      <td data-label="כמות" className="num min-w-[96px]">
        <Input
          id={qtyId(line.key)}
          numeric
          className="min-w-[96px]"
          inputMode="decimal"
          enterKeyHint="next"
          aria-label={`כמות בשורה ${n}`}
          value={line.qty}
          invalid={!!errors[`qty:${line.key}`]}
          onChange={(e) => onChange({ qty: e.target.value.replace(/[^\d.]/g, '') })}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.ctrlKey && !e.metaKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              onQtyEnter();
            }
          }}
          disabled={!line.item_id}
        />
      </td>
      <td data-label="יחידה">
        <div className="flex items-center gap-1">
          <div className="min-w-0 flex-1">
            <UnitSelect item={item} value={line.uom_code} onChange={(v) => onChange({ uom_code: v })} disabled={!item} n={n} />
          </div>
          {(kind === 'receipt' || kind === 'shipment') && item && <UnitFactorsButton item={item} n={n} />}
        </div>
      </td>
      {showExpected && (
        <td data-label="צפוי" className="num min-w-[96px]">
          <Input
            numeric
            className="min-w-[96px]"
            aria-label={`כמות צפויה בשורה ${n}`}
            value={line.expected}
            onChange={(e) => onChange({ expected: e.target.value.replace(/[^\d.]/g, '') })}
            disabled={!line.item_id}
            placeholder="—"
          />
        </td>
      )}
      {trucks && trucks.length > 0 && (
        <td data-label="משאית">
          <Select aria-label={`משאית בשורה ${n}`} value={line.vehicle_id ?? ''} onChange={(e) => onChange({ vehicle_id: e.target.value || null })} disabled={!line.item_id}>
            <option value="">לא שובץ</option>
            {trucks.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name} · {t.plate}
              </option>
            ))}
          </Select>
        </td>
      )}
      <td data-label="במלאי כעת" data-idle={!item || undefined} className="num">
        {item ? <Qty item={item} figure="on_hand" /> : <span className="text-ink-3">—</span>}
      </td>
      <td data-label="מלאי אחרי" data-idle={!item || undefined} className={cx('num font-medium', negative ? 'text-danger' : deltaBase > 0 ? 'text-bag' : 'text-ink')}>
        {item && num(line.qty) > 0 ? afterNode : <span className="font-normal text-ink-3">—</span>}
      </td>
      <td data-remove>
        {onRemove && (
          <IconButton label={`הסר שורה ${n}`} size="s" onClick={onRemove}>
            <Trash2 className="size-4" />
          </IconButton>
        )}
      </td>
    </tr>
  );
}

/* ── A posted line (read-only): the item links to its page (EDT-7) ── */

export function PostedRow({ n, kind, line, trucks }: { n: number; kind: DocKind; line: DocLine; trucks?: TruckOption[] }) {
  const { data: item } = useItem(line.item_id);
  // A line already in the base unit repeats its quantity there; the phone card leaves that out.
  const sameUnit = Boolean(item) && line.uom_code === item!.base_uom_code;
  return (
    <tr>
      <td data-n className="text-center text-ink-3">
        {n}
      </td>
      <td data-span="2" className="py-2.5">
        {item ? (
          <>
            <Link to={`/items/${item.id}`} className="font-medium hover:text-bag hover:underline">
              <BidiText text={item.name_he} />
            </Link>
            <div className="mt-0.5 text-[12.5px] text-ink-2">
              מק״ט <span className="ltr tnum">{item.sku}</span>
            </div>
          </>
        ) : (
          <Skeleton className="h-4 w-48" />
        )}
        {line.note && <div className="mt-0.5 text-[12.5px] text-ink-2">{line.note}</div>}
      </td>
      {kind === 'adjustment' && <td data-label="כיוון">{num(line.qty) < 0 ? 'הפחתה' : 'הוספה'}</td>}
      <td data-label="כמות" className="num whitespace-nowrap">
        <span dir="ltr" className="font-semibold">
          {fmtNum(line.qty.replace(/^-/, ''))}
        </span>{' '}
        <span className="text-ink-2">{unitName(line.uom_code, num(line.qty))}</span>
      </td>
      {trucks && trucks.length > 0 && <td data-label="משאית">{trucks.find((t) => t.id === line.vehicle_id)?.name ?? '—'}</td>}
      <td
        data-label="ביחידת בסיס"
        data-same-unit={sameUnit || undefined}
        className="num whitespace-nowrap text-ink-2"
        title={line.uom_factor_snapshot ? `מקדם ביום הרישום: ${line.uom_factor_snapshot}` : undefined}
      >
        {line.qty_base ? fmtQty(line.qty_base.replace(/^-/, ''), item?.base_uom_code ?? 'unit', true) : '—'}
      </td>
    </tr>
  );
}

function UnitSelect({
  item,
  value,
  onChange,
  disabled,
  n,
}: {
  item?: ItemFull;
  value: string;
  onChange: (v: string) => void;
  disabled?: boolean;
  n: number;
}) {
  const units = [...(item?.units ?? [])].sort((a, b) => num(b.factor_to_base) - num(a.factor_to_base));
  return (
    <Select aria-label={`יחידה בשורה ${n}`} value={value} onChange={(e) => onChange(e.target.value)} disabled={disabled}>
      {!units.length && <option value="">—</option>}
      {units.map((u) => (
        <option key={u.uom_code} value={u.uom_code}>
          {unitName(u.uom_code, 2)}
        </option>
      ))}
    </Select>
  );
}
