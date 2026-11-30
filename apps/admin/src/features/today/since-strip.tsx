import { History } from 'lucide-react';

/**
 * "What changed since you were last here", the most personal line on the page, as its own strip
 * under the header so it is the first thing read rather than a grey aside under the date.
 */
export function SinceStrip({ when, text }: { when: string; text: string }) {
  return (
    <div
      className="mb-6 flex items-start gap-3 rounded-m border border-line bg-mist px-4 py-3 text-[14px] text-ink anim-pop"
      data-testid="since-strip"
      role="status"
    >
      <History className="mt-0.5 size-[18px] shrink-0 text-bag" aria-hidden />
      <p className="min-w-0">
        <span className="font-medium">מאז שהיית כאן</span>{' '}
        <span className="tnum text-ink-2">({when})</span>: {text}
      </p>
    </div>
  );
}
