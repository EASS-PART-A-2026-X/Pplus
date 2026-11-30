import { Copy } from 'lucide-react';
import { Link } from 'react-router';
import type { Item } from '@/api/client';
import { BidiText } from '@/components/bidi';
import { Button } from '@/components/ui';
import { shortName } from '@/features/explain';
import { ProductThumb } from '@/features/product-icon';
import { cleanSize } from '@/lib/item-suggest';

const MAX_SHOWN = 4;
const same = (a: unknown, b: string) => (typeof a === 'string' || typeof a === 'number') && Number(a) === Number(b);

/**
 * Active products with the size being typed (either way round) and, when a
 * thickness is given, that thickness too. Shown before the item exists, so a duplicate is caught here.
 */
export function SimilarItems({
  items,
  w,
  h,
  micron,
  catSlug,
  onCopy,
}: {
  items: readonly Item[] | undefined;
  w: string;
  h: string;
  micron: string;
  catSlug: Map<string, string>;
  onCopy: (id: string) => void;
}) {
  const W = cleanSize(w);
  const H = cleanSize(h);
  const M = cleanSize(micron);
  if (!items || !W || !H) return null;
  const hits = items.filter((it) => {
    if (!it.is_active) return false;
    const s = it.spec as Record<string, unknown>;
    const size = (same(s.size_w_cm, W) && same(s.size_h_cm, H)) || (same(s.size_w_cm, H) && same(s.size_h_cm, W));
    return size && (!M || same(s.micron, M));
  });
  if (!hits.length) return null;
  const shown = hits.slice(0, MAX_SHOWN);
  const what = `${W}×${H}${M ? `, ${M} מיקרון` : ''}`;
  return (
    <div
      role="status"
      aria-label="מוצרים דומים שכבר קיימים"
      className="rounded-m border border-signal/40 bg-signal-tint/60 px-4 py-3 sm:col-span-2"
      data-lookalikes=""
    >
      <p className="text-[13.5px] text-ink">
        {hits.length === 1 ? 'כבר יש מוצר אחד במידה ' : `כבר יש ${hits.length} מוצרים במידה `}
        <span className="ltr tnum font-medium">{what}</span>. בדוק שהמוצר לא קיים לפני שתיצור אותו.
      </p>
      <ul className="mt-2 divide-y divide-line/70">
        {shown.map((it) => (
          <li key={it.id} className="flex items-center gap-3 py-1.5">
            <ProductThumb spec={it.spec} categorySlug={catSlug.get(it.category_id)} name={it.name_he} size={28} tag={false} />
            <div className="min-w-0 flex-1">
              <Link to={`/items/${it.id}`} className="block truncate text-[13.5px] font-medium text-ink hover:text-bag hover:underline">
                <BidiText text={shortName(it.name_he)} />
              </Link>
              <span className="ltr tnum text-[12px] text-ink-3">{it.sku}</span>
            </div>
            <Button type="button" size="s" variant="quiet" icon={<Copy className="size-3.5" />} onClick={() => onCopy(it.id)}>
              שכפל ממנו
            </Button>
          </li>
        ))}
      </ul>
      {hits.length > shown.length && (
        <p className="mt-1 text-[12.5px] text-ink-2">
          ועוד <span className="tnum">{hits.length - shown.length}</span>. חפש <span className="ltr tnum">{W}×{H}</span> ברשימת המוצרים.
        </p>
      )}
    </div>
  );
}
