import { ArrowDownToLine, CalendarClock } from 'lucide-react';
import type { Item } from '@/api/client';
import { BidiText } from '@/components/bidi';
import { Button, FilterChip } from '@/components/ui';
import { shortName } from '@/features/explain';
import { ProductThumb } from '@/features/product-icon';
import { cx } from '@/lib/cx';
import { fmtNum } from '@/lib/format';
import type { Coverage, StockState } from '@/lib/stock';

/*
 * The morning check above the items list, in one strip: what needs ordering (one filter, the split
 * by state, one receipt for all of it) and — only when there is any — what is still fine today but
 * runs out within two weeks at the current pace. An item that is already out or low is not repeated
 * in the forecast: its row, at the top of the list, says so.
 */

const STATES: readonly { key: StockState; label: string; fill: string; text: string }[] = [
  { key: 'out', label: 'אזל', fill: 'bg-danger', text: 'text-danger' },
  { key: 'low', label: 'נמוך', fill: 'bg-signal', text: 'text-signal' },
  { key: 'ok', label: 'תקין', fill: 'bg-bag', text: 'text-bag' },
];

const SOON_DAYS = 14;
const MAX_SHOWN = 4;

export type StockRow = { row: Item; stock: StockState };

/** Healthy items that run out within two weeks at the last 30 days' pace, nearest first. */
export function runningOut(rows: readonly StockRow[], coverage: Map<string, Coverage> | null) {
  if (!coverage) return [];
  return rows
    .filter((r) => r.stock === 'ok')
    .map((r) => ({ it: r.row, days: coverage.get(r.row.id)?.daysLeft ?? null }))
    .filter((r): r is { it: Item; days: number } => r.days !== null && r.days < SOON_DAYS)
    .sort((a, b) => a.days - b.days);
}

