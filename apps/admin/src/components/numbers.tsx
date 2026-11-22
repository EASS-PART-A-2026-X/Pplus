import { ArrowLeftRight } from 'lucide-react';
import { useEffect, useState } from 'react';
import { cx } from '@/lib/cx';
import { convertQty, fmtDelta, fmtNum, nextUnit, unitLadder, unitName, type UnitFactor } from '@/lib/format';

/* Numbers with context (G-7): a figure next to its previous period, a quantity in any of its units. */

/**
 * "▲12% מול 30 יום קודמים". `good` says which way is good news: `up` (shipments) colours a rise
 * green and a fall red, `down` (returns, days out of stock) the other way, `none` keeps it grey.
 *
 *   <Delta current={30} previous={26} vs="מול 30 יום קודמים" />
 */
export function Delta({
  current,
  previous,
  good = 'up',
  vs,
  className,
}: {
  current: number;
  previous: number;
  good?: 'up' | 'down' | 'none';
  vs?: string;
  className?: string;
}) {
  const d = fmtDelta(current, previous);
  const tone =
    d.dir === 'flat' || good === 'none'
      ? 'text-ink-2'
      : (d.dir === 'up') === (good === 'up')
        ? 'text-bag'
        : 'text-danger';
  const spoken =
    d.dir === 'flat'
      ? 'ללא שינוי'
      : d.pct === null
        ? d.text === 'חדש'
          ? 'חדש, לא היה בתקופה הקודמת'
          : d.text
        : `${d.dir === 'up' ? 'עלייה' : 'ירידה'} של ${d.text.slice(1)}`;
  return (
    <span
      data-delta={d.dir}
      className={cx('inline-flex items-baseline gap-1 text-[12.5px]', className)}
      title={`בתקופה הקודמת: ${fmtNum(previous)}`}
    >
      <span aria-hidden className={cx('ltr tnum font-medium whitespace-nowrap', tone)}>
        {d.text}
      </span>
      <span className="sr-only">{spoken}</span>
      {vs && <span className="text-ink-3">{vs}</span>}
    </span>
  );
}

const PREF = 'pplus.unit.';

/**
 * The unit a person chose to see a figure in, remembered per device under `key` (one key per
 * screen part, e.g. `item-kpis`). Falls back when the remembered unit is not one of `units`.
 *
 *   const [unit, setUnit] = useUnitPref('item-kpis', item.display_uom_code, item.units);
 */
export function useUnitPref(key: string, fallback: string, units?: readonly UnitFactor[]) {
  const [unit, setUnit] = useState<string>(() => {
    try {
      return localStorage.getItem(PREF + key) ?? fallback;
    } catch {
      return fallback;
    }
  });
  useEffect(() => {
    try {
      localStorage.setItem(PREF + key, unit);
    } catch {
      /* per-device convenience only */
    }
  }, [key, unit]);
  const valid = !units || units.some((u) => u.uom_code === unit) ? unit : fallback;
  return [valid, setUnit] as const;
}

/**
 * A small control that cycles the shown unit through the item's units (יח׳ → גליל → קרטון).
 * Renders nothing when the item has a single unit.
 *
 *   <UnitToggle units={item.units} value={unit} onChange={setUnit} />
 */
export function UnitToggle({
  units,
  value,
  onChange,
  className,
}: {
  units: readonly UnitFactor[];
  value: string;
  onChange: (code: string) => void;
  className?: string;
}) {
  const ladder = unitLadder(units);
  if (ladder.length < 2) return null;
  const next = nextUnit(units, value);
  return (
    <button
      type="button"
      data-unit-toggle
      onClick={(e) => {
        e.stopPropagation();
        onChange(next);
      }}
      // Starts with the unit on the button (WCAG 2.5.3, label in name).
      aria-label={`${unitName(value, 2)}: מוצג ביחידה הזו. החלף ל${unitName(next, 2)}`}
      title={`הצג ב${unitName(next, 2)}`}
      className={cx(
        'inline-flex h-6 items-center gap-1 rounded-s border border-line px-1.5 text-[12.5px] font-medium text-ink-2 transition-colors hover:border-line-strong hover:bg-mist hover:text-ink',
        className,
      )}
    >
      {unitName(value, 2)}
      <ArrowLeftRight className="size-3" aria-hidden />
    </button>
  );
}

/**
 * A base quantity shown in a chosen unit; clicking the unit switches to the next one. Controlled
 * (`unit` + `onUnitChange`, e.g. one toggle for a KPI row) or on its own (`defaultUnit`).
 *
 *   <UnitQty qtyBase={num(item.stat.available)} units={item.units} defaultUnit={item.display_uom_code} />
 */
export function UnitQty({
  qtyBase,
  units,
  unit,
  defaultUnit,
  onUnitChange,
  short = true,
  className,
}: {
  qtyBase: number;
  units: readonly UnitFactor[];
  unit?: string;
  defaultUnit?: string;
  onUnitChange?: (code: string) => void;
  short?: boolean;
  className?: string;
}) {
  const [own, setOwn] = useState(defaultUnit ?? unitLadder(units)[0]?.uom_code ?? 'unit');
  const code = unit ?? own;
  const f = units.find((u) => u.uom_code === code)?.factor_to_base ?? 1;
  const v = Math.round(convertQty(qtyBase, f) * 1000) / 1000;
  const set = (c: string) => (onUnitChange ? onUnitChange(c) : setOwn(c));
  const canSwitch = unitLadder(units).length > 1;
  return (
    <span className={cx('inline-flex items-baseline gap-[0.3em] tnum', className)}>
      <span className={cx(v < 0 && 'text-danger')}>{fmtNum(v)}</span>
      {canSwitch ? (
        <button
          type="button"
          data-unit-toggle
          onClick={(e) => {
            e.stopPropagation();
            set(nextUnit(units, code));
          }}
          aria-label={`${fmtNum(v)} ${unitName(code, v)}. החלף ל${unitName(nextUnit(units, code), 2)}`}
          title={`הצג ב${unitName(nextUnit(units, code), 2)}`}
          className="qty-unit rounded-s underline decoration-dotted decoration-line-strong underline-offset-4 hover:bg-bag-tint hover:text-bag hover:decoration-bag"
        >
          {unitName(code, v, short)}
        </button>
      ) : (
        <span className="qty-unit">{unitName(code, v, short)}</span>
      )}
    </span>
  );
}
