import type { ReactNode } from 'react';
import { cx } from '@/lib/cx';

/**
 * The one layout for the screens nobody plans to land on: 404, a screen whose capability is off,
 * and a crash. Centred, an icon that says which kind of dead end this is, one title, one sentence,
 * then the ways out. Keeping the three alike means the owner learns the pattern once.
 */
type Tone = 'bag' | 'neutral' | 'signal';

const TONE: Record<Tone, { disc: string; icon: string }> = {
  bag: { disc: 'bg-bag-tint', icon: 'text-bag' },
  neutral: { disc: 'bg-mist', icon: 'text-ink-2' },
  signal: { disc: 'bg-signal-tint', icon: 'text-signal' },
};

export function EdgeScreen({
  icon,
  tone = 'neutral',
  eyebrow,
  title,
  lead,
  children,
  className,
  ...data
}: {
  icon: ReactNode;
  tone?: Tone;
  eyebrow?: ReactNode;
  title: ReactNode;
  lead: ReactNode;
  children?: ReactNode;
  className?: string;
} & { [k: `data-${string}`]: string | boolean | undefined; role?: string }) {
  const t = TONE[tone];
  return (
    <div {...data} className={cx('mx-auto flex w-full max-w-[640px] flex-col items-center px-1 pt-8 pb-12 text-center sm:pt-14 lg:pt-20', className)}>
      <div aria-hidden className="relative mb-5 grid size-16 place-items-center sm:mb-6 sm:size-20">
        <span className="absolute -inset-2 rounded-full border border-dashed border-line sm:-inset-2.5" />
        <span
          className={cx(
            'grid size-16 place-items-center rounded-full sm:size-20 [&>svg]:size-7 [&>svg]:stroke-[1.6] sm:[&>svg]:size-9',
            t.disc,
            t.icon,
          )}
        >
          {icon}
        </span>
      </div>
      {eyebrow && <p className="mb-1.5 text-[13px] font-semibold text-ink-3">{eyebrow}</p>}
      <h1 className="mb-2 text-title-l font-semibold text-balance">{title}</h1>
      <div className="max-w-[54ch] text-[15px] leading-relaxed text-ink-2 text-balance">{lead}</div>
      {children}
    </div>
  );
}

/**
 * The action row: side by side from `sm`. On a phone the first (primary) action takes the full width
 * and the others pair up beneath it, so three ways out never become a tower of buttons; a last one
 * without a partner takes the full width too. 44 px targets.
 */
export function EdgeActions({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div
      className={cx(
        'mt-7 grid w-full grid-cols-2 gap-2 sm:flex sm:w-auto sm:flex-wrap sm:justify-center',
        '[&>:first-child]:col-span-2 [&>:last-child:nth-child(even)]:col-span-2',
        className,
      )}
    >
      {children}
    </div>
  );
}

const BASE =
  'inline-flex h-11 items-center justify-center gap-2 rounded-s px-4 text-[14px] font-medium whitespace-nowrap transition-colors sm:h-10 [&_svg]:size-4 [&_svg]:shrink-0';
export const PRIMARY = `${BASE} border border-bag bg-bag text-on-accent hover:border-bag-hover hover:bg-bag-hover`;
export const SECONDARY = `${BASE} border border-control bg-paper text-ink hover:bg-mist [&_svg]:text-ink-2`;

/**
 * A path or code shown inside a Hebrew sentence. Isolated as LTR so `/nope` never renders as
 * `nope/`, and set as a code token so it reads as something typed, not as prose.
 */
export function CodeToken({ children, className }: { children: string; className?: string }) {
  return (
    <bdi
      dir="ltr"
      title={children}
      className={cx(
        'inline-block max-w-full truncate rounded-[6px] border border-line bg-mist px-2 py-0.5 align-middle font-mono text-[13px] leading-5 text-ink',
        className,
      )}
    >
      {children}
    </bdi>
  );
}
