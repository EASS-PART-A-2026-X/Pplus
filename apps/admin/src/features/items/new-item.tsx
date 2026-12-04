import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ChevronDown, Copy, Plus, Sparkles, Trash2 } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { toast } from 'sonner';
import { api, ApiError, unwrap, type Item, type ItemFull } from '@/api/client';
import { qk, useAllItems, useCategories, useUoms } from '@/api/hooks';
import { BidiText } from '@/components/bidi';
import { UnsavedChangesDialog } from '@/components/form-status';
import { ItemPicker } from '@/components/item-picker';
import { Button, Field, IconButton, Input, Kbd, PageHeader, Select } from '@/components/ui';
import { shortName } from '@/features/explain';
import { SimilarItems } from '@/features/items/similar-items';
import { ProductIcon } from '@/features/product-icon';
import { ProductLookEditor, type LookValue } from '@/features/product-look-editor';
import { cx } from '@/lib/cx';
import { num, unitName } from '@/lib/format';
import { useHotkeys, useUnsavedGuard } from '@/lib/forms';
import { chainLevels, cleanSize, ladderSentence, suggestItem } from '@/lib/item-suggest';
import { ICONS, iconFor, isIconKind } from '@/lib/product-look';

import { FormSection, NewItemSummary, StickyActions } from '@/features/items/new-item-parts';
/* ── New item: three required fields, everything else later (02 §6.2, NEW-1…5) ── */

type UnitRow = { uom_code: string; factor: string };
type Form = {
  name_he: string;
  sku: string;
  category_id: string;
  base_uom_code: string;
  display_uom_code: string;
  reorder_point: string;
  barcode: string;
  w: string;
  h: string;
  micron: string;
};
type Unique = { state: 'idle' | 'checking' | 'free' | 'taken'; name?: string };

const EMPTY: Form = {
  name_he: '',
  sku: '',
  category_id: '',
  base_uom_code: 'unit',
  display_uom_code: 'unit',
  reorder_point: '',
  barcode: '',
  w: '',
  h: '',
  micron: '',
};
const NO_LOOK: LookValue = { icon: null, color: '', color_hex: null };

function validate(k: keyof Form, f: Form): string {
  const v = f[k].trim();
  if (k === 'name_he' && !v) return 'הזן שם מוצר';
  if (k === 'sku' && !v) return 'הזן מק״ט';
  if (k === 'category_id' && !v) return 'בחר קטגוריה';
  if (k === 'barcode' && v && !/^\d{8,14}$/.test(v)) return 'ברקוד הוא 8–14 ספרות';
  if (k === 'reorder_point' && v && !(/^\d+(\.\d+)?$/.test(v) && num(v) >= 0)) return 'הזן נקודת הזמנה, 0 או יותר';
  return '';
}

/**
 * SKU / barcode uniqueness while typing (G-4): an exact lookup after a pause. The barcode has an
 * exact filter (`GET /items?barcode=`); the SKU goes through the search and is matched exactly here.
 */
