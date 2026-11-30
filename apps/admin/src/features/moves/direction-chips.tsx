import { ArrowDownToLine, ArrowUpFromLine } from 'lucide-react';
import { FilterChip } from '@/components/ui';

export type Direction = 'in' | 'out';

/**
 * "Only what came in" / "only what went out", on the loaded moves. Investigating missing stock
 * starts with what left, so this narrows the ledger or a stock card in one click; the chip that is
 * on clears itself when chosen again.
 */
export function DirectionChips({
  value,
  onChange,
  counts,
}: {
  value: Direction | null;
  onChange: (d: Direction | null) => void;
  counts: { in: number; out: number };
}) {
  return (
    <div className="flex flex-wrap gap-2" role="group" aria-label="כיוון התנועה">
      <FilterChip active={value === 'in'} count={counts.in} onClick={() => onChange(value === 'in' ? null : 'in')}>
        <ArrowDownToLine className="size-3.5" aria-hidden />
        נכנס
      </FilterChip>
      <FilterChip active={value === 'out'} count={counts.out} onClick={() => onChange(value === 'out' ? null : 'out')}>
        <ArrowUpFromLine className="size-3.5" aria-hidden />
        יצא
      </FilterChip>
    </div>
  );
}
