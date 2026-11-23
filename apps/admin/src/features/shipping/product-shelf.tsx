import { Search } from 'lucide-react';
import { useMemo, useState } from 'react';
import type { Item } from '@/api/client';

/** The active products matching a search (every word must appear in the name or the SKU). */
export function useProductShelf(items: Item[] | undefined) {
  const [q, setQ] = useState('');
  const shelf = useMemo(() => {
    const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
    return (items ?? []).filter((i) => i.is_active && words.every((w) => `${i.name_he} ${i.sku}`.toLowerCase().includes(w)));
  }, [items, q]);
  return { q, setQ, shelf };
}

export function ShelfSearch({ value, onChange, className = 'w-[min(320px,100%)]' }: { value: string; onChange: (q: string) => void; className?: string }) {
  return (
    <label className={`relative block ${className}`}>
      <span className="sr-only">חיפוש מוצר להעמסה</span>
      <Search className="pointer-events-none absolute start-2.5 top-2.5 size-4 text-ink-3" />
      <input
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder="מוצר להעמסה: מידה, צבע או מק״ט"
        className="h-9 w-full rounded-s border border-control bg-paper ps-8 pe-3 text-[13.5px] placeholder:text-ink-3"
      />
    </label>
  );
}
