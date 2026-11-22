import { ChevronDown, Loader2 } from 'lucide-react';
import {
  forwardRef,
  useId,
  type ButtonHTMLAttributes,
  type InputHTMLAttributes,
  type ReactNode,
  type SelectHTMLAttributes,
  type TextareaHTMLAttributes,
} from 'react';
import { cx } from '@/lib/cx';

/* ── Button (00 §7): label is a verb naming the outcome ───────────────── */

type Variant = 'primary' | 'secondary' | 'quiet' | 'danger';
type Size = 's' | 'm' | 'l';

const variants: Record<Variant, string> = {
  primary: 'bg-bag text-white hover:bg-bag-hover border border-bag hover:border-bag-hover disabled:bg-mist disabled:border-line disabled:text-ink-3',
  secondary: 'bg-paper text-ink border border-control hover:bg-mist disabled:text-ink-3 disabled:border-line',
  quiet: 'text-ink-2 hover:text-ink hover:bg-mist border border-transparent disabled:text-ink-3',
  danger: 'bg-paper text-danger border border-danger hover:bg-danger-tint disabled:text-ink-3 disabled:border-line',
};
const sizes: Record<Size, string> = {
  s: 'h-8 px-3 text-[13px] gap-1.5',
  m: 'h-10 px-4 text-[14px] gap-2',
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
        size === 's' ? 'size-8' : 'size-10',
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
        'inline-flex h-8 items-center gap-1.5 rounded-s border px-3 text-[13px] font-medium whitespace-nowrap transition-colors',
        active ? 'border-ink bg-ink text-white' : 'border-control bg-paper text-ink hover:bg-mist',
      )}
      {...rest}
    >
      {children}
      {count !== undefined && (
        <span className={cx('tnum text-[12px]', active ? 'text-white/75' : 'text-ink-3')}>{count}</span>
      )}
    </button>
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
        'h-10 px-3',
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
          className={cx(controlBase, 'h-10 appearance-none ps-3 pe-9', invalid ? 'border-danger' : 'border-control')}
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
        {offline ? 'אין חיבור לשרת. בדוק שה-API פועל (make dev) ונסה שוב.' : msg}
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

export function PageHeader({
  title,
  meta,
  actions,
  back,
}: {
  title: ReactNode;
  meta?: ReactNode;
  actions?: ReactNode;
  back?: ReactNode;
}) {
  return (
    <header className="mb-6 flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
      <div className="min-w-0">
        {back}
        <h1 className="text-title-l font-semibold text-ink">{title}</h1>
        {meta && <div className="mt-1 text-[14px] text-ink-2">{meta}</div>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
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