export function StockStatus({
  counts,
  soon,
  forecast,
  collecting,
  onRetry,
  catSlug,
  active,
  reorderActive,
  onReorder,
  onSelect,
  onOpen,
  onReceipt,
}: {
  /** Products per state in the searched list, before the facets (`GET /items/facets`). */
  counts: Readonly<Record<StockState, number>>;
  /** `runningOut` of every healthy product in the searched list. */
  soon: readonly { it: Item; days: number }[];
  /** Whether `soon` is known. Until it is, the receipt would miss products, so it cannot be made. */
  forecast: 'loading' | 'ready' | 'failed';
  /** The receipt's products are being fetched. */
  collecting: boolean;
  onRetry: () => void;
  catSlug: Map<string, string>;
  /** The stock facet as it stands. */
  active: ReadonlySet<StockState>;
  /** "צריך להזמין" (out + low) is the filter right now. */
  reorderActive: boolean;
  onReorder: () => void;
  onSelect: (key: StockState) => void;
  onOpen: (it: Item) => void;
  /** One receipt for what needs ordering and what runs out soon (the page gathers the ids). */
  onReceipt: () => void;
}) {
  const total = counts.out + counts.low + counts.ok;
  if (!total) return null;
  const only = active.size === 1 ? [...active][0] : null;
  const need = counts.out + counts.low;
  const order = need + soon.length;
  const when = (d: number) => (Math.round(d) <= 1 ? 'עוד יום' : `עוד ${fmtNum(Math.round(d))} ימים`);

  return (
    <section aria-label="מצב המלאי" className="mb-3 rounded-m border border-line bg-paper" data-stock-health="">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-2.5 py-2">
        <FilterChip active={reorderActive} count={need} onClick={onReorder}>
          צריך להזמין
        </FilterChip>
        <div className="flex items-center gap-0.5" role="group" aria-label="סינון לפי מצב מלאי">
          {STATES.map((s) => {
            const on = only === s.key;
            const none = counts[s.key] === 0;
            return (
              <button
                key={s.key}
                type="button"
                aria-pressed={on}
                disabled={none && !on}
                onClick={() => onSelect(s.key)}
                className={cx(
                  'inline-flex h-8 items-center gap-1.5 rounded-s px-2 text-[13px] transition-colors pointer-coarse:h-11',
                  on ? 'bg-mist font-medium text-ink' : 'text-ink-2 hover:bg-mist hover:text-ink',
                  none && !on && 'cursor-default opacity-45 hover:bg-transparent',
                )}
              >
                <span aria-hidden className={cx('size-2 rounded-full', s.fill)} />
                {s.label}
                <span className={cx('tnum font-semibold', counts[s.key] && s.key !== 'ok' ? s.text : 'text-ink')}>{fmtNum(counts[s.key])}</span>
              </button>
            );
          })}
        </div>
        {/* A picture of the buttons beside it; the buttons carry the meaning. */}
        <div aria-hidden className="flex h-1.5 min-w-24 flex-1 basis-32 gap-0.5 overflow-hidden rounded-full bg-mist">
          {STATES.map((s) =>
            counts[s.key] ? (
              <span
                key={s.key}
                className={cx(
                  'h-full motion-safe:transition-[flex-grow,opacity] motion-safe:duration-300',
                  s.fill,
                  only && only !== s.key && 'opacity-30',
                )}
                style={{ flexGrow: counts[s.key], flexBasis: 0, minWidth: 4 }}
              />
            ) : null,
          )}
        </div>
        {order > 0 && (
          <Button size="s" variant="quiet" icon={<ArrowDownToLine className="size-3.5" />} loading={collecting || forecast === 'loading'} disabled={forecast === 'failed'} onClick={onReceipt}>
            {forecast !== 'ready' ? 'צור קבלה' : order === 1 ? 'צור קבלה למוצר' : `צור קבלה ל־${fmtNum(order)} המוצרים`}
          </Button>
        )}
      </div>
      {forecast === 'failed' && (
        <div role="alert" className="flex flex-wrap items-center gap-x-2 gap-y-1 border-t border-line px-3 py-1.5 text-[13px] text-danger">
          לא ניתן לחשב מה ייגמר בשבועיים הקרובים, ולכן אי אפשר ליצור קבלה לכל המוצרים.
          <Button size="s" variant="quiet" onClick={onRetry}>
            נסה שוב
          </Button>
        </div>
      )}
      {forecast !== 'failed' && soon.length > 0 && (
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 border-t border-line px-3 py-1.5" data-runway="">
          <span className="inline-flex items-center gap-1.5 text-[13px] text-ink-2">
            <CalendarClock className="size-4 text-signal" aria-hidden />
            <span id="runway-title">ייגמר בשבועיים הקרובים</span>
          </span>
          <ol aria-labelledby="runway-title" className="flex min-w-0 flex-wrap gap-1">
            {soon.slice(0, MAX_SHOWN).map(({ it, days }) => (
              <li key={it.id}>
                <button
                  type="button"
                  onClick={() => onOpen(it)}
                  className="inline-flex h-8 max-w-[260px] items-center gap-2 rounded-s px-1.5 text-start transition-colors hover:bg-mist pointer-coarse:h-11"
                >
                  <ProductThumb spec={it.spec} categorySlug={catSlug.get(it.category_id)} name={it.name_he} size={24} tag={false} />
                  <span className="truncate text-[13px] font-medium text-ink">
                    <BidiText text={shortName(it.name_he)} />
                  </span>
                  <span className={cx('tnum shrink-0 text-[12.5px] font-medium', days < 7 ? 'text-danger' : 'text-signal')}>{when(days)}</span>
                </button>
              </li>
            ))}
            {soon.length > MAX_SHOWN && (
              <li className="grid place-items-center px-2 text-[12.5px] text-ink-2">
                ועוד <span className="tnum">{soon.length - MAX_SHOWN}</span>
              </li>
            )}
          </ol>
        </div>
      )}
    </section>
  );
}
