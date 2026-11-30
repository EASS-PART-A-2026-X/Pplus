import { ArrowUpFromLine } from 'lucide-react';
import { BidiText } from '@/components/bidi';
import { Section } from '@/features/warehouse/inspector';
import type { Placement } from '@/features/warehouse/model';
import { fmtCells, fmtQty } from '@/lib/format';

const SHOWN = 12;

/**
 * Products with more stock than their cells hold: the pallets sitting in the aisle. The cell panel
 * says so for one cell; this lists them all, worst first, with how many more cells each needs.
 */
export function OverflowAlert({
  rows,
  capacity,
  onHighlight,
}: {
  rows: Placement[];
  capacity: number;
  onHighlight: (id: string) => void;
}) {
  if (!rows.length) return null;
  const sorted = [...rows].sort((a, b) => b.overflow - a.overflow);
  return (
    <Section icon={ArrowUpFromLine} title="לא נכנס בתאים שלו" label="מוצרים שחורגים מהתאים שלהם">
      <p className="px-3 pb-2 text-[12.5px] text-ink-2">יש במלאי יותר ממה שהתאים המשובצים מחזיקים. שבצו להם תאים נוספים.</p>
      <ul className="pb-1">
        {sorted.slice(0, SHOWN).map(({ item, overflow }) => {
          const more = Math.max(1, Math.ceil(overflow / Math.max(1, capacity)));
          return (
            <li key={item.id} className="border-t border-line">
              <button
                type="button"
                onClick={() => onHighlight(item.id)}
                title="הצג במפה"
                className="flex min-h-11 w-full items-center gap-3 px-3 text-start hover:bg-mist"
              >
                <span className="min-w-0 flex-1 truncate text-[14px]">
                  <BidiText text={item.name} />
                </span>
                <span className="tnum shrink-0 text-[12.5px] text-signal">
                  +{fmtQty(overflow, item.unit, true)} · חסרים {fmtCells(more)}
                </span>
              </button>
            </li>
          );
        })}
        {sorted.length > SHOWN && <li className="border-t border-line px-3 py-2.5 text-[13px] text-ink-2">ועוד {sorted.length - SHOWN}</li>}
      </ul>
    </Section>
  );
}
