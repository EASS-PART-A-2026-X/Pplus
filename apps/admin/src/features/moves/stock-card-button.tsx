import { History } from 'lucide-react';

/**
 * Opens a product's stock card from its ledger row, in place and keeping the date range. The
 * product name next to it still leads to the product page. It shows on the row under the pointer
 * (or with keyboard focus) only, so a column of identical icons does not compete with the data.
 */
export function StockCardButton({ itemName, onOpen }: { itemName: string; onOpen: () => void }) {
  return (
    <button
      type="button"
      onClick={onOpen}
      aria-label={`פתח כרטסת: ${itemName}`}
      title="פתח כרטסת של המוצר"
      className="inline-flex size-7 shrink-0 items-center justify-center rounded-s text-ink-3 opacity-0 transition-[opacity,color,background-color] group-hover:opacity-100 hover:bg-mist hover:text-bag focus-visible:opacity-100 pointer-coarse:size-11 pointer-coarse:opacity-100"
    >
      <History className="size-4" aria-hidden />
    </button>
  );
}
