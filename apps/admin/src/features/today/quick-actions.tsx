import { ArrowDownToLine, SlidersHorizontal, Truck } from 'lucide-react';
import { Link } from 'react-router';
import { cx } from '@/lib/cx';
import { DOC_KIND } from '@/lib/labels';

const ACTIONS = [
  { kind: 'receipt', icon: ArrowDownToLine, primary: true },
  { kind: 'shipment', icon: Truck, primary: false },
  { kind: 'adjustment', icon: SlidersHorizontal, primary: false },
] as const;

/**
 * The three documents the owner opens every morning, one tap from home instead of a detour through
 * the sidebar. A row of buttons beside the title on a laptop; three equal tiles under it on a phone,
 * where they sit under the thumb.
 */
export function QuickActions() {
  return (
    <nav aria-label="פעולות מהירות" className="grid w-full grid-cols-3 gap-2 md:flex md:w-auto" data-testid="today-quick-actions">
      {ACTIONS.map(({ kind, icon: Icon, primary }) => (
        <Link
          key={kind}
          to={`${DOC_KIND[kind].path}/new`}
          className={cx(
            'inline-flex items-center justify-center gap-2 rounded-s border text-[14px] font-medium transition-colors',
            'h-14 flex-col gap-1 text-[13px] md:h-10 md:flex-row md:gap-2 md:px-4 md:text-[14px] pointer-coarse:md:h-11',
            primary
              ? 'border-bag bg-bag text-on-accent hover:border-bag-hover hover:bg-bag-hover'
              : 'border-control bg-paper text-ink hover:bg-mist',
          )}
        >
          <Icon className="size-[18px] shrink-0" aria-hidden />
          {DOC_KIND[kind].post}
        </Link>
      ))}
    </nav>
  );
}
