import * as DM from '@radix-ui/react-dropdown-menu';
import * as Sw from '@radix-ui/react-switch';
import { Check, ChevronDown, Loader2, Lock, MoreHorizontal, Plus } from 'lucide-react';
import {
  forwardRef,
  useId,
  type ButtonHTMLAttributes,
  type InputHTMLAttributes,
  type ReactNode,
  type SelectHTMLAttributes,
  type TextareaHTMLAttributes,
} from 'react';
import { useNavigate } from 'react-router';
import { cx } from '@/lib/cx';
import { useMedia } from '@/lib/use-media';

/* ── Button (00 §7): label is a verb naming the outcome ───────────────── */

type Variant = 'primary' | 'secondary' | 'quiet' | 'danger';
type Size = 's' | 'm' | 'l';

// Pressed = one step past hover (design system: 10% ink mix, primary to bag-hover). Not while disabled.
const pressed = 'active:enabled:bg-[color-mix(in_srgb,var(--color-ink)_10%,var(--color-paper))]';
const variants: Record<Variant, string> = {
  primary:
    'bg-bag text-on-accent hover:bg-bag-hover border border-bag hover:border-bag-hover active:enabled:translate-y-px disabled:bg-mist disabled:border-line disabled:text-ink-3',
  secondary: `bg-paper text-ink border border-control hover:bg-mist ${pressed} disabled:text-ink-3 disabled:border-line`,
  quiet: `text-ink-2 hover:text-ink hover:bg-mist ${pressed} border border-transparent disabled:text-ink-3`,
  danger: 'bg-paper text-danger border border-danger hover:bg-danger-tint active:enabled:bg-danger-tint disabled:text-ink-3 disabled:border-line',
};
// Coarse pointers (phones, warehouse tablets) get 44px targets (design system: Accessibility).
const sizes: Record<Size, string> = {
  s: 'h-8 px-3 text-[13px] gap-1.5 pointer-coarse:h-11',
  m: 'h-10 px-4 text-[14px] gap-2 pointer-coarse:h-11',
  l: 'h-12 px-5 text-[15px] gap-2',
};

export type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: Variant;
  size?: Size;
  loading?: boolean;
  icon?: ReactNode;
};

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = 'secondary', size = 'm', loading, icon, children, className, disabled, ...rest },
  ref,
) {
  return (
    <button
      ref={ref}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      className={cx(
        'relative inline-flex shrink-0 items-center justify-center rounded-s font-medium whitespace-nowrap transition-colors duration-150',
        variants[variant],
        sizes[size],
        className,
      )}
      {...rest}
    >
      {/* Loading keeps the width: the label stays under the spinner, transparent rather than
          hidden, so the button keeps its accessible name while busy. */}
      <span className={cx('inline-flex items-center gap-[inherit]', loading && 'opacity-0')}>
        {icon}
        {children}
      </span>
      {loading && <Loader2 className="absolute size-4 animate-spin" aria-hidden />}
    </button>
  );
});

export const IconButton = forwardRef<
  HTMLButtonElement,
  ButtonHTMLAttributes<HTMLButtonElement> & { label: string; size?: 's' | 'm' }
>(function IconButton({ label, size = 'm', className, children, ...rest }, ref) {
  return (
    <button
      ref={ref}
      aria-label={label}
      title={label}
      className={cx(
        'inline-flex items-center justify-center rounded-s text-ink-2 transition-colors hover:bg-mist hover:text-ink',
        size === 's' ? 'size-8 pointer-coarse:size-11' : 'size-10 pointer-coarse:size-11',
        className,
      )}
      {...rest}
    >
      {children}
    </button>
  );
});

/* ── Chip: status chips are never clickable; filter chips always are ──── */

