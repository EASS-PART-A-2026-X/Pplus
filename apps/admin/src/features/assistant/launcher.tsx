import { Sparkles } from 'lucide-react';
import { cx } from '@/lib/cx';
import { Kbd } from '@/components/ui';

/**
 * Opens the assistant. `bar` sits in the top bar (desktop); `floating` is the phone's round button
 * above the tab bar. Where a page FAB (`data-page-fab`) or the selection bar (`data-bulk-bar`) takes the
 * corner, index.css stacks the button above it instead of on it.
 */
export function AssistantLauncher({
  variant,
  onClick,
  open,
}: {
  variant: 'bar' | 'floating';
  onClick: () => void;
  open?: boolean;
}) {
  if (variant === 'floating') {
    return (
      <button
        type="button"
        onClick={onClick}
        aria-label="פתח את העוזר"
        aria-expanded={!!open}
        data-assistant-launcher="floating"
        className={cx(
          'no-print anim-pop fixed end-4 bottom-[calc(68px+env(safe-area-inset-bottom)+12px)] z-30 inline-flex size-12 items-center justify-center rounded-full bg-bag text-on-accent shadow-float transition-colors hover:bg-bag-hover md:hidden',
        )}
      >
        <Sparkles className="size-5" aria-hidden />
      </button>
    );
  }
  return (
    <button
      type="button"
      onClick={onClick}
      aria-expanded={!!open}
      aria-keyshortcuts="Alt+J"
      title="העוזר (Alt+J)"
      data-assistant-launcher="bar"
      className="hidden h-10 items-center gap-2 rounded-s border border-control px-3 text-[14px] font-medium text-ink transition-colors hover:bg-mist md:inline-flex [&_svg]:text-bag"
    >
      <Sparkles className="size-4" aria-hidden />
      <span>העוזר</span>
      <span dir="ltr" aria-hidden className="hidden items-center gap-1 xl:flex">
        <Kbd>Alt</Kbd>
        <Kbd>J</Kbd>
      </span>
    </button>
  );
}
