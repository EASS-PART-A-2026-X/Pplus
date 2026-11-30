import type { ReactNode } from 'react';
import { NavLink, useNavigate } from 'react-router';
import { usePathEnabled } from '@/lib/capability-gate';
import { cx } from '@/lib/cx';

/** A small count pinned to the icon of a phone tab, so the sidebar's warnings survive on a phone. */
export function TabBadge({ n, tone, label }: { n: number; tone: 'signal' | 'neutral'; label: string }) {
  if (!n) return null;
  return (
    <span
      aria-label={label}
      className={cx(
        'tnum absolute top-2 start-[calc(50%+6px)] inline-flex h-4 min-w-4 items-center justify-center rounded-full px-1 text-[10.5px] leading-none font-semibold',
        tone === 'signal' ? 'bg-signal text-on-accent' : 'bg-ink-2 text-paper',
      )}
    >
      {n > 99 ? '99+' : n}
    </span>
  );
}

type SheetItem = { to: string; label: string; icon: ReactNode; badge?: number; tone?: 'signal' | 'neutral'; badgeTitle?: string };
type SheetGroup = { id: string; label?: string; items: SheetItem[] };

/** The sidebar leaves its first and last groups unnamed; on the sheet every group needs a heading. */
const GROUP_LABEL: Record<string, string> = { main: 'מסכים', docs: 'פעולות', records: 'רשומות', system: 'מערכת' };

const CREATES: readonly [label: string, to: string][] = [
  ['משלוח', '/shipments/new'],
  ['התאמה', '/adjustments/new'],
  ['העברה', '/transfers/new'],
  ['מוצר', '/items/new'],
];

/**
 * The phone's "more" sheet: a row of "new document" buttons (a new receipt is already a tab), then
 * the sidebar's own groups as 48 px rows, without the screens the tab bar already shows.
 */
export function MoreSheet({ groups, hide, onClose }: { groups: readonly SheetGroup[]; hide: readonly string[]; onClose: () => void }) {
  const enabled = usePathEnabled();
  const navigate = useNavigate();
  const creates = CREATES.filter(([, to]) => enabled(to));
  const visible = groups.map((g) => ({ ...g, items: g.items.filter((it) => !hide.includes(it.to)) })).filter((g) => g.items.length);
  return (
    <div className="max-h-[70dvh] overflow-y-auto">
      <section aria-labelledby="more-new" className="mb-4">
        <h3 id="more-new" className="px-1 pb-1.5 text-[12.5px] font-medium text-ink-2">
          פתח מסמך חדש
        </h3>
        <div className="flex flex-wrap gap-2">
          {creates.map(([label, to]) => (
            <button
              key={to}
              type="button"
              onClick={() => {
                onClose();
                navigate(to);
              }}
              className="inline-flex h-11 items-center gap-1.5 rounded-s border border-control px-3.5 text-[14px] font-medium text-ink active:bg-mist"
            >
              <span aria-hidden className="text-bag">
                +
              </span>
              {label}
            </button>
          ))}
        </div>
      </section>
      {visible.map((g) => {
        const head = `more-${g.id}`;
        return (
          <section key={g.id} aria-labelledby={head} className="mb-4 last:mb-0">
            <h3 id={head} className="px-1 pb-1.5 text-[12.5px] font-medium text-ink-2">
              {g.label ?? GROUP_LABEL[g.id] ?? ''}
            </h3>
            <ul className="divide-y divide-line overflow-hidden rounded-m border border-line">
              {g.items.map((it) => (
                <li key={it.to}>
                  <NavLink
                    to={it.to}
                    className={({ isActive }) =>
                      cx(
                        'flex h-12 items-center gap-3 px-3.5 text-[15px] [&_svg]:size-5 [&_svg]:shrink-0 [&_svg]:stroke-[1.75]',
                        isActive ? 'bg-bag-tint font-semibold text-bag' : 'text-ink active:bg-mist [&_svg]:text-ink-2',
                      )
                    }
                  >
                    {it.icon}
                    <span className="flex-1">{it.label}</span>
                    {!!it.badge && (
                      <span
                        className={cx(
                          'tnum rounded-s px-1.5 text-[12px] font-semibold',
                          it.tone === 'signal' ? 'bg-signal-tint text-signal' : 'bg-mist text-ink-2',
                        )}
                        title={it.badgeTitle}
                      >
                        {it.badge}
                      </span>
                    )}
                  </NavLink>
                </li>
              ))}
            </ul>
          </section>
        );
      })}
    </div>
  );
}
