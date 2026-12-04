import * as T from '@radix-ui/react-tabs';
import { ChevronLeft } from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { cx } from '@/lib/cx';

/**
 * The tab strip. On a phone it can run past the screen edge; while there is more to scroll to,
 * a fade and a chevron sit on that edge (the left one in RTL, where scrolling starts at the right)
 * and the chevron scrolls the strip on.
 */
export function ScrollTabList({ label, children }: { label: string; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [more, setMore] = useState(false);

  const measure = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    // scrollLeft is 0 at the start and negative while scrolled, in RTL.
    setMore(Math.abs(el.scrollLeft) + el.clientWidth < el.scrollWidth - 2);
  }, []);

  useEffect(() => {
    measure();
    const el = ref.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [measure]);

  return (
    <div className="relative">
      <T.List
        ref={ref}
        aria-label={label}
        onScroll={measure}
        className={cx(
          'no-print -mx-4 mb-6 flex gap-1 overflow-x-auto border-b border-line px-4 sm:-mx-1 sm:px-1',
          more && 'max-md:[mask-image:linear-gradient(to_right,transparent,#000_48px)]',
        )}
      >
        {children}
      </T.List>
      {more && (
        <button
          type="button"
          tabIndex={-1}
          aria-hidden
          data-tabs-more
          onClick={() => ref.current?.scrollBy({ left: -160, behavior: 'smooth' })}
          className="no-print absolute left-0 top-0 flex h-11 w-9 items-center justify-start ps-1 text-ink-2 md:hidden"
        >
          <ChevronLeft className="size-5" />
        </button>
      )}
    </div>
  );
}
