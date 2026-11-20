import type { KeyboardEvent, ReactNode } from 'react';
import { cx } from '@/lib/cx';
import type { Item } from './model';
import { KRAFT, PACKS, PALETTE, type Look, type Pack } from './looks';

/*
 * "How this product looks on the map": colour and packaging. Kept on this device (looks.ts) and
 * applied live — the map repaints as soon as a choice is made. Appearance is not part of the floor
 * plan, so it is editable in view mode as well as in edit mode.
 */

const PACK_LABEL: Record<Pack, [name: string, hint?: string]> = {
  carton: ['קרטונים'],
  bag: ['שקים'],
  wrapped: ['ניילון עטוף', '(שק של שקים)'],
};

const PACK_ICON: Record<Pack, ReactNode> = {
  carton: (
    <svg viewBox="0 0 20 20" className="size-5 shrink-0" aria-hidden fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round">
      <path d="M3 6.5 10 3l7 3.5v7L10 17l-7-3.5z" />
      <path d="M3 6.5 10 10l7-3.5M10 10v7" />
      <path d="m6.5 4.8 7 3.5" strokeWidth="2" opacity=".55" />
    </svg>
  ),
  bag: (
    <svg viewBox="0 0 20 20" className="size-5 shrink-0" aria-hidden fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round">
      <rect x="2.5" y="11" width="7" height="5.5" rx="2.5" />
      <rect x="10.5" y="11" width="7" height="5.5" rx="2.5" />
      <rect x="6.5" y="4.5" width="7" height="5.5" rx="2.5" />
    </svg>
  ),
  wrapped: (
    <svg viewBox="0 0 20 20" className="size-5 shrink-0" aria-hidden fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round">
      <rect x="2.5" y="3" width="15" height="14" rx="2.5" />
      <circle cx="7" cy="7.5" r="1.8" />
      <circle cx="13" cy="7.5" r="1.8" />
      <circle cx="7" cy="12.8" r="1.8" />
      <circle cx="13" cy="12.8" r="1.8" />
      <path d="M2.5 9.6h15" strokeDasharray="1.5 1.5" opacity=".6" />
    </svg>
  ),
};

/** Arrow keys move the choice inside a radio group (RTL: left is "next"); Home/End jump. */
function onRadioKeys(e: KeyboardEvent<HTMLDivElement>) {
  const radios = [...e.currentTarget.querySelectorAll<HTMLButtonElement>('[role="radio"]')];
  const i = radios.indexOf(document.activeElement as HTMLButtonElement);
  if (i < 0) return;
  const rtl = getComputedStyle(e.currentTarget).direction === 'rtl';
  const step: Record<string, number> = { ArrowDown: 1, ArrowUp: -1, ArrowLeft: rtl ? 1 : -1, ArrowRight: rtl ? -1 : 1 };
  let j: number | null = null;
  if (e.key in step) j = (i + step[e.key]! + radios.length) % radios.length;
  else if (e.key === 'Home') j = 0;
  else if (e.key === 'End') j = radios.length - 1;
  if (j === null) return;
  e.preventDefault();
  radios[j]!.focus();
  radios[j]!.click();
}

export function LookEditor({
  item,
  look,
  onChange,
}: {
  /** The item as the map draws it (its `pack` already resolved to the default when not chosen). */
  item: Item;
  look: Look | undefined;
  onChange: (patch: Partial<Look> | null) => void;
}) {
  const chosen = look?.color?.toUpperCase();
  const inPalette = PALETTE.some((p) => p.hex === chosen);
  const pack = item.pack ?? 'carton';
  const isDefault = !look?.color && !look?.pack;
  // Roving focus: the checked swatch (or the first) is the group's single tab stop.
  const colorStop = inPalette ? chosen : PALETTE[0]!.hex;

  return (
    <section aria-labelledby="look-title" className="flex flex-col gap-3 border-t border-line pt-4">
      <div className="flex items-center justify-between gap-2">
        <h3 id="look-title" className="text-[13px] font-medium text-ink-2">
          מראה במפה
        </h3>
        <button
          type="button"
          onClick={() => onChange(null)}
          disabled={isDefault}
          className="h-8 rounded-s px-2 text-[13px] font-medium text-bag hover:bg-bag-tint disabled:cursor-default disabled:text-ink-3 disabled:hover:bg-transparent"
        >
          ברירת מחדל
        </button>
      </div>

      <div className="flex flex-col gap-1.5">
        <span id="look-color" className="text-[13px] text-ink-2">
          צבע
        </span>
        <div className="flex flex-wrap items-center gap-1.5">
          <div role="radiogroup" aria-labelledby="look-color" className="flex flex-wrap gap-1.5" onKeyDown={onRadioKeys}>
            {PALETTE.map((p) => {
              const on = chosen === p.hex;
              return (
                <button
                  key={p.hex}
                  type="button"
                  role="radio"
                  aria-checked={on}
                  aria-label={p.name}
                  title={p.name}
                  tabIndex={p.hex === colorStop ? 0 : -1}
                  onClick={() => onChange({ color: p.hex })}
                  className={cx(
                    'grid size-8 place-items-center rounded-full border transition-shadow duration-150',
                    on ? 'border-ink shadow-[0_0_0_2px_var(--color-paper),0_0_0_4px_var(--color-ink)]' : 'border-control hover:border-ink',
                  )}
                >
                  <span className="size-6 rounded-full" style={{ background: p.hex }} aria-hidden />
                </button>
              );
            })}
          </div>
          <label
            className={cx(
              'relative inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-full border ps-1 pe-2.5 text-[13px] text-ink-2 hover:border-ink focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-focus',
              chosen && !inPalette ? 'border-ink text-ink' : 'border-control',
            )}
          >
            <span
              className="size-6 rounded-full border border-line"
              style={{ background: chosen && !inPalette ? chosen : 'conic-gradient(#B5584C, #C9A47C, #4F9A7F, #5B7FA3, #8574A8, #B5584C)' }}
              aria-hidden
            />
            צבע אחר
            <input
              type="color"
              value={(chosen ?? KRAFT).toLowerCase()}
              onChange={(e) => onChange({ color: e.target.value })}
              className="absolute inset-0 size-full cursor-pointer opacity-0"
            />
          </label>
        </div>
      </div>

      <div className="flex flex-col gap-1.5">
        <span id="look-pack" className="text-[13px] text-ink-2">
          מה יש על המשטח
        </span>
        <div role="radiogroup" aria-labelledby="look-pack" className="flex flex-col gap-1" onKeyDown={onRadioKeys}>
          {PACKS.map((p) => (
            <button
              key={p}
              type="button"
              role="radio"
              aria-checked={pack === p}
              tabIndex={pack === p ? 0 : -1}
              onClick={() => onChange({ pack: p })}
              className={cx(
                'flex h-9 items-center gap-2 rounded-s border px-2.5 text-start text-[13px] transition-colors duration-150',
                pack === p ? 'border-bag bg-bag-tint text-ink' : 'border-control text-ink-2 hover:bg-mist',
              )}
            >
              {PACK_ICON[p]}
              <span className="font-medium">{PACK_LABEL[p][0]}</span>
              {PACK_LABEL[p][1] && <span className="text-ink-3"> {PACK_LABEL[p][1]}</span>}
            </button>
          ))}
        </div>
        {!look?.pack && <p className="text-[12px] text-ink-3">נקבע לפי יחידת המוצר. אפשר לשנות.</p>}
      </div>
    </section>
  );
}
