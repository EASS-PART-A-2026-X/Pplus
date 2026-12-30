import * as P from '@radix-ui/react-popover';
import { Search, SlidersHorizontal, X } from 'lucide-react';
import type { ReactNode } from 'react';
import type { ActiveFilter, TableState } from '@/components/data-table';
import { Button, Input } from '@/components/ui';
import { cx } from '@/lib/cx';

export type SegmentOption<V extends string | null> = { value: V; label: ReactNode; title?: string };

/**
 * A quiet segmented control: a mist track with the chosen segment lifted onto paper. Used for the
 * document kind and the rows / documents view, so the default state ("all", "documents") does not
 * shout the way a solid dark chip does.
 */
export function Segmented<V extends string | null>({
  label,
  value,
  options,
  onChange,
  disabled,
  title,
  className,
}: {
  label: string;
  value: V;
  options: SegmentOption<V>[];
  onChange: (v: V) => void;
  disabled?: boolean;
  title?: string;
  className?: string;
}) {
  return (
    <div
      role="group"
      aria-label={label}
      title={title}
      className={cx('inline-flex h-10 items-stretch gap-0.5 rounded-s bg-mist p-1 pointer-coarse:h-11', className)}
    >
      {options.map((o) => {
        const on = o.value === value;
        return (
          <button
            key={o.value ?? 'all'}
            type="button"
            aria-pressed={on}
            disabled={disabled}
            title={o.title}
            onClick={() => onChange(o.value)}
            className={cx(
              'inline-flex flex-1 items-center justify-center gap-1.5 rounded-[3px] px-3 text-[13px] font-medium whitespace-nowrap transition-colors disabled:cursor-not-allowed',
              on
                ? 'bg-paper text-ink shadow-[0_1px_2px_rgba(22,32,42,0.14)] ring-1 ring-line-strong'
                : 'text-ink-2 hover:text-ink disabled:hover:text-ink-2',
            )}
          >
            {o.label}
          </button>
        );
      })}
    </div>
  );
}

/**
 * The ledger's one filter bar (ADM-P1-3). Wide: search, product, kind, "סינון" (dates and direction)
 * and, at the far end, the rows / documents view, all on one line. Phone: search beside "סינון",
 * the kinds under it; the product and the view move into the "סינון" panel. Active filters show as
 * removable chips only while there are any.
 */
export function MovesToolbar({
  t,
  phone,
  kind,
  picker,
  view,
  dates,
  panel,
  panelCount,
  activeFilters,
  onClearAll,
}: {
  t: TableState;
  phone: boolean;
  kind: ReactNode;
  /** The product picker (on a phone, inside the panel). */
  picker: ReactNode;
  /** The rows / documents control (on a phone, inside the panel). */
  view: ReactNode;
  /** Inline date range (wide only; on a phone the dates live in the panel). */
  dates?: ReactNode;
  /** Direction (and on a phone the dates). */
  panel: ReactNode;
  /** Filters set inside the panel, for the badge on its button. */
  panelCount: number;
  activeFilters: ActiveFilter[];
  /** Clears every filter (the URL ones and the direction), keeping the view. */
  onClearAll: () => void;
}) {
  const search = (
    <div className={cx('relative min-w-0', phone ? 'flex-1' : 'min-w-56 flex-1')}>
      <Search className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-ink-2" aria-hidden />
      <Input
        type="search"
        data-page-filter
        value={t.q}
        onChange={(e) => t.setQ(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape' && t.q) {
            e.preventDefault();
            e.stopPropagation();
            t.setQ('');
          }
        }}
        placeholder="מספר מסמך, שותף או מוצר"
        aria-label="חיפוש בתנועות"
        className="ps-9 [&::-webkit-search-cancel-button]:hidden"
      />
      {!phone && (
        <span className="pointer-events-none absolute end-2.5 top-1/2 -translate-y-1/2">
          <kbd className="kbd">/</kbd>
        </span>
      )}
    </div>
  );

  const filters = (
    <P.Root>
      <P.Trigger asChild>
        <button
          type="button"
          // The badge is visual; the name stays "סינון" (WCAG 2.5.3) and the count is described.
          aria-describedby={panelCount ? 'mv-filter-count' : undefined}
          className={cx(
            'inline-flex h-10 shrink-0 items-center gap-1.5 rounded-s border px-3 text-[14px] font-medium whitespace-nowrap transition-colors pointer-coarse:h-11 data-[state=open]:bg-mist',
            panelCount ? 'border-ink text-ink' : 'border-control bg-paper text-ink hover:bg-mist',
          )}
        >
          <SlidersHorizontal className="size-4" aria-hidden />
          סינון
          {panelCount > 0 && (
            <span id="mv-filter-count" className="tnum inline-flex size-5 items-center justify-center rounded-full bg-ink text-[11.5px] text-on-accent">
              <span className="sr-only">פעילים: </span>
              {panelCount}
            </span>
          )}
        </button>
      </P.Trigger>
      <P.Portal>
        <P.Content
          align={phone ? 'end' : 'start'}
          sideOffset={6}
          collisionPadding={12}
          className="anim-pop z-50 w-[min(380px,calc(100vw-24px))] rounded-m border border-line bg-paper p-4 shadow-float"
        >
          <div className="flex flex-col gap-4">
            {phone && (
              <>
                <PanelSection title="מוצר לכרטסת">{picker}</PanelSection>
                <PanelSection title="תצוגה">{view}</PanelSection>
              </>
            )}
            {panel}
          </div>
        </P.Content>
      </P.Portal>
    </P.Root>
  );

  return (
    <div className="mb-4 flex flex-col gap-2.5">
      {phone ? (
        <>
          <div className="flex items-center gap-2">
            {search}
            {filters}
          </div>
          {kind}
        </>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-2">
            {search}
            <div className="w-60 shrink-0">{picker}</div>
            {dates}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {kind}
            <div role="group" aria-label="תצוגה וסינון" className="flex items-center gap-2">
              {view}
              {filters}
            </div>
          </div>
        </>
      )}
      {activeFilters.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex flex-wrap items-center gap-2" role="group" aria-label="סינונים פעילים">
            {activeFilters.map((f) => (
              <span
                key={f.param ?? f.label}
                className="inline-flex h-7 items-center gap-0.5 rounded-s bg-bag-tint ps-2.5 pe-0.5 text-[12.5px] font-medium text-bag pointer-coarse:h-9"
              >
                {f.label}
                <button
                  type="button"
                  aria-label={`הסר סינון: ${f.label}`}
                  title="הסר"
                  className="inline-flex size-6 items-center justify-center rounded-s hover:bg-bag/10 pointer-coarse:size-8"
                  onClick={() => (f.onRemove ? f.onRemove() : f.param && t.setFilter(f.param, null))}
                >
                  <X className="size-3.5" aria-hidden />
                </button>
              </span>
            ))}
          </div>
          {(activeFilters.length > 1 || t.activeCount > 1) && (
            <Button variant="quiet" size="s" className="!h-7 !px-2 underline" onClick={onClearAll}>
              נקה הכול
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

export function PanelSection({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-2">
      <h3 className="text-[12.5px] font-medium text-ink-2">{title}</h3>
      {children}
    </section>
  );
}
