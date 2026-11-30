import { History } from 'lucide-react';
import { useCallback, useState } from 'react';
import { BidiText } from '@/components/bidi';
import type { Item } from '@/features/warehouse/model';
import { cx } from '@/lib/cx';
import { fmtCells } from '@/lib/format';

// Owners look up the same handful of products every day, so the empty search offers the last few.
// Kept per device: what one person looks for says nothing about what the next one will.
const RECENT_KEY = 'pplus.warehouse.recent.v1';
const RECENT_MAX = 5;

function readRecent(): string[] {
  try {
    const raw = JSON.parse(localStorage.getItem(RECENT_KEY) ?? '[]') as unknown;
    return Array.isArray(raw) ? raw.filter((x): x is string => typeof x === 'string').slice(0, RECENT_MAX) : [];
  } catch {
    return [];
  }
}

/** The last products looked up on the map, on this device (newest first). */
export function useRecentSearches(items: Item[]) {
  const [ids, setIds] = useState<string[]>(readRecent);
  const remember = useCallback((id: string) => {
    setIds((cur) => {
      const next = [id, ...cur.filter((x) => x !== id)].slice(0, RECENT_MAX);
      try {
        localStorage.setItem(RECENT_KEY, JSON.stringify(next));
      } catch {
        /* private window: the list lasts for this visit */
      }
      return next;
    });
  }, []);
  // Items deleted from the catalogue since drop out silently.
  const byId = new Map(items.map((i) => [i.id, i]));
  const recent = ids.map((id) => byId.get(id)).filter((i): i is Item => !!i);
  return { recent, remember };
}

/** The recent list, shown under the empty search field while it has focus. */
export function RecentSearchList({
  items,
  active,
  slotCount,
  onPick,
  onHover,
}: {
  items: Item[];
  active: number;
  slotCount: Map<string, number>;
  onPick: (it: Item) => void;
  onHover: (i: number) => void;
}) {
  return (
    <div className="wh-float anim-pop absolute inset-x-0 top-[3.25rem] z-20 p-1">
      <p className="flex items-center gap-1.5 px-3 pt-1.5 pb-1 text-[12.5px] font-medium text-ink-2">
        <History className="size-3.5" aria-hidden />
        חיפשת לאחרונה
      </p>
      <ul id="wh-search-list" role="listbox" aria-label="חיפושים אחרונים">
        {items.map((it, i) => (
          <li
            key={it.id}
            role="option"
            aria-selected={i === active}
            // mousedown, not click: the input's blur would close the list first.
            onMouseDown={(e) => {
              e.preventDefault();
              onPick(it);
            }}
            onMouseEnter={() => onHover(i)}
            className={cx('flex min-h-11 cursor-pointer items-center gap-3 rounded-s px-3 py-1.5', i === active && 'bg-mist')}
          >
            <span className="min-w-0 flex-1 truncate text-[14px] text-ink">
              <BidiText text={it.name} />
            </span>
            {it.low && <span className="size-2 shrink-0 rounded-full bg-signal" title="מלאי נמוך" aria-label="מלאי נמוך" />}
            <span className="tnum shrink-0 text-[13px] text-ink-2">
              {slotCount.get(it.id) ? fmtCells(slotCount.get(it.id)!) : 'לא משובץ'}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}
