import * as Sw from '@radix-ui/react-switch';
import { useQueryClient } from '@tanstack/react-query';
import { ExternalLink } from 'lucide-react';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { type ItemFull } from '@/api/client';
import { useAudit, useCategories } from '@/api/hooks';
import { Button, Chip, EmptyState, Input, Select, Skeleton } from '@/components/ui';
import { unitFactor } from '@/features/explain';
import { InlineField, numberError, useInlineEditing } from '@/features/inline-edit';
import { ReorderDelta } from '@/features/item/reorder-delta';
import { ProductLookEditor, type LookValue } from '@/features/product-look-editor';
import { cx } from '@/lib/cx';
import { fmtDate, fmtDateTime, fmtNum, fmtNum1, fmtQty, num, unitName } from '@/lib/format';
import { AUDIT_ACTION, FIELD_LABEL } from '@/lib/labels';
import { toastUndo } from '@/lib/undo';
import { putUnitFactor } from '@/features/unit-factors';
import { useDailyDemandBase } from '@/features/item/stock-moves';
import { errorText, useItemEdit, usePublish, type EditRequest } from '@/features/item/item-edit';

/* ── Spec tab: every value edits in place (ITEM-1); the look saves itself ── */

type SpecKey =
  | 'name_he'
  | 'name_en'
  | 'category_id'
  | 'barcode'
  | 'size_w_cm'
  | 'size_h_cm'
  | 'micron'
  | 'volume_l'
  | 'material'
  | 'color'
  | 'recycled_pct';

type SpecField = {
  key: SpecKey;
  label: string;
  top?: boolean;
  numeric?: boolean;
  ltr?: boolean;
  suffix?: string;
  placeholder?: string;
  required?: boolean;
};

const SPEC_GROUPS: { title: string; fields: SpecField[] }[] = [
  {
    title: 'זיהוי',
    fields: [
      { key: 'name_he', label: 'שם', top: true, required: true },
      { key: 'name_en', label: 'שם באנגלית', top: true, ltr: true },
      { key: 'category_id', label: 'קטגוריה', top: true },
      { key: 'barcode', label: 'ברקוד', top: true, numeric: true },
    ],
  },
  {
    title: 'מידות וחומר',
    fields: [
      { key: 'size_w_cm', label: 'רוחב', numeric: true, suffix: 'ס״מ' },
      { key: 'size_h_cm', label: 'אורך', numeric: true, suffix: 'ס״מ' },
      { key: 'micron', label: 'עובי', numeric: true, suffix: 'מיקרון' },
      { key: 'volume_l', label: 'נפח', numeric: true, suffix: 'ליטר' },
      { key: 'material', label: 'חומר', ltr: true, placeholder: 'LDPE' },
      { key: 'color', label: 'צבע' },
      { key: 'recycled_pct', label: 'תכולה ממוחזרת', numeric: true, suffix: '%' },
    ],
  },
];

const nul = (v: string) => (v.trim() === '' ? null : v.trim());
const specOf = (it: ItemFull) => it.spec as unknown as Record<string, unknown>;

function rawValue(item: ItemFull, f: SpecField): string {
  const v = f.top ? (item as unknown as Record<string, unknown>)[f.key] : specOf(item)[f.key];
  return v === null || v === undefined ? '' : String(v);
}

function lookOf(item: ItemFull): LookValue {
  const s = item.spec;
  return { icon: (s.icon ?? null) as LookValue['icon'], color: s.color ?? '', color_hex: s.color_hex ?? null };
}

