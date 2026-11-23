import { MoveHorizontal, Minus, Plus, Trash2 } from 'lucide-react';
import type { Item, ItemFull } from '@/api/client';
import type { Line } from '@/features/documents/lines';
import { shortName } from '@/features/explain';
import { ProductThumb } from '@/features/product-icon';
import { fmtNum, num, unitName } from '@/lib/format';
import { kgText } from './fleet-parts';
import { netWeight, qtyBaseOf, type TruckSummary, type Units } from './truck-summary';

export interface PalletDetailsProps {
  line: Line;
  item: Item | ItemFull | undefined;
  units: Units;
  editable: boolean;
  /** The trucks of the shipment, for "move to". */
  trucks: TruckSummary[];
  onQty: (lineKey: string, qty: string) => void;
  onRemove: (lineKey: string) => void;
  onMove: (lineKey: string, vehicleId: string) => void;
  /** The details are finished with (Enter, Escape, or after a remove / move). */
  onDone: () => void;
}

/** A pallet's details: product, weight, quantity, move to another truck, remove. */
export function PalletDetails({ line, item, units, editable, trucks, onQty, onRemove, onMove, onDone }: PalletDetailsProps) {
  return (
    <>
      <div className="mb-2 flex items-center gap-2">
        {item && <ProductThumb spec={item.spec as never} name={item.name_he} size={28} />}
        <div className="min-w-0">
          <div className="truncate text-[14px] font-semibold">{item ? shortName(item.name_he) : ''}</div>
          <div className="tnum text-[12px] text-ink-3">{kgText((qtyBaseOf(line, units) * (netWeight(units.get(line.item_id ?? '')) ?? 0)) / 1000)}</div>
        </div>
      </div>
      {editable ? (
        <>
          <div className="flex items-center gap-2">
            <span className="inline-flex items-center overflow-hidden rounded-s border border-control">
              <button type="button" className="grid size-9 place-items-center text-ink-2 hover:bg-mist" aria-label="פחות" onClick={() => (num(line.qty) > 1 ? onQty(line.key, String(num(line.qty) - 1)) : (onRemove(line.key), onDone()))}>
                <Minus className="size-4" />
              </button>
              <input
                dir="ltr"
                inputMode="numeric"
                aria-label="כמות"
                className="tnum h-9 w-14 border-x border-line bg-transparent text-center text-[15px] font-semibold outline-none"
                value={line.qty}
                onChange={(e) => onQty(line.key, e.target.value.replace(/[^\d.]/g, ''))}
                onKeyDown={(e) => (e.key === 'Enter' || e.key === 'Escape') && onDone()}
              />
              <button type="button" className="grid size-9 place-items-center text-ink-2 hover:bg-mist" aria-label="עוד" onClick={() => onQty(line.key, String(num(line.qty) + 1))}>
                <Plus className="size-4" />
              </button>
            </span>
            <span className="text-[13px] text-ink-2">{unitName(line.uom_code, num(line.qty))}</span>
            <button type="button" className="ms-auto grid size-9 place-items-center rounded-s text-danger hover:bg-danger-tint" aria-label="הורד מהמשאית" onClick={() => (onRemove(line.key), onDone())}>
              <Trash2 className="size-4" />
            </button>
          </div>
          {trucks.length > 1 && (
            <div className="mt-3 flex flex-wrap gap-1.5">
              {trucks.map((t) =>
                t.vehicle.id === line.vehicle_id ? null : (
                  <button key={t.vehicle.id} type="button" className="inline-flex h-8 items-center gap-1.5 rounded-s border border-line px-2 text-[12.5px] hover:border-bag hover:text-bag" onClick={() => (onMove(line.key, t.vehicle.id), onDone())}>
                    <MoveHorizontal className="size-3.5" />
                    העבר ל{t.vehicle.name}
                  </button>
                ),
              )}
            </div>
          )}
        </>
      ) : (
        <div className="tnum text-[14px]">
          {fmtNum(line.qty)} {unitName(line.uom_code, num(line.qty))}
        </div>
      )}
    </>
  );
}