export type Tone = 'draft' | 'approved' | 'posted' | 'signal' | 'danger' | 'neutral' | 'bag';
const tones: Record<Tone, string> = {
  draft: 'bg-mist text-ink-2',
  approved: 'bg-bag-tint text-bag',
  posted: 'text-ink',
  signal: 'bg-signal-tint text-signal',
  danger: 'bg-danger-tint text-danger',
  neutral: 'bg-mist text-ink-2',
  bag: 'bg-bag-tint text-bag',
};

export function Chip({ tone = 'neutral', children, icon }: { tone?: Tone; children: ReactNode; icon?: ReactNode }) {
  return (
    <span
      className={cx(
        'inline-flex h-6 items-center gap-1 rounded-s px-2 text-[12.5px] leading-none font-medium whitespace-nowrap',
        tones[tone],
      )}
    >
      {icon}
      {children}
    </span>
  );
}

export function FilterChip({
  active,
  children,
  count,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { active: boolean; count?: number }) {
  return (
    <button
      type="button"
      aria-pressed={active}
      className={cx(
        'inline-flex h-8 items-center gap-1.5 rounded-s border px-3 text-[13px] font-medium whitespace-nowrap transition-colors pointer-coarse:h-11',
        active
          ? 'border-ink bg-ink text-on-accent'
          : 'border-control bg-paper text-ink hover:bg-mist active:bg-[color-mix(in_srgb,var(--color-ink)_10%,var(--color-paper))]',
      )}
      {...rest}
    >
      {children}
      {count !== undefined && (
        <span className={cx('tnum text-[12px]', active ? 'text-on-accent/75' : 'text-ink-3')}>{count}</span>
      )}
    </button>
  );
}

/* ── Switch: off recedes (light track, small grey knob), on pops (filled bag, white knob with a tick) ── */

/**
 * An on/off setting that applies at once. Off is a light track with a control-colour outline (≥ 3:1, WCAG 1.4.11)
 * and a small knob; on fills with the brand colour and the knob grows and shows a tick, so the state never
 * rests on colour alone. `locked` draws a padlock for a switch that waits on another setting.
 *
 *   <Switch checked={on} onCheckedChange={setOn} label="ברקוד" />
 */
export function Switch({
  checked,
  onCheckedChange,
  disabled,
  locked,
  label,
  id,
  className,
}: {
  checked: boolean;
  onCheckedChange: (on: boolean) => void;
  disabled?: boolean;
  locked?: boolean;
  /** Accessible name when no <label htmlFor> names it. */
  label?: string;
  id?: string;
  className?: string;
}) {
  return (
    <Sw.Root
      id={id}
      checked={checked}
      onCheckedChange={onCheckedChange}
      disabled={disabled || locked}
      aria-label={label}
      className={cx(
        'group/sw relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 transition-colors duration-150 motion-reduce:transition-none',
        // A 44px hit area on touch screens without growing the drawn track.
        "pointer-coarse:before:absolute pointer-coarse:before:-inset-x-1 pointer-coarse:before:-inset-y-2.5 pointer-coarse:before:content-['']",
        'border-control bg-mist hover:enabled:border-ink-2',
        'data-[state=checked]:border-bag data-[state=checked]:bg-bag data-[state=checked]:hover:enabled:border-bag-hover data-[state=checked]:hover:enabled:bg-bag-hover',
        'disabled:cursor-not-allowed disabled:opacity-55',
        locked && 'border-dashed',
        className,
      )}
    >
      <Sw.Thumb
        className={cx(
          'pointer-events-none absolute top-1/2 flex -translate-y-1/2 items-center justify-center rounded-full',
          'transition-[inset-inline-start,width,height,background-color] duration-150 motion-reduce:transition-none',
          locked ? 'start-[3px] size-3.5 bg-transparent text-ink-2' : 'start-[4px] size-3 bg-control',
          'data-[state=checked]:start-[21px] data-[state=checked]:size-[18px] data-[state=checked]:bg-paper data-[state=checked]:shadow-sm',
        )}
      >
        {locked ? (
          <Lock className="size-3" strokeWidth={2.5} aria-hidden />
        ) : (
          <Check className="size-3 text-bag opacity-0 transition-opacity group-data-[state=checked]/sw:opacity-100" strokeWidth={3} aria-hidden />
        )}
      </Sw.Thumb>
    </Sw.Root>
  );
}

/** The brand's badge: square corners, 1px bag border — a stamp, not a pill (00 §7). */
export function Stamp({ children }: { children: ReactNode }) {
  return (
    <span className="inline-flex h-6 items-center gap-1 rounded-s border border-bag px-1.5 text-[12px] font-medium text-bag">
      {children}
    </span>
  );
}

/** Dimensions in an LTR island with the real × sign, unit outside it (00 §3). */
export function SpecDimension({ w, h, unit = 'ס״מ' }: { w: string | number; h?: string | number | null; unit?: string }) {
  const value = h !== undefined && h !== null && h !== '' ? `${Number(w)}×${Number(h)}` : `${Number(w)}`;
  return (
    <span className="spec-dim">
      <span dir="ltr">{value}</span> {unit}
    </span>
  );
}

/* ── Forms (00 §7): label above, helper/error below, control-colour border ── */

export function Field({
  label,
  hint,
  error,
  children,
  className,
  htmlFor,
  required,
}: {
  label: ReactNode;
  hint?: ReactNode;
  error?: string | null;
  children: ReactNode;
  className?: string;
  htmlFor?: string;
  required?: boolean;
}) {
  return (
    <div className={cx('flex flex-col gap-1.5', className)}>
      <label htmlFor={htmlFor} className="text-[13px] font-medium text-ink-2">
        {label}
        {required && <span className="text-danger"> *</span>}
      </label>
      {children}
      {error ? (
        <p id={htmlFor ? `${htmlFor}-err` : undefined} className="text-[13px] text-danger" role="alert">
          {error}
        </p>
      ) : hint ? (
        <p className="text-[13px] text-ink-3">{hint}</p>
      ) : null}
    </div>
  );
}

const controlBase =
  'w-full rounded-s border bg-paper text-[14px] text-ink transition-colors placeholder:text-ink-3 hover:border-ink-2 disabled:bg-mist disabled:text-ink-3';

export const Input = forwardRef<
  HTMLInputElement,
  InputHTMLAttributes<HTMLInputElement> & { invalid?: boolean; suffix?: ReactNode; numeric?: boolean }
>(function Input({ invalid, suffix, numeric, className, ...rest }, ref) {
  const input = (
    <input
      ref={ref}
      inputMode={numeric ? 'decimal' : undefined}
      dir={numeric ? 'ltr' : undefined}
      aria-invalid={invalid || undefined}
      className={cx(
        controlBase,
        'h-10 px-3 pointer-coarse:h-11',
        numeric && 'tnum text-end',
        invalid ? 'border-danger' : 'border-control',
        // A numeric field is an LTR island: its suffix sits on the physical left (inline-end of the RTL form).
        suffix ? (numeric ? 'pl-16' : 'pe-16') : '',
        className,
      )}
      {...rest}
    />
  );
  if (!suffix) return input;
  return (
    <div className="relative">
      {input}
      <span className="pointer-events-none absolute inset-y-0 end-3 flex items-center text-[13px] text-ink-2">
        {suffix}
      </span>
    </div>
  );
});

export const Select = forwardRef<HTMLSelectElement, SelectHTMLAttributes<HTMLSelectElement> & { invalid?: boolean }>(
  function Select({ invalid, className, children, ...rest }, ref) {
    return (
      <div className={cx('relative', className)}>
        <select
          ref={ref}
          aria-invalid={invalid || undefined}
          className={cx(controlBase, 'h-10 pointer-coarse:h-11 appearance-none ps-3 pe-9', invalid ? 'border-danger' : 'border-control')}
          {...rest}
        >
          {children}
        </select>
        <ChevronDown
          aria-hidden
          className="pointer-events-none absolute end-2.5 top-1/2 size-4 -translate-y-1/2 text-ink-2"
        />
      </div>
    );
  },
);

export const Textarea = forwardRef<HTMLTextAreaElement, TextareaHTMLAttributes<HTMLTextAreaElement>>(
  function Textarea({ className, ...rest }, ref) {
    return <textarea ref={ref} className={cx(controlBase, 'min-h-20 border-control px-3 py-2', className)} {...rest} />;
  },
);

export function useFieldId(prefix = 'f') {
  return `${prefix}-${useId().replace(/:/g, '')}`;
}

/* ── States ──────────────────────────────────────────────────────────── */

export function Skeleton({ className }: { className?: string }) {
  return <div className={cx('skeleton', className)} aria-hidden />;
}

/** One sentence of what belongs here + one primary action. No illustrations (00 §7). */
export function EmptyState({ text, action }: { text: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-start gap-4 rounded-m border border-dashed border-line-strong px-6 py-8">
      <p className="max-w-[56ch] text-[15px] text-ink-2">{text}</p>
      {action}
    </div>
  );
}

export function ErrorState({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  const msg = error instanceof Error ? error.message : 'הטעינה נכשלה.';
  const offline = error instanceof TypeError;
  return (
    <div role="alert" className="flex flex-col items-start gap-3 rounded-m border border-danger/40 bg-danger-tint px-5 py-4">
      <p className="text-[14px] text-danger">
        {offline ? 'אין חיבור לשרת. בדקו שהשרת פועל ונסו שוב.' : msg}
      </p>
      {onRetry && (
        <Button size="s" onClick={onRetry}>
          נסה שוב
        </Button>
      )}
    </div>
  );
}

export function Kbd({ children }: { children: ReactNode }) {
  return <kbd className="kbd">{children}</kbd>;
}

/* ── Page scaffolding ────────────────────────────────────────────────── */

export type PageAction = {
  label: string;
  icon?: ReactNode;
  /** Either a handler or a route. */
  onClick?: () => void;
  to?: string;
  disabled?: boolean;
  loading?: boolean;
};

export type OverflowItem =
  | {
      label: string;
      icon?: ReactNode;
      onSelect: () => void;
      disabled?: boolean;
      danger?: boolean;
      /** Shown at the end of the item ("Ctrl P"). */
      shortcut?: string;
    }
  | 'separator';

/** ⋯ menu (Radix dropdown) for the secondary actions of a page, a card or a row. */
export function OverflowMenu({
  items,
  label = 'פעולות נוספות',
  size = 'm',
  align = 'end',
}: {
  items: OverflowItem[];
  label?: string;
  size?: 's' | 'm';
  align?: 'start' | 'end';
}) {
  if (!items.length) return null;
  return (
    <DM.Root>
      <DM.Trigger asChild>
        <IconButton label={label} size={size} className="data-[state=open]:bg-mist data-[state=open]:text-ink">
          <MoreHorizontal className="size-5" aria-hidden />
        </IconButton>
      </DM.Trigger>
      <DM.Portal>
        <DM.Content
          align={align}
          sideOffset={6}
          collisionPadding={12}
          className="anim-pop z-50 min-w-52 rounded-m border border-line bg-paper p-1 shadow-float"
        >
          {items.map((it, i) =>
            it === 'separator' ? (
              <DM.Separator key={`sep${i}`} className="mx-2 my-1 h-px bg-line" />
            ) : (
              <DM.Item
                key={it.label}
                disabled={it.disabled}
                onSelect={it.onSelect}
                className={cx(
                  'flex h-10 cursor-pointer items-center gap-3 rounded-s px-3 text-[14px] outline-none data-[disabled]:cursor-default data-[disabled]:text-ink-3 data-[highlighted]:bg-mist [&_svg]:size-4',
                  it.danger ? 'text-danger [&_svg]:text-danger' : 'text-ink [&_svg]:text-ink-2',
                )}
              >
                {it.icon}
                <span className="flex-1">{it.label}</span>
                {it.shortcut && (
                  <span dir="ltr" className="text-[12px] text-ink-3">
                    {it.shortcut}
                  </span>
                )}
              </DM.Item>
            ),
          )}
        </DM.Content>
      </DM.Portal>
    </DM.Root>
  );
}

/**
 * Page header (G-2): title, a meta line (count + the exception in colour), one primary action,
 * the rest in ⋯. Below 768 px the primary becomes a round FAB above the bottom tabs and the header
 * keeps only the title, meta and ⋯. `actions` is the older free-form slot, still rendered as given
 * (desktop and phone) for pages not yet moved onto `primary` / `secondary` / `overflow`.
 */
export function PageHeader({
  title,
  meta,
  actions,
  back,
  primary,
  secondary,
  overflow,
  phoneFab = true,
}: {
  title: ReactNode;
  meta?: ReactNode;
  /** Legacy slot: rendered as is. */
  actions?: ReactNode;
  back?: ReactNode;
  primary?: PageAction;
  /** Desktop-only extras beside the primary (a view toggle); hidden on a phone. */
  secondary?: ReactNode;
  overflow?: OverflowItem[];
  /** Below 768 px the primary action is a round button above the bottom tabs; a page whose top bar already offers it turns that off. */
  phoneFab?: boolean;
}) {
  const phone = useMedia('(max-width: 767px)');
  const navigate = useNavigate();
  const run = (a: PageAction) => (a.onClick ? a.onClick() : a.to ? navigate(a.to) : undefined);
  const menu = overflow?.length ? <OverflowMenu items={overflow} /> : null;
  return (
    <header className="mb-4 flex flex-wrap items-end justify-between gap-x-6 gap-y-3 md:mb-6">
      <div className="flex min-w-0 flex-1 items-start gap-2">
        <div className="min-w-0 flex-1">
          {back}
          <h1 className="text-title-l font-semibold text-ink">{title}</h1>
          {meta && <div className="mt-1 text-[14px] text-ink-2">{meta}</div>}
        </div>
        {phone && menu && <div className="-me-2 shrink-0">{menu}</div>}
      </div>
      {(actions || (!phone && (primary || secondary || menu))) && (
        <div className="flex flex-wrap items-center gap-2">
          {actions}
          {!phone && secondary}
          {!phone && menu}
          {!phone && primary && (
            <Button
              variant="primary"
              icon={primary.icon}
              disabled={primary.disabled}
              loading={primary.loading}
              onClick={() => run(primary)}
            >
              {primary.label}
            </Button>
          )}
        </div>
      )}
      {phone && phoneFab && primary && (
        <button
          type="button"
          data-page-fab
          aria-label={primary.label}
          title={primary.label}
          disabled={primary.disabled || primary.loading}
          onClick={() => run(primary)}
          className="no-print anim-pop fixed end-4 bottom-[calc(68px+env(safe-area-inset-bottom)+16px)] z-30 inline-flex size-14 items-center justify-center rounded-full bg-bag text-on-accent shadow-float transition-colors hover:bg-bag-hover disabled:bg-mist disabled:text-ink-3 [&_svg]:!size-6"
        >
          {primary.loading ? <Loader2 className="size-6 animate-spin" aria-hidden /> : (primary.icon ?? <Plus aria-hidden />)}
        </button>
      )}
    </header>
  );
}

export function SectionTitle({ children, aside }: { children: ReactNode; aside?: ReactNode }) {
  return (
    <div className="mb-3 flex items-baseline justify-between gap-4">
      <h2 className="text-title-s font-semibold text-ink">{children}</h2>
      {aside && <div className="text-[13px] text-ink-2">{aside}</div>}
    </div>
  );
}