function useUnique(kind: 'sku' | 'barcode', value: string, valid: boolean): Unique {
  const [res, setRes] = useState<Unique>({ state: 'idle' });
  useEffect(() => {
    const v = value.trim();
    if (!v || !valid) {
      setRes({ state: 'idle' });
      return;
    }
    let live = true;
    setRes({ state: 'checking' });
    const timer = setTimeout(async () => {
      try {
        const query = kind === 'barcode' ? { barcode: v, limit: 5 } : { q: v, limit: 50 };
        const data = (await unwrap(api.GET('/api/v1/items', { params: { query } }))) as { items: Item[] };
        const hit = data.items.find((i) => (kind === 'barcode' ? i.barcode === v : i.sku.toLowerCase() === v.toLowerCase()));
        if (live) setRes(hit ? { state: 'taken', name: hit.name_he } : { state: 'free' });
      } catch {
        // The server still checks on create; a failed lookup never blocks.
        if (live) setRes({ state: 'idle' });
      }
    }, 350);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [kind, value, valid]);
  return res;
}

/** Rebuild the form from an existing item, without its SKU and barcode (NEW-2 "שכפל ממוצר קיים"). */
function fromItem(it: ItemFull): { form: Form; chain: UnitRow[]; look: LookValue } {
  const chain: UnitRow[] = [];
  let parent = it.base_uom_code;
  for (let i = 0; i < it.units.length; i++) {
    const next = it.units.find((u) => u.parent_uom_code === parent && u.uom_code !== parent);
    if (!next) break;
    chain.push({ uom_code: next.uom_code, factor: String(num(next.factor_to_parent)) });
    parent = next.uom_code;
  }
  const disp = it.units.find((u) => u.uom_code === it.display_uom_code);
  const f = num(disp?.factor_to_base) || 1;
  const s = it.spec as Record<string, unknown>;
  const str = (v: unknown) => (typeof v === 'string' || typeof v === 'number' ? String(v) : '');
  return {
    form: {
      name_he: it.name_he,
      sku: '',
      barcode: '',
      category_id: it.category_id,
      base_uom_code: it.base_uom_code,
      display_uom_code: it.display_uom_code,
      reorder_point: String(Math.round((num(it.reorder_point) / f) * 1000) / 1000),
      w: cleanSize(str(s.size_w_cm)) ?? '',
      h: cleanSize(str(s.size_h_cm)) ?? '',
      micron: cleanSize(str(s.micron)) ?? '',
    },
    chain,
    look: {
      icon: isIconKind(s.icon) ? s.icon : null,
      color: str(s.color),
      color_hex: typeof s.color_hex === 'string' ? s.color_hex : null,
    },
  };
}

export function NewItemPage() {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [params] = useSearchParams();
  const categories = useCategories().data ?? [];
  const uoms = useUoms().data ?? [];
  const allItems = useAllItems().data;
  const [form, setForm] = useState<Form>(() => ({
    ...EMPTY,
    name_he: params.get('name') ?? '',
    barcode: params.get('barcode') ?? '',
  }));
  const [lookV, setLook] = useState<LookValue>(NO_LOOK);
  const [lookOpen, setLookOpen] = useState(false);
  const [chain, setChain] = useState<UnitRow[]>([]);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [copiedFrom, setCopiedFrom] = useState<string | null>(null);
  const [leaving, setLeaving] = useState<string | null>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  const skuRef = useRef<HTMLInputElement>(null);
  // The copy picker opens on demand, so the form starts with the product name.
  const [copyOpen, setCopyOpen] = useState(false);

  const change = (k: keyof Form) => (e: { target: { value: string } }) => {
    const next = { ...form, [k]: e.target.value };
    setForm(next);
    // A shown error re-checks as you type, so it disappears the moment it is fixed.
    if (errors[k]) setErrors((er) => ({ ...er, [k]: validate(k, next) }));
  };
  const blur = (k: keyof Form) => () => setErrors((er) => ({ ...er, [k]: validate(k, form) }));

  // ?from=<id>: start as a copy of that item (the item page's "שכפל").
  const fromId = params.get('from');
  const copy = async (id: string) => {
    try {
      const it = (await unwrap(api.GET('/api/v1/items/{item_id}', { params: { path: { item_id: id } } }))) as ItemFull;
      const c = fromItem(it);
      setForm(c.form);
      setChain(c.chain);
      setLook(c.look);
      setErrors({});
      setCopiedFrom(shortName(it.name_he));
      toast.success(`הפרטים הועתקו מ„${shortName(it.name_he)}”. הזן מק״ט וברקוד חדשים.`);
      setTimeout(() => skuRef.current?.focus(), 0);
    } catch (e) {
      toast.error(e instanceof ApiError ? e.userMessage : 'טעינת המוצר להעתקה נכשלה.');
    }
  };
  useEffect(() => {
    if (fromId) void copy(fromId);
    // Runs when ?from= changes only. `copy` is recreated every render and only reads setters and
    // refs plus the id it is given, so it never sees stale state; listing it would refetch every render.
  }, [fromId]);

  const levels = useMemo(() => chainLevels(form.base_uom_code, chain), [chain, form.base_uom_code]);
  const unitCodes = levels.map((l) => l.code);
  const displayFactor = levels.find((l) => l.code === form.display_uom_code)?.toBase ?? 1;
  const ladder = ladderSentence(levels);

  const skuCheck = useUnique('sku', form.sku, Boolean(form.sku.trim()));
  const bcCheck = useUnique('barcode', form.barcode, /^\d{8,14}$/.test(form.barcode.trim()));
  const skuTaken = skuCheck.state === 'taken' ? `המק״ט כבר קיים במערכת (${shortName(skuCheck.name ?? '')})` : '';
  const bcTaken = bcCheck.state === 'taken' ? `הברקוד כבר שייך ל„${shortName(bcCheck.name ?? '')}”` : '';

  const cat = categories.find((c) => c.id === form.category_id);
  const suggestion = useMemo(
    () =>
      suggestItem({
        categoryName: cat?.name_he,
        categorySlug: cat?.slug,
        siblingSkus: (allItems ?? []).filter((i) => i.category_id === form.category_id).map((i) => i.sku),
        w: form.w,
        h: form.h,
        micron: form.micron,
      }),
    [cat, allItems, form.category_id, form.w, form.h, form.micron],
  );
  const showSuggestion = suggestion && (suggestion.sku !== form.sku.trim() || suggestion.name !== form.name_he.trim());

  // After "צור והוסף עוד" the kept category / units / look are not unsaved work.
  const [kept, setKept] = useState(false);
  const dirty =
    !leaving &&
    (Boolean(form.name_he || form.sku || form.barcode || form.w || form.h || form.micron || form.reorder_point) ||
      (!kept && Boolean(chain.length || lookV.icon || lookV.color_hex)));
  const guard = useUnsavedGuard(dirty);
  useEffect(() => {
    if (leaving) navigate(`/items/${leaving}`);
  }, [leaving, navigate]);

  const create = useMutation({
    mutationFn: (_v: { another: boolean }) => {
      const units = [
        { uom_code: form.base_uom_code },
        ...chain.map((r, i) => ({ uom_code: r.uom_code, parent_uom_code: unitCodes[i]!, factor_to_parent: r.factor })),
      ];
      const spec: Record<string, string> = {};
      if (form.w) spec.size_w_cm = form.w;
      if (form.h) spec.size_h_cm = form.h;
      if (form.micron) spec.micron = form.micron;
      if (lookV.icon) spec.icon = lookV.icon;
      if (lookV.color.trim()) spec.color = lookV.color.trim();
      if (lookV.color_hex) spec.color_hex = lookV.color_hex;
      return unwrap(
        api.POST('/api/v1/items', {
          body: {
            name_he: form.name_he.trim(),
            sku: form.sku.trim(),
            category_id: form.category_id,
            base_uom_code: form.base_uom_code,
            display_uom_code: form.display_uom_code,
            // NEW-5: left empty means 0 until there is a month of moves to suggest from.
            reorder_point: String(num(form.reorder_point) * displayFactor),
            barcode: form.barcode.trim() || null,
            spec,
            units: chain.length ? units : null,
          } as never,
        }),
      );
    },
    onSuccess: (item, { another }) => {
      const id = (item as { id: string }).id;
      qc.invalidateQueries({ queryKey: qk.items });
      if (!another) {
        toast.success('המוצר נוצר');
        setLeaving(id);
        return;
      }
      // "צור והוסף עוד": keep the category, units and look — the next size in a series.
      toast.success(`המוצר „${shortName(form.name_he.trim())}” נוצר`, {
        action: { label: 'פתח', onClick: () => navigate(`/items/${id}`) },
      });
      setForm((f) => ({ ...f, name_he: '', sku: '', barcode: '', w: '', h: '', micron: '', reorder_point: '' }));
      setErrors({});
      setCopiedFrom(null);
      setKept(true);
      setTimeout(() => nameRef.current?.focus(), 0);
    },
    onError: (e) => {
      if (e instanceof ApiError && e.problem?.errors?.length) {
        const map: Record<string, string> = {};
        e.problem.errors.forEach((er) => (map[String(er.loc[er.loc.length - 1])] = er.message_he));
        setErrors(map);
      }
      toast.error(e instanceof ApiError ? e.userMessage : 'יצירת המוצר נכשלה. בדוק את החיבור ונסה שוב.');
    },
  });

  const submit = (another = false) => {
    if (create.isPending) return;
    const e: Record<string, string> = {};
    for (const k of ['name_he', 'sku', 'category_id', 'barcode', 'reorder_point'] as const) {
      const m = validate(k, form);
      if (m) e[k] = m;
    }
    if (!e.sku && skuTaken) e.sku = skuTaken;
    if (!e.barcode && bcTaken) e.barcode = bcTaken;
    chain.forEach((r, i) => {
      if (!(num(r.factor) > 0)) e[`factor${i}`] = 'הזן כמות גדולה מ-0';
    });
    setErrors(e);
    if (Object.keys(e).length) {
      const first = document.querySelector<HTMLElement>('[aria-invalid="true"]');
      first?.focus();
      return;
    }
    create.mutate({ another });
  };

  useHotkeys({ 'mod+s': () => submit(false), 'mod+enter': () => submit(false) }, { enabled: !guard.blocked });

  const free = uoms.filter((u) => !u.is_weight && !unitCodes.includes(u.code));
  const lookKind = iconFor({ icon: lookV.icon }, cat?.slug, form.name_he);
  const lookLabel = ICONS.find((i) => i.kind === lookKind)?.label ?? '';

  const required = [
    { key: 'name', label: 'שם', ok: Boolean(form.name_he.trim()) },
    { key: 'sku', label: 'מק״ט', ok: Boolean(form.sku.trim()) && !skuTaken },
    { key: 'cat', label: 'קטגוריה', ok: Boolean(form.category_id) },
  ];

  return (
    <div className="mx-auto max-w-[1180px]">
      <PageHeader
        back={
          <Link to="/items" className="mb-1 inline-block text-[13px] text-ink-2 hover:text-ink">
            מוצרים
          </Link>
        }
        title="מוצר חדש"
        meta="רק שם, מק״ט וקטגוריה הם חובה. את כל השאר אפשר להשלים עכשיו או אחר כך בדף המוצר."
      />

      {!copyOpen && !copiedFrom ? (
        <div className="-mt-2 mb-5">
          <Button type="button" size="s" variant="quiet" icon={<Copy className="size-3.5" />} onClick={() => setCopyOpen(true)}>
            שכפל ממוצר קיים
          </Button>
        </div>
      ) : (
        <div className="mb-5 flex flex-wrap items-center gap-3 rounded-m border border-line bg-mist/50 px-4 py-3 lg:me-[352px]">
          <Copy className="size-4 text-ink-2" aria-hidden />
          <span className="text-[13.5px] text-ink-2">{copiedFrom ? <>הועתק מ„{copiedFrom}”. אפשר לבחור מוצר אחר:</> : 'שכפל ממוצר קיים:'}</span>
          <div className="min-w-56 flex-1">
            <ItemPicker value={null} onChange={(it) => void copy(it.id)} label="מוצר לשכפול" autoFocus={copyOpen && !copiedFrom} />
          </div>
        </div>
      )}

      <div className="grid items-start gap-8 lg:grid-cols-[minmax(0,1fr)_320px]">
        <form
          className="min-w-0 space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            submit(false);
          }}
          noValidate
        >
          <FormSection n={1} title="זיהוי" tag="חובה" required>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="שם המוצר" htmlFor="name" required error={errors.name_he} className="sm:col-span-2">
                <Input
                  ref={nameRef}
                  id="name"
                  value={form.name_he}
                  onChange={change('name_he')}
                  onBlur={blur('name_he')}
                  invalid={!!errors.name_he}
                  placeholder="שקית אשפה 75×90 ס״מ, 28 מיקרון, LD שחורה"
                />
              </Field>
              <Field
                label="מק״ט"
                htmlFor="sku"
                required
                error={errors.sku || skuTaken}
                hint={skuCheck.state === 'checking' ? 'בודק שהמק״ט פנוי…' : skuCheck.state === 'free' ? 'המק״ט פנוי' : undefined}
              >
                <Input
                  ref={skuRef}
                  id="sku"
                  dir="ltr"
                  value={form.sku}
                  onChange={change('sku')}
                  onBlur={blur('sku')}
                  invalid={!!(errors.sku || skuTaken)}
                  placeholder="BAG-75x90-28-LD"
                  className="text-end"
                />
              </Field>
              <Field label="קטגוריה" htmlFor="cat" required error={errors.category_id}>
                <Select id="cat" value={form.category_id} onChange={change('category_id')} onBlur={blur('category_id')} invalid={!!errors.category_id}>
                  <option value="" disabled>
                    בחר קטגוריה…
                  </option>
                  {categories.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name_he}
                    </option>
                  ))}
                </Select>
              </Field>
            </div>
          </FormSection>

          <FormSection n={2} title="מפרט ומראה" tag="לא חובה" desc="המידות מופיעות בחיפוש (למשל 75×90), ומהן נציע שם ומק״ט.">
            <div className="grid gap-4 sm:grid-cols-2">
              {/* Width × length reads like the size on the box; thickness beside it. */}
              <div role="group" aria-label="מידות" className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)_minmax(0,1fr)] items-start gap-x-2 sm:col-span-2 sm:max-w-[520px]">
                <Field label="רוחב (ס״מ)" htmlFor="w">
                  <Input id="w" numeric value={form.w} onChange={change('w')} />
                </Field>
                <span aria-hidden className="mt-[34px] text-[15px] text-ink-3 pointer-coarse:mt-[36px]">
                  ×
                </span>
                <Field label="אורך (ס״מ)" htmlFor="h">
                  <Input id="h" numeric value={form.h} onChange={change('h')} />
                </Field>
                <Field label="עובי (מיקרון)" htmlFor="mic" className="ms-2">
                  <Input id="mic" numeric value={form.micron} onChange={change('micron')} />
                </Field>
              </div>
              <SimilarItems
                items={allItems}
                w={form.w}
                h={form.h}
                micron={form.micron}
                catSlug={new Map(categories.map((c) => [c.id, c.slug]))}
                onCopy={(id) => void copy(id)}
              />
              {showSuggestion && suggestion && (
                <div
                  role="status"
                  aria-label="הצעה למק״ט ולשם"
                  className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-m border border-bag/30 bg-bag-tint/50 px-4 py-3 sm:col-span-2"
                >
                  <Sparkles className="size-4 shrink-0 text-bag" aria-hidden />
                  <div className="min-w-0 flex-1 text-[13.5px]">
                    <span className="text-ink-2">הצעה לפי הקטגוריה והמידות: </span>
                    <span className="ltr tnum font-medium" data-suggested-sku="">
                      {suggestion.sku}
                    </span>
                    <span className="text-ink-2"> · </span>
                    <span className="font-medium" data-suggested-name="">
                      <BidiText text={suggestion.name} />
                    </span>
                  </div>
                  <Button
                    type="button"
                    size="s"
                    onClick={() => {
                      const next = { ...form, sku: suggestion.sku, name_he: suggestion.name };
                      setForm(next);
                      setErrors((er) => ({ ...er, sku: '', name_he: '' }));
                    }}
                  >
                    השתמש בהצעה
                  </Button>
                </div>
              )}
              <Field
                label="ברקוד"
                htmlFor="bc"
                error={errors.barcode || bcTaken}
                hint={bcCheck.state === 'checking' ? 'בודק…' : 'כדי לסרוק את המוצר בקבלה ובמשלוח'}
              >
                <Input
                  id="bc"
                  numeric
                  value={form.barcode}
                  onChange={change('barcode')}
                  onBlur={blur('barcode')}
                  invalid={!!(errors.barcode || bcTaken)}
                  placeholder="8–14 ספרות"
                />
              </Field>
              <div className="flex flex-col gap-1.5">
                <span className="text-[13px] font-medium text-ink-2" id="look-label">
                  מראה
                </span>
                {/* NEW-4: folded by default, with the icon the category suggests. */}
                <div className="flex min-h-10 items-center gap-3 rounded-s border border-control px-2 py-1" aria-labelledby="look-label" role="group">
                  <span className="grid size-8 shrink-0 place-items-center rounded-s bg-mist">
                    <ProductIcon
                      spec={{ size_w_cm: '60', size_h_cm: '70', color: lookV.color, color_hex: lookV.color_hex }}
                      kind={lookKind}
                      box={30}
                      frameCm={90}
                      sticker="none"
                    />
                  </span>
                  <p className="min-w-0 flex-1 text-[13px] leading-snug" data-look-summary="">
                    <span className="block">
                      <span className="text-ink-2">סמל: </span>
                      <span className="font-medium">{lookLabel}</span>
                      {!lookV.icon && <span className="text-ink-3"> (מוצע לפי הקטגוריה)</span>}
                    </span>
                    <span className="block">
                    <span className="text-ink-2">צבע: </span>
                    <span className="font-medium">{lookV.color || (lookV.color_hex ? <span className="ltr tnum">{lookV.color_hex}</span> : 'לא נבחר')}</span>
                    </span>
                  </p>
                  <Button
                    type="button"
                    size="s"
                    variant="quiet"
                    aria-expanded={lookOpen}
                    aria-controls="look-editor"
                    icon={<ChevronDown className={cx('size-4 transition-transform', lookOpen && 'rotate-180')} />}
                    onClick={() => setLookOpen((o) => !o)}
                  >
                    {lookOpen ? 'סגור' : 'שנה'}
                  </Button>
                </div>
              </div>
              {lookOpen && (
                <div id="look-editor" className="sm:col-span-2">
                  <ProductLookEditor
                    value={lookV}
                    onChange={(p) => setLook((v) => ({ ...v, ...p }))}
                    size={{ size_w_cm: form.w, size_h_cm: form.h, micron: form.micron }}
                    categorySlug={cat?.slug}
                    name={form.name_he}
                    box={200}
                  />
                </div>
              )}
            </div>
          </FormSection>

          <FormSection
            n={3}
            title="יחידות מידה"
            tag="לא חובה"
            desc="יחידת הבסיס היא הקטנה ביותר שנספרת. כל יחידה גדולה מוגדרת לפי היחידה שמתחתיה, והמערכת מחשבת את ההמרה."
          >
            <div className="space-y-2">
              <div className="flex items-center gap-3">
                <span className="w-24 text-[13px] text-ink-2">יחידת בסיס</span>
                <Select
                  aria-label="יחידת בסיס"
                  value={form.base_uom_code}
                  onChange={(e) => setForm((f) => ({ ...f, base_uom_code: e.target.value, display_uom_code: e.target.value }))}
                  className="w-40"
                >
                  {uoms
                    .filter((u) => !u.is_weight)
                    .map((u) => (
                      <option key={u.code} value={u.code}>
                        {unitName(u.code, 1)}
                      </option>
                    ))}
                </Select>
              </div>
              {chain.map((r, i) => (
                <div key={i} className="flex flex-wrap items-start gap-3">
                  <span className="mt-2.5 w-24 text-[13px] text-ink-2">1</span>
                  <Select
                    aria-label={`יחידה ${i + 2}`}
                    value={r.uom_code}
                    onChange={(e) => setChain((c) => c.map((x, j) => (j === i ? { ...x, uom_code: e.target.value } : x)))}
                    className="w-40"
                  >
                    {[r.uom_code, ...free.map((u) => u.code)].map((code) => (
                      <option key={code} value={code}>
                        {unitName(code, 1)}
                      </option>
                    ))}
                  </Select>
                  <span className="mt-2.5 text-[14px]">=</span>
                  <div className="w-44">
                    <Input
                      numeric
                      aria-label={`כמה ${unitName(unitCodes[i]!)} ב${unitName(r.uom_code, 1)}`}
                      value={r.factor}
                      onChange={(e) => {
                        const v = e.target.value;
                        setChain((c) => c.map((x, j) => (j === i ? { ...x, factor: v } : x)));
                        if (errors[`factor${i}`] && num(v) > 0) setErrors((er) => ({ ...er, [`factor${i}`]: '' }));
                      }}
                      onBlur={() => setErrors((er) => ({ ...er, [`factor${i}`]: num(r.factor) > 0 ? '' : 'הזן כמות גדולה מ-0' }))}
                      suffix={unitName(unitCodes[i]!)}
                      invalid={!!errors[`factor${i}`]}
                    />
                    {errors[`factor${i}`] && <p className="mt-1 text-[13px] text-danger">{errors[`factor${i}`]}</p>}
                  </div>
                  {i === chain.length - 1 && (
                    <IconButton
                      type="button"
                      label="הסר יחידה"
                      onClick={() => {
                        setChain((c) => c.slice(0, -1));
                        setErrors((er) => ({ ...er, [`factor${i}`]: '' }));
                        if (form.display_uom_code === r.uom_code) setForm((f) => ({ ...f, display_uom_code: f.base_uom_code }));
                      }}
                    >
                      <Trash2 className="size-4" />
                    </IconButton>
                  )}
                </div>
              ))}
              {free.length > 0 && (
                // One button per unit that can still be added, so roll → carton → pallet is three clicks.
                <div role="group" aria-label="הוסף יחידה גדולה יותר" className="flex flex-wrap items-center gap-1.5 pt-1">
                  <span className="me-1 text-[13px] text-ink-2">הוסף יחידה גדולה יותר:</span>
                  {free.map((u) => (
                    <Button
                      key={u.code}
                      type="button"
                      size="s"
                      icon={<Plus className="size-3.5" />}
                      onClick={() => setChain((c) => [...c, { uom_code: u.code, factor: '' }])}
                    >
                      {unitName(u.code, 1)}
                    </Button>
                  ))}
                </div>
              )}
            </div>
            {/* NEW-3: the chain as one live sentence. */}
            {ladder && (
              <p className="mt-4 rounded-s bg-mist px-3 py-2 text-[14px] text-ink" data-unit-ladder="" aria-live="polite">
                <span className="tnum">{ladder}</span>
              </p>
            )}
          </FormSection>

          <FormSection n={4} title="ספירה והזמנה" desc="באיזו יחידה רואים את המלאי, ומתי המוצר מסומן «נמוך».">
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="יחידת תצוגה" htmlFor="disp" required hint="היחידה שבה סופרים ורואים את המלאי">
                <Select id="disp" value={form.display_uom_code} onChange={change('display_uom_code')}>
                  {unitCodes.map((c) => (
                    <option key={c} value={c}>
                      {unitName(c, 2)}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field
                label="נקודת הזמנה"
                htmlFor="rp"
                error={errors.reorder_point}
                hint="אפשר להשאיר 0 — אחרי חודש של תנועות כרטיס המוצר יציע ערך. מתחת לכמות הזו המוצר יופיע ב„דורש טיפול”."
              >
                <Input
                  id="rp"
                  numeric
                  value={form.reorder_point}
                  onChange={change('reorder_point')}
                  onBlur={blur('reorder_point')}
                  placeholder="0"
                  suffix={unitName(form.display_uom_code)}
                  invalid={!!errors.reorder_point}
                />
              </Field>
            </div>
          </FormSection>

          {/* NEW-2: the actions stay in reach while the form scrolls (above the phone's bottom tabs). */}
          <StickyActions>
            <Button type="submit" variant="primary" loading={create.isPending && !create.variables?.another}>
              צור מוצר
            </Button>
            <Button type="button" loading={create.isPending && create.variables?.another} onClick={() => submit(true)}>
              צור והוסף עוד
            </Button>
            <Button type="button" variant="quiet" onClick={() => navigate('/items')}>
              ביטול
            </Button>
            <span className="me-auto hidden text-[12.5px] text-ink-3 md:inline">
              <span dir="ltr">
                <Kbd>Ctrl</Kbd>+<Kbd>Enter</Kbd>
              </span>{' '}
              או{' '}
              <span dir="ltr">
                <Kbd>Ctrl</Kbd>+<Kbd>S</Kbd>
              </span>{' '}
              יוצרים את המוצר
            </span>
          </StickyActions>
        </form>

        <NewItemSummary
          name={form.name_he}
          sku={form.sku}
          category={cat?.name_he}
          spec={{ size_w_cm: form.w, size_h_cm: form.h, micron: form.micron, color: lookV.color, color_hex: lookV.color_hex }}
          kind={lookKind}
          ladder={ladder}
          display={form.display_uom_code}
          reorder={form.reorder_point}
          required={required}
        />
      </div>
      <UnsavedChangesDialog guard={guard} body="המוצר עוד לא נוצר. אם תצא עכשיו הפרטים שמילאת יאבדו." />
    </div>
  );
}
