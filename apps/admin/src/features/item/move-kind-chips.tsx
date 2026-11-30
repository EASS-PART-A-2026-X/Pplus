import type { Move } from '@/api/client';
import { FilterChip } from '@/components/ui';
import { DOC_KIND } from '@/lib/labels';

export type MoveKind = 'all' | 'receipt' | 'shipment' | 'adjustment' | 'transfer';

/**
 * One chip per document kind present, with its count, so "when did we last receive this?" doesn't
 * mean scrolling through a year of shipments. With a single kind there is nothing to filter.
 */
export function MoveKindChips({
  moves,
  value,
  onChange,
}: {
  moves: readonly Move[];
  value: MoveKind;
  onChange: (k: MoveKind) => void;
}) {
  const counts = new Map<string, number>();
  for (const m of moves) counts.set(m.document_kind, (counts.get(m.document_kind) ?? 0) + 1);
  const kinds = (['receipt', 'shipment', 'adjustment', 'transfer'] as const).filter((k) => counts.get(k));
  if (kinds.length < 2) return null;
  return (
    <div role="group" aria-label="סנן תנועות לפי סוג" className="mb-3 flex flex-wrap gap-2">
      <FilterChip active={value === 'all'} count={moves.length} onClick={() => onChange('all')}>
        הכל
      </FilterChip>
      {kinds.map((k) => (
        <FilterChip key={k} active={value === k} count={counts.get(k)} onClick={() => onChange(value === k ? 'all' : k)}>
          {DOC_KIND[k].many}
        </FilterChip>
      ))}
    </div>
  );
}
