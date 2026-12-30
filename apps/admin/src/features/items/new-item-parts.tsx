import { Check } from 'lucide-react';
import { type ReactNode } from 'react';
import { BidiText } from '@/components/bidi';
import { SpecDimension } from '@/components/ui';
import { ProductIcon } from '@/features/product-icon';
import { cx } from '@/lib/cx';
import { fmtNum, fmtQty, num, unitName } from '@/lib/format';
import { cleanSize } from '@/lib/item-suggest';
import { iconFor } from '@/lib/product-look';

/** A numbered card per part of the form; the tag says at a glance whether it can be skipped. */
export function FormSection({
  n,
  title,
  tag,
  required,
  desc,
  children,
}: {
  n: number;
  title: string;
  tag?: string;
  required?: boolean;
  desc?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="rounded-m border border-line bg-paper p-4 sm:p-5">
      <fieldset className="min-w-0">
        <legend className="flex w-full items-center gap-2">
          <span aria-hidden className="tnum grid size-6 place-items-center rounded-full bg-mist text-[12px] font-semibold text-ink-2">
            {n}
          </span>
          <span className="text-title-s font-semibold">{title}</span>
          {tag && (
            <span className={cx('rounded-s px-1.5 py-0.5 text-[12px] font-medium', required ? 'bg-danger-tint text-danger' : 'text-ink-3')}>
              {tag}
            </span>
          )}
        </legend>
        {desc && <p className="mt-1 text-[13px] text-ink-2">{desc}</p>}
        <div className="mt-4">{children}</div>
      </fieldset>
    </section>
  );
}

/**
 * Desktop side card: the product as it will appear, drawn from the form as it is typed, and what is
 * still missing before it can be created.
 */
export function NewItemSummary({
  name,
  sku,
  category,
  spec,
  kind,
  ladder,
  display,
  reorder,
  required,
}: {
  name: string;
  sku: string;
  category?: string;
  spec: { size_w_cm: string; size_h_cm: string; micron: string; color: string; color_hex: string | null };
  kind: ReturnType<typeof iconFor>;
  ladder: string | null;
  display: string;
  reorder: string;
  required: { key: string; label: string; ok: boolean }[];
}) {
  const missing = required.filter((r) => !r.ok);
  const w = cleanSize(spec.size_w_cm);
  const h = cleanSize(spec.size_h_cm);
  const mic = cleanSize(spec.micron);
  const rp = num(reorder);
  return (
    <aside aria-label="סיכום המוצר החדש" className="sticky top-20 hidden rounded-m border border-line bg-paper lg:block" data-new-item-summary="">
      <div className="grid place-items-center rounded-t-m bg-mist px-4 pt-5 pb-3">
        <ProductIcon spec={spec} kind={kind} box={150} frameCm={120} sticker="auto" />
      </div>
      <div className="space-y-4 p-4">
        <div className="min-w-0">
          <p className={cx('text-[15px] leading-snug font-semibold', !name.trim() && 'text-ink-3')}>
            {name.trim() ? <BidiText text={name.trim()} /> : 'המוצר החדש'}
          </p>
          <p className="mt-1 flex flex-wrap items-baseline gap-x-2 text-[13px] text-ink-2">
            {sku.trim() ? <span className="ltr tnum">{sku.trim()}</span> : <span className="text-ink-3">בלי מק״ט עדיין</span>}
            {category && (
              <>
                <span aria-hidden className="text-ink-3">
                  ·
                </span>
                <span>{category}</span>
              </>
            )}
          </p>
        </div>
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 border-t border-line pt-3 text-[13px]">
          <dt className="text-ink-2">מידה</dt>
          <dd className="tnum">
            {w ? (
              <>
                <SpecDimension w={w} h={h} />
                {mic && <span className="text-ink-2"> · {fmtNum(Number(mic))} מיקרון</span>}
              </>
            ) : mic ? (
              `${fmtNum(Number(mic))} מיקרון`
            ) : (
              <span className="text-ink-3">—</span>
            )}
          </dd>
          <dt className="text-ink-2">יחידות</dt>
          <dd className="tnum">{ladder ?? unitName(display, 2)}</dd>
          <dt className="text-ink-2">נמוך מתחת ל־</dt>
          <dd className="tnum">{rp > 0 ? fmtQty(rp, display) : <span className="text-ink-3">עוד לא נקבע</span>}</dd>
        </dl>
        <div className="border-t border-line pt-3" aria-live="polite">
          {missing.length ? (
            <>
              <p className="text-[13px] font-medium text-ink">כדי ליצור חסר:</p>
              <ul className="mt-1.5 flex flex-wrap gap-1.5">
                {missing.map((r) => (
                  <li key={r.key} className="rounded-s border border-line px-2 py-0.5 text-[12.5px] text-ink-2">
                    {r.label}
                  </li>
                ))}
              </ul>
            </>
          ) : (
            <p className="flex items-center gap-1.5 text-[13px] font-medium text-bag">
              <Check className="size-4" aria-hidden />
              מוכן ליצירה
            </p>
          )}
        </div>
      </div>
    </aside>
  );
}

export function StickyActions({ children }: { children: ReactNode }) {
  return (
    <div
      className="sticky bottom-[calc(68px+env(safe-area-inset-bottom))] z-20 -mx-4 flex flex-row-reverse flex-wrap items-center justify-start gap-2 border-t border-line bg-paper/95 px-4 py-3 backdrop-blur md:bottom-0"
      data-sticky-actions=""
    >
      {children}
    </div>
  );
}