export function SpecTab({ item, request }: { item: ItemFull; request: EditRequest | null }) {
  const categories = useCategories().data ?? [];
  const edit = useItemEdit(item);
  const { editing, props } = useInlineEditing(request);
  const [draft, setDraft] = useState<{ key: SpecKey; value: string } | null>(null);
  const [lookDraft, setLookDraft] = useState<LookValue | null>(null);

  // The look saves itself shortly after the last pick (several clicks → one save, one undo).
  useEffect(() => {
    if (!lookDraft) return;
    const t = window.setTimeout(async () => {
      const before = lookOf(edit.latest());
      await edit.change(
        'מראה המוצר',
        { spec: { ...specOf(edit.latest()), ...lookDraft, color: nul(lookDraft.color) } },
        () => ({ spec: { ...specOf(edit.latest()), ...before, color: nul(before.color) } }),
      );
      setLookDraft(null);
    }, 700);
    return () => window.clearTimeout(t);
  }, [lookDraft, edit]);

  const save = (f: SpecField) => async (v: string) => {
    const old = rawValue(edit.latest(), f);
    const value = f.key === 'name_he' ? v.trim() : nul(v);
    if (f.top) return edit.change(f.label, { [f.key]: value }, { [f.key]: old === '' ? null : old });
    return edit.change(
      f.label,
      { spec: { ...specOf(edit.latest()), [f.key]: value } },
      () => ({ spec: { ...specOf(edit.latest()), [f.key]: old === '' ? null : old } }),
    );
  };

  const sized = (k: 'size_w_cm' | 'size_h_cm' | 'micron') =>
    draft?.key === k ? draft.value : rawValue(item, { key: k, label: '' });
  const look = lookDraft ?? lookOf(item);

  return (
    <div className="max-w-[760px]">
      {item.is_published && (editing || lookDraft) && (
        <p role="status" className="mb-5 rounded-s border border-bag/30 bg-bag-tint px-4 py-3 text-[14px] text-bag">
          השינוי יופיע באתר ובמפרט ה-PDF אחרי שמירה.
        </p>
      )}
      <section aria-label="מראה המוצר" className="mb-8">
        <h3 className="mb-2 flex items-baseline justify-between text-title-s font-semibold">
          מראה
          <span className="text-[12.5px] font-normal text-ink-3">{lookDraft ? 'שומר…' : 'נשמר מיד עם הבחירה'}</span>
        </h3>
        <ProductLookEditor
          value={look}
          onChange={(v) => setLookDraft((x) => ({ ...(x ?? lookOf(item)), ...v }))}
          size={{ size_w_cm: sized('size_w_cm'), size_h_cm: sized('size_h_cm'), micron: sized('micron') }}
          categorySlug={categories.find((c) => c.id === item.category_id)?.slug}
          name={item.name_he}
        />
      </section>
      {SPEC_GROUPS.map((g) => (
        <section key={g.title} aria-label={g.title} className="mb-8">
          <h3 className="mb-1 text-title-s font-semibold">{g.title}</h3>
          {g.fields.map((f) => {
            const raw = rawValue(item, f);
            const catName = categories.find((c) => c.id === raw)?.name_he;
            const text = f.key === 'category_id' ? (catName ?? '') : raw ? (f.suffix ? `${raw} ${f.suffix}` : raw) : '';
            return (
              <InlineField
                key={f.key}
                id={`s-${f.key}`}
                label={f.label}
                text={text}
                display={
                  f.numeric && raw ? (
                    <>
                      <span className="ltr tnum">{raw}</span>
                      {f.suffix && <span className="ms-1 text-ink-2">{f.suffix}</span>}
                    </>
                  ) : f.ltr && raw ? (
                    <span className="ltr">{raw}</span>
                  ) : undefined
                }
                value={raw}
                {...props(f.key)}
                onSave={save(f)}
                onDraft={(v) => setDraft(v === null ? null : { key: f.key, value: v })}
                validate={(v) =>
                  f.required && !v.trim() ? 'הזן ערך' : f.numeric && f.key !== 'barcode' ? numberError(v) : f.key === 'barcode' && v.trim() && !/^\d{8,14}$/.test(v.trim()) ? 'ברקוד הוא 8–14 ספרות' : null
                }
                numeric={f.numeric}
                dir={f.ltr ? 'ltr' : undefined}
                suffix={f.suffix}
                placeholder={f.placeholder}
                options={f.key === 'category_id' ? categories.map((c) => ({ value: c.id, label: c.name_he })) : undefined}
              />
            );
          })}
        </section>
      ))}
    </div>
  );
}

