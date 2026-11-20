import { Bookmark } from 'lucide-react';
import { useState } from 'react';
import type { Item as ApiItem } from '@/api/client';
import { ItemPicker } from '@/components/item-picker';
import { Button } from '@/components/ui';
import type { EditResult, Layout, Rack } from './model';
import { reserveSlots } from './tools';

/**
 * Keep a shelf for a product (edit mode, rack panel): the whole rack or one level, for any active
 * catalog item — stocked or not. Reserved slots wait on the map until stock arrives.
 */
export function ReservePanel({ layout, rack, apply }: { layout: Layout; rack: Rack; apply: (r: EditResult) => boolean }) {
  const [item, setItem] = useState<ApiItem | null>(null);
  const [level, setLevel] = useState<number | 'all'>('all');
  const [overwrite, setOverwrite] = useState(false);
  const scope = { level: level === 'all' ? undefined : level, overwrite };
  const where = level === 'all' ? `כל המדף ${rack.code}` : `קומה ${level} במדף ${rack.code}`;
  return (
    <div className="flex flex-col gap-2 border-t border-line pt-4" role="group" aria-label="שמירת מקום למוצר">
      <div className="flex items-center gap-1.5 text-[13px] font-medium text-ink-2">
        <Bookmark className="size-3.5" aria-hidden />
        שמירת מקום למוצר
      </div>
      <p className="text-[13px] text-ink-3">גם למוצר שאין ממנו כרגע במלאי. התאים יחכו לו במפה.</p>
      <ItemPicker value={item?.id ?? null} onChange={setItem} label="מוצר לשמירה" />
      <label className="flex items-center gap-2 text-[14px]">
        <span className="text-ink-2">איפה</span>
        <select
          className="h-9 flex-1 rounded-s border border-control bg-paper px-2 text-[14px]"
          value={String(level)}
          onChange={(e) => setLevel(e.target.value === 'all' ? 'all' : Number(e.target.value))}
          aria-label="היקף השמירה"
        >
          <option value="all">כל המדף</option>
          {Array.from({ length: rack.levels }, (_, i) => i + 1).map((l) => (
            <option key={l} value={l}>
              קומה {l}
            </option>
          ))}
        </select>
      </label>
      <label className="flex items-center gap-2 text-[13px] text-ink-2">
        <input type="checkbox" checked={overwrite} onChange={(e) => setOverwrite(e.target.checked)} />
        גם תאים ששמורים למוצר אחר
      </label>
      <div className="flex flex-wrap gap-2">
        <Button size="s" variant="primary" disabled={!item} onClick={() => item && apply(reserveSlots(layout, rack.id, item.id, scope))}>
          שמור את {where}
        </Button>
        <Button size="s" variant="quiet" onClick={() => apply(reserveSlots(layout, rack.id, null, scope, item?.id))}>
          {item ? 'נקה את השמירה למוצר הזה' : 'נקה שיבוצים כאן'}
        </Button>
      </div>
    </div>
  );
}
