import { Check, Pipette } from 'lucide-react';
import { cx } from '@/lib/cx';
import { ICONS, iconFor, isHex, luminance, paintFor, swatchFor, SWATCHES, type IconKind } from '@/lib/product-look';
import { ProductIcon } from './product-icon';

export interface LookValue {
  icon: IconKind | null;
  /** The Hebrew colour name (free text, also shown in the spec line). */
  color: string;
  color_hex: string | null;
}

interface Props {
  value: LookValue;
  /** Receives only the changed fields; merge them with a functional state update. */
  onChange: (patch: Partial<LookValue>) => void;
  /** Sizes and thickness for the live preview. */
  size: { size_w_cm?: string | null; size_h_cm?: string | null; micron?: string | null };
  categorySlug?: string | null;
  name?: string | null;
  /** Preview box in px. */
  box?: number;
}

/**
 * Pick how a product is drawn: one of six icons and a colour (12 swatches or any colour), with a
 * live drawing at the shared scale so the size and numbers can be checked before saving.
 */
export function ProductLookEditor({ value, onChange, size, categorySlug, name, box = 220 }: Props) {
  const spec = { ...size, icon: value.icon, color: value.color, color_hex: value.color_hex };
  const current = iconFor(spec, categorySlug, name);
  const selected = swatchFor(spec);
  const paint = paintFor(spec);
  const customHex = !paint.clear && !selected ? paint.hex : null;

  return (
    <div className="grid gap-5 rounded-m border border-line bg-paper p-4 sm:grid-cols-[auto_minmax(0,1fr)]">
      <figure className="flex flex-col items-center justify-end rounded-s bg-mist px-3 pt-3 pb-2" aria-label="תצוגה מקדימה של הסמל">
        <ProductIcon spec={spec} kind={current} box={box} />
        <figcaption className="mt-1 text-[12px] text-ink-3">בקנה מידה: כל המוצרים על אותה מסגרת של 2 מטר</figcaption>
      </figure>

      <div className="min-w-0 space-y-5">
        <fieldset>
          <legend className="mb-2 text-[13px] font-medium text-ink-2">סמל</legend>
          <div className="grid grid-cols-3 gap-2" role="radiogroup" aria-label="סמל המוצר">
            {ICONS.map((i) => {
              const on = current === i.kind;
              return (
                <button
                  key={i.kind}
                  type="button"
                  role="radio"
                  aria-checked={on}
                  onClick={() => onChange({ icon: i.kind })}
                  className={cx(
                    'flex flex-col items-center gap-1 rounded-s border px-1 pt-1.5 pb-1 text-[12px] transition-colors',
                    on ? 'border-bag bg-bag-tint text-bag' : 'border-line text-ink-2 hover:border-line-strong hover:text-ink',
                  )}
                >
                  <ProductIcon
                    spec={{ size_w_cm: '60', size_h_cm: i.kind === 'roll' ? '50' : '70', color: value.color, color_hex: value.color_hex }}
                    kind={i.kind}
                    box={52}
                    frameCm={90}
                    sticker="none"
                  />
                  {i.label}
                </button>
              );
            })}
          </div>
          {!value.icon && <p className="mt-1.5 text-[12px] text-ink-3">לא נבחר סמל; מוצג סמל לפי הקטגוריה.</p>}
        </fieldset>

        <fieldset>
          <legend className="mb-2 text-[13px] font-medium text-ink-2">
            צבע{value.color ? <span className="ms-2 font-normal text-ink-3">{value.color}</span> : null}
          </legend>
          <div className="flex flex-wrap items-center gap-2" role="radiogroup" aria-label="צבע המוצר">
            {SWATCHES.map((s) => {
              const on = selected === s.name;
              return (
                <button
                  key={s.name}
                  type="button"
                  role="radio"
                  aria-checked={on}
                  aria-label={s.name}
                  title={s.name}
                  onClick={() => onChange({ color: s.name, color_hex: s.hex })}
                  className={cx(
                    'relative grid size-8 place-items-center rounded-full border transition-shadow',
                    on ? 'border-ink shadow-[0_0_0_2px_var(--color-paper),0_0_0_4px_var(--color-bag)]' : 'border-line-strong hover:border-ink-2',
                  )}
                  style={
                    s.hex
                      ? { background: s.hex }
                      : { background: 'repeating-linear-gradient(45deg,#e8f0f5 0 4px,#ffffff 4px 8px)' }
                  }
                >
                  {on && <Check className={cx('size-4', s.hex && luminance(s.hex) < 0.25 ? 'text-white' : 'text-ink')} aria-hidden />}
                </button>
              );
            })}
            <label
              className={cx(
                'relative inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-full border px-2.5 text-[12.5px]',
                customHex ? 'border-bag text-bag' : 'border-line-strong text-ink-2 hover:text-ink',
              )}
              title="בחר כל צבע"
            >
              <span className="size-4 rounded-full border border-line-strong" style={{ background: customHex ?? '#ffffff' }} aria-hidden />
              <Pipette className="size-3.5" aria-hidden />
              צבע אחר
              <input
                type="color"
                aria-label="צבע אחר"
                value={isHex(value.color_hex) ? value.color_hex : '#8a9096'}
                onChange={(e) => onChange({ color_hex: e.target.value })}
                className="absolute inset-0 cursor-pointer opacity-0"
              />
            </label>
          </div>
          {customHex && (
            <p className="mt-1.5 text-[12px] text-ink-3">
              צבע מותאם <span className="ltr tnum">{customHex}</span>. שם הצבע במפרט נשאר כפי שהוא.
            </p>
          )}
        </fieldset>
      </div>
    </div>
  );
}
