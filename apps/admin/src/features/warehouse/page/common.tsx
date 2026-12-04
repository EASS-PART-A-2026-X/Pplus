import { Minus, Plus, X } from 'lucide-react';
import { type ReactNode } from 'react';
import { IconButton } from '@/components/ui';
import type { ViewMode } from '@/features/warehouse/scene';
import { cx } from '@/lib/cx';

/** A cell with no quantity: the product is sold out only if the whole warehouse is; otherwise its stock sits in its other cells. */
export const emptyCellText = (onHand: number) => (onHand > 0 ? 'ריק · המלאי בתאים אחרים' : 'אזל מהמלאי');

export const VIEW_KEY = 'pplus.warehouse.view.v1';

export const ONBOARD_KEY = 'pplus.warehouse.onboarding.v1';

export function onboardingDismissed(siteId: string) {
  try {
    return localStorage.getItem(`${ONBOARD_KEY}:${siteId}`) === 'hidden' || localStorage.getItem(ONBOARD_KEY) === 'hidden';
  } catch {
    return false;
  }
}


export function loadView(): ViewMode {
  try {
    return localStorage.getItem(VIEW_KEY) === '3d' ? '3d' : 'top';
  } catch {
    return 'top';
  }
}

/* ── Floating controls ─────────────────────────────────────────────────── */

export function Segmented<T extends string>({
  label,
  value,
  onChange,
  options,
}: {
  label: string;
  value: T;
  onChange: (v: T) => void;
  options: [T, string, ReactNode?][];
}) {
  return (
    <div role="radiogroup" aria-label={label} className="wh-float flex gap-0.5 p-1">
      {options.map(([v, text, icon]) => (
        <button
          key={v}
          type="button"
          role="radio"
          aria-checked={value === v}
          onClick={() => onChange(v)}
          className={cx(
            'inline-flex h-9 items-center gap-1.5 rounded-s px-3 text-[13px] font-medium transition-colors duration-150',
            value === v ? 'bg-ink text-paper' : 'text-ink-2 hover:bg-mist hover:text-ink',
          )}
        >
          {icon}
          {/* With an icon, the word is spoken but not shown on a phone. */}
          <span className={cx(icon ? 'max-md:sr-only' : undefined)}>{text}</span>
        </button>
      ))}
    </div>
  );
}

export function Card({ children, className }: { children: ReactNode; className?: string }) {
  return <section className={cx('rounded-m border border-line bg-paper', className)}>{children}</section>;
}

export function PanelHead({ code, sub, onClose }: { code: string; sub: ReactNode; onClose: () => void }) {
  return (
    <div className="flex items-start justify-between gap-3 border-b border-line px-4 py-3">
      <div className="min-w-0">
        <h2 className="ltr tnum text-end text-title-m font-semibold text-ink">{code}</h2>
        <p className="text-[13px] text-ink-2">{sub}</p>
      </div>
      <IconButton label="סגור וחזור לסקירה" size="s" onClick={onClose}>
        <X className="size-4" />
      </IconButton>
    </div>
  );
}

export function Bar({ ratio, color }: { ratio: number; color?: string }) {
  return (
    <span className="block h-1.5 overflow-hidden rounded-full bg-mist" aria-hidden>
      <span
        className="block h-full origin-[inline-start] rounded-full bg-bag transition-transform duration-300"
        style={{ width: `${Math.round(Math.min(1, ratio) * 100)}%`, background: color }}
      />
    </span>
  );
}

export function Stepper({
  label,
  value,
  min,
  max,
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  onChange: (n: number) => void;
}) {
  return (
    <div role="group" aria-label={label} className="flex items-center justify-between gap-3">
      <span className="text-[14px]">{label}</span>
      <span className="flex items-center gap-1">
        <IconButton label={`פחות ${label}`} className="border border-control" disabled={value <= min} onClick={() => onChange(value - 1)}>
          <Minus className="size-4" />
        </IconButton>
        <span className="tnum w-9 text-center text-[15px] font-semibold" aria-live="polite">
          {value}
        </span>
        <IconButton label={`עוד ${label}`} className="border border-control" disabled={value >= max} onClick={() => onChange(value + 1)}>
          <Plus className="size-4" />
        </IconButton>
      </span>
    </div>
  );
}