/* ── Units: the hierarchy (factors edit in place), and a converter ─── */

export function UnitsTab({ item, request }: { item: ItemFull; request: EditRequest | null }) {
  const qc = useQueryClient();
  const edit = useItemEdit(item);
  const { editing, props } = useInlineEditing(request);
  const nodes = useMemo(() => [...item.units].sort((a, b) => num(a.factor_to_base) - num(b.factor_to_base)), [item.units]);
  const [qty, setQty] = useState('1');
  const [from, setFrom] = useState(item.display_uom_code);

  const putFactor = (code: string, factor: string) => putUnitFactor(qc, item, code, factor);

  const save = (code: string) => async (v: string) => {
    const old = String(item.units.find((u) => u.uom_code === code)?.factor_to_parent ?? '');
    try {
      await putFactor(code, v.trim());
    } catch (e) {
      edit.fail(e);
      return false;
    }
    toastUndo({
      message: 'יחידות המידה עודכנו',
      description: `1 ${unitName(code, 1)} = ${v.trim()}`,
      undoneMessage: 'השינוי בוטל',
      undo: () =>
        putFactor(code, old).catch((e: unknown) => {
          throw new Error(errorText(e, 'בדוק את החיבור ונסה שוב.'));
        }),
    });
    return true;
  };

  const base = num(qty) * num(nodes.find((n) => n.uom_code === from)?.factor_to_base ?? 1);
  return (
    <div className="grid gap-10 lg:grid-cols-2">
      <section>
        <h2 className="mb-1 text-title-s font-semibold">מבנה היחידות</h2>
        <p className="mb-4 text-[13px] text-ink-2">
          כל יחידה מוגדרת לפי היחידה שמתחתיה. ההמרה ליחידת הבסיס מחושבת. לחץ על מספר כדי לשנות אותו.
        </p>
        <ol className="divide-y divide-line rounded-m border border-line">
          {[...nodes].reverse().map((n) => (
            <li key={n.uom_code} className="px-4 py-1.5">
              {n.parent_uom_code ? (
                <InlineField
                  id={`u-${n.uom_code}`}
                  label={`כמה ${unitName(n.parent_uom_code)} ב${unitName(n.uom_code, 1)}`}
                  caption={
                    <span className="inline-flex flex-wrap items-center gap-2 font-medium text-ink">
                      1 {unitName(n.uom_code, 1)} =
                      {n.uom_code === item.display_uom_code && <Chip tone="bag">יחידת תצוגה</Chip>}
                    </span>
                  }
                  text={`${fmtNum(n.factor_to_parent ?? 0)} ${unitName(n.parent_uom_code)}`}
                  display={
                    <span className="flex w-full flex-wrap items-baseline justify-between gap-2">
                      <span>
                        <span className="tnum">{fmtNum(n.factor_to_parent ?? 0)}</span> {unitName(n.parent_uom_code)}
                      </span>
                      <span className="tnum text-[13px] text-ink-3">
                        = {fmtNum(n.factor_to_base)} {unitName(item.base_uom_code, num(n.factor_to_base), true)}
                      </span>
                    </span>
                  }
                  value={String(n.factor_to_parent ?? '')}
                  {...props(`unit:${n.uom_code}`)}
                  onSave={save(n.uom_code)}
                  validate={(v) => numberError(v, { required: true, positive: true })}
                  numeric
                  suffix={unitName(n.parent_uom_code)}
                  className="border-b-0"
                />
              ) : (
                <div className="flex flex-wrap items-center gap-3 py-2">
                  <span className="w-20 font-medium">1 {unitName(n.uom_code, 1)}</span>
                  <span className="text-[13px] text-ink-2">יחידת הבסיס: המלאי נשמר ביחידה הזו</span>
                  {n.uom_code === item.display_uom_code && <Chip tone="bag">יחידת תצוגה</Chip>}
                </div>
              )}
            </li>
          ))}
        </ol>
        {editing && (
          <p role="status" className="mt-4 rounded-s bg-signal-tint px-3 py-2 text-[13.5px] text-signal">
            ישפיע על מסמכים חדשים בלבד. תנועות שכבר נרשמו ימשיכו להציג את הכמות כפי שהייתה ביום הרישום.
          </p>
        )}
      </section>
      <section>
        <h2 className="mb-1 text-title-s font-semibold">מחשבון המרה</h2>
        <p className="mb-4 text-[13px] text-ink-2">הטעות הנפוצה במלאי היא המרה שגויה. בדוק כאן לפני שרושמים.</p>
        <div className="flex gap-2">
          <Input numeric value={qty} onChange={(e) => setQty(e.target.value)} aria-label="כמות" className="w-32" />
          <Select value={from} onChange={(e) => setFrom(e.target.value)} aria-label="יחידה" className="w-40">
            {nodes.map((n) => (
              <option key={n.uom_code} value={n.uom_code}>
                {unitName(n.uom_code, 2)}
              </option>
            ))}
          </Select>
        </div>
        <ul className="mt-4 divide-y divide-line border-y border-line">
          {[...nodes].reverse().map((n) => (
            <li key={n.uom_code} className={cx('flex justify-between py-2.5 text-[15px]', n.uom_code === from && 'font-semibold')}>
              <span>{unitName(n.uom_code, 2)}</span>
              <span className="tnum">{fmtNum(Math.round((base / num(n.factor_to_base)) * 1000) / 1000)}</span>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}

/* ── Reorder point: values edit in place; the computed suggestion with its formula ── */

export function ReorderTab({ item, request }: { item: ItemFull; request: EditRequest | null }) {
  const edit = useItemEdit(item);
  const { props } = useInlineEditing(request);
  const demandBase = useDailyDemandBase(item);
  const f = unitFactor(item);
  const unit = item.display_uom_code;
  const [draft, setDraft] = useState<{ key: string; value: string } | null>(null);
  const shown = (base: string | number) => String(Math.round((num(base) / f) * 100) / 100);

  const rp = shown(item.reorder_point);
  const ss = draft?.key === 'safety_stock' ? draft.value : shown(item.safety_stock);
  const lt = draft?.key === 'lead_time_days' ? draft.value : String(item.lead_time_days);
  const daily = demandBase === null ? null : demandBase / f;
  const suggested = daily !== null ? Math.ceil(daily * num(lt) + num(ss)) : null;

  const qtyField = (key: 'reorder_point' | 'safety_stock', label: string, value: string, hint?: string) => (
    <InlineField
      id={`r-${key}`}
      label={label}
      text={`${value} ${unitName(unit, num(value), true)}`}
      display={
        <>
          <span className="tnum">{fmtNum(value)}</span> <span className="text-ink-2">{unitName(unit, num(value), true)}</span>
        </>
      }
      value={value}
      {...props(key)}
      hint={hint}
      onDraft={(v) => setDraft(v === null ? null : { key, value: v })}
      onSave={(v) => edit.change(label, { [key]: String(num(v) * f) }, { [key]: String(item[key]) })}
      validate={(v) => numberError(v, { required: true })}
      numeric
      suffix={unitName(unit, 2, true)}
    />
  );

  return (
    <div className="grid max-w-[980px] gap-10 lg:grid-cols-[1fr_380px]">
      <div>
        {qtyField('reorder_point', 'נקודת הזמנה', rp, 'מתחת לזה המוצר מופיע ב„דורש טיפול”')}
        {qtyField('safety_stock', 'מלאי ביטחון', shown(item.safety_stock))}
        <InlineField
          id="r-lead_time_days"
          label="זמן אספקה מהספק"
          text={`${item.lead_time_days} ימים`}
          display={
            <>
              <span className="tnum">{fmtNum(item.lead_time_days)}</span> <span className="text-ink-2">ימים</span>
            </>
          }
          value={String(item.lead_time_days)}
          {...props('lead_time_days')}
          onDraft={(v) => setDraft(v === null ? null : { key: 'lead_time_days', value: v })}
          onSave={(v) =>
            edit.change('זמן אספקה', { lead_time_days: Math.round(num(v)) }, { lead_time_days: item.lead_time_days })
          }
          validate={(v) => numberError(v, { required: true })}
          numeric
          suffix="ימים"
        />
      </div>
      <aside className="rounded-m border border-line bg-mist/60 p-5">
        <h3 className="text-title-s font-semibold">הצעה מחושבת</h3>
        <p className="mt-1 text-[13px] text-ink-2">ביקוש יומי ממוצע × זמן אספקה + מלאי ביטחון</p>
        {daily === null ? (
          <Skeleton className="mt-4 h-16" />
        ) : (
          <>
            <p className="tnum mt-4 text-[14px] leading-7 text-ink">
              {fmtNum1(daily)} × {fmtNum(num(lt))} + {fmtNum(num(ss))} ={' '}
              <strong className="text-[22px] font-semibold">{fmtNum(suggested ?? 0)}</strong> {unitName(unit, suggested ?? 0)}
            </p>
            <p className="mt-1 text-[12.5px] text-ink-3">הביקוש: משלוחים ב-30 הימים האחרונים חלקי 30.</p>
            {suggested !== null && suggested > 0 && (
              <ReorderDelta current={num(rp)} suggested={suggested} unitLabel={unitName(unit, 2, true)} />
            )}
            {num(lt) === 0 && <p className="mt-3 text-[13px] text-signal">הזן זמן אספקה כדי שההצעה תהיה שימושית.</p>}
            <Button
              size="s"
              className="mt-4"
              disabled={!suggested || String(suggested) === rp}
              onClick={() =>
                void edit.change(
                  'נקודת הזמנה',
                  { reorder_point: String((suggested ?? 0) * f) },
                  { reorder_point: String(item.reorder_point) },
                )
              }
            >
              השתמש בערך המוצע
            </Button>
          </>
        )}
      </aside>
    </div>
  );
}

/* ── Site: publish toggle; one record serves the site and the app ───── */

export function SiteTab({ item }: { item: ItemFull }) {
  const toggle = usePublish(item);
  return (
    <div className="max-w-[640px] space-y-6">
      <label className="flex items-start gap-4 rounded-m border border-line p-5">
        <Sw.Root
          checked={item.is_published}
          disabled={toggle.isPending}
          onCheckedChange={(on) => toggle.mutate(on)}
          className="relative mt-0.5 h-6 w-11 shrink-0 rounded-full border border-control bg-mist transition-colors data-[state=checked]:border-bag data-[state=checked]:bg-bag"
        >
          <Sw.Thumb className="absolute top-[1px] start-[1px] block size-5 rounded-full bg-paper shadow-sm transition-[inset-inline-start] duration-150 data-[state=checked]:start-[21px]" />
        </Sw.Root>
        <span>
          <span className="block text-[15px] font-medium">מפורסם בקטלוג באתר</span>
          <span className="mt-1 block text-[13.5px] text-ink-2">
            {item.is_published
              ? `מוצג ללקוחות מאז ${item.published_at ? fmtDate(item.published_at) : '—'}. המפרט והזמינות נקראים מאותה רשומה, כך שהאתר והמחסן לא סותרים זה את זה.`
              : 'לא מוצג באתר. הפרסום מציג את המפרט, יחידות האריזה ומדרגות המחיר.'}
          </span>
        </span>
      </label>
      <section>
        <h3 className="mb-2 text-title-s font-semibold">מדרגות מחיר</h3>
        {item.price_tiers.length === 0 ? (
          <p className="text-[14px] text-ink-2">עוד לא הוגדרו מדרגות מחיר. באתר יוצג „מחיר לפי הצעה”.</p>
        ) : (
          <ul className="divide-y divide-line border-y border-line">
            {item.price_tiers.map((t, i) => (
              <li key={i} className="tnum flex justify-between py-2 text-[14px]">
                <span>מ-{fmtQty(t.min_qty, t.uom)}</span>
                <span>
                  {t.price_from}
                  {t.price_to ? `–${t.price_to}` : ''} ₪
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
      {/* Not a link: the public product page arrives with the landing site (no URL to open yet). */}
      <p className="inline-flex items-center gap-1.5 text-[13.5px] text-ink-3" data-site-preview-note="">
        <ExternalLink className="size-4" aria-hidden />
        תצוגה מקדימה באתר תתאפשר כשאתר הנחיתה יעלה.
      </p>
    </div>
  );
}

/* ── History: field-level audit (who / when / what) ─────────────────── */

export function HistoryTab({ item }: { item: ItemFull }) {
  const { data, isLoading } = useAudit('item', item.id);
  if (isLoading) return <Skeleton className="h-48" />;
  if (!data?.length) return <EmptyState text="אין שינויים רשומים למוצר." />;
  return (
    <ol className="max-w-[820px] divide-y divide-line border-y border-line">
      {data.map((a) => (
        <li key={a.id} className="grid gap-x-6 gap-y-1 py-3 sm:grid-cols-[160px_1fr]">
          <div className="text-[13px] text-ink-2">
            <span className="tnum">{fmtDateTime(a.at)}</span>
            <div className="font-medium text-ink">{AUDIT_ACTION[a.action]}</div>
          </div>
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-[13.5px]">
            {Object.entries(a.diff as Record<string, { from: unknown; to: unknown }>).map(([k, v]) => (
              <Diff key={k} field={k} from={v?.from} to={v?.to} />
            ))}
          </dl>
        </li>
      ))}
    </ol>
  );
}

const SPEC_KEY_LABEL: Record<string, string> = {
  color: 'צבע',
  material: 'חומר',
  net_weight_g: 'משקל נטו (גרם)',
  size_w_cm: 'רוחב (ס״מ)',
  size_h_cm: 'אורך (ס״מ)',
  micron: 'עובי (מיקרון)',
  volume_l: 'נפח (ליטר)',
  recycled_pct: 'ממוחזר (%)',
  icon: 'אייקון',
  color_hex: 'גוון',
};
const POLICY_LABEL: Record<string, string> = { manual: 'ידנית', computed: 'מחושבת' };

/** One audit value as Hebrew text (names, units, yes/no, dates); never "[object Object]". */
function auditText(field: string, v: unknown): string {
  if (v === null || v === undefined) return '—';
  if (typeof v === 'boolean') return v ? 'כן' : 'לא';
  if (field.endsWith('_uom_code')) return unitName(String(v), 1);
  if (field === 'reorder_policy') return POLICY_LABEL[String(v)] ?? String(v);
  if (Array.isArray(v)) {
    if (!v.length) return '—';
    return v
      .map((x) => {
        if (x && typeof x === 'object') {
          const o = x as Record<string, unknown>;
          if (typeof o.uom_code === 'string') return `${unitName(o.uom_code, 1)}${o.factor_to_base != null ? ` ×${fmtNum(String(o.factor_to_base))}` : ''}`;
          return Object.values(o).filter((y) => y != null).map(String).join(' · ');
        }
        return String(x);
      })
      .join(' · ');
  }
  if (typeof v === 'object')
    return (
      Object.entries(v as object)
        .filter(([, x]) => x !== null && !(Array.isArray(x) && !x.length))
        .map(([k, x]) => `${SPEC_KEY_LABEL[k] ?? k}: ${auditText(k, x)}`)
        .join(', ') || '—'
    );
  return /^\d{4}-\d\d-\d\dT/.test(String(v)) ? fmtDateTime(String(v)) : String(v);
}

function Diff({ field, from, to }: { field: string; from: unknown; to: unknown }): ReactNode {
  // Each value is its own bidi island, so Latin codes and numbers never reshuffle the Hebrew around them.
  const show = (v: unknown) => <bdi>{auditText(field, v)}</bdi>;
  return (
    <>
      <dt className="text-ink-2">{FIELD_LABEL[field] ?? field}</dt>
      <dd className="min-w-0 break-words" dir="rtl">
        {from !== null && from !== undefined && (
          <>
            <span className="text-ink-3 line-through">{show(from)}</span>
            <span className="mx-1.5 text-ink-3">←</span>
          </>
        )}
        <span>{show(to)}</span>
      </dd>
    </>
  );
}
