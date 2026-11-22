import * as DM from '@radix-ui/react-dropdown-menu';
import { Check, ChevronDown, Palette } from 'lucide-react';
import { Kbd } from '@/components/ui';
import { cx } from '@/lib/cx';

/*
 * One active lens, the rest behind a dropdown (roadmap WH-1): the map shows what it is coloured by,
 * and choosing another colouring is one click away instead of a row of buttons.
 */
export interface LensOption<T extends string> {
  id: T;
  label: string;
  /** Keyboard shortcut shown next to the option (the key itself is handled by the caller). */
  key?: string;
}

export function LensMenu<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  /** Accessible name of the menu, e.g. "צביעה". */
  label: string;
  value: T;
  options: LensOption<T>[];
  onChange: (v: T) => void;
}) {
  const current = options.find((o) => o.id === value) ?? options[0]!;
  return (
    <DM.Root dir="rtl" modal={false}>
      <DM.Trigger asChild>
        <button
          type="button"
          aria-label={`${label}: ${current.label}`}
          className="wh-float wh-lens-trigger inline-flex h-11 items-center gap-2 ps-3 pe-2 text-[13.5px] font-medium text-ink"
        >
          <Palette className="size-4 shrink-0 text-ink-2" aria-hidden />
          <span className="text-ink-2 max-md:sr-only">{label}:</span>
          <span className="whitespace-nowrap">{current.label}</span>
          <ChevronDown className="size-4 shrink-0 text-ink-2" aria-hidden />
        </button>
      </DM.Trigger>
      <DM.Portal>
        <DM.Content
          align="end"
          sideOffset={6}
          aria-label={label}
          className="anim-pop z-50 min-w-52 rounded-m border border-line bg-paper p-1 shadow-float"
        >
          <DM.RadioGroup value={value} onValueChange={(v) => onChange(v as T)}>
            {options.map((o) => (
              <DM.RadioItem
                key={o.id}
                value={o.id}
                aria-keyshortcuts={o.key}
                className={cx(
                  'flex h-10 cursor-pointer items-center gap-2 rounded-s px-3 text-[14px] text-ink outline-none data-[highlighted]:bg-mist',
                  o.id === value && 'font-semibold',
                )}
              >
                <span className="flex size-4 shrink-0 items-center justify-center">
                  <DM.ItemIndicator>
                    <Check className="size-4" aria-hidden />
                  </DM.ItemIndicator>
                </span>
                <span className="flex-1">{o.label}</span>
                {o.key && <Kbd>{o.key}</Kbd>}
              </DM.RadioItem>
            ))}
          </DM.RadioGroup>
        </DM.Content>
      </DM.Portal>
    </DM.Root>
  );
}
