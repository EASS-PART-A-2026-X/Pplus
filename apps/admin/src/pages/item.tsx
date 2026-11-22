import * as Sw from '@radix-ui/react-switch';
import * as T from '@radix-ui/react-tabs';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ArrowDownToLine, ExternalLink, Truck, Wrench } from 'lucide-react';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { toast } from 'sonner';
import { api, ApiError, unwrap, type ItemFull } from '@/api/client';
import { qk, useAudit, useCategories, useDocIndex, useItem, useLookups, useRecentMoves } from '@/api/hooks';
import { BidiText } from '@/components/bidi';
import { FlowBars, StepChart } from '@/components/charts';
import { Button, Chip, EmptyState, ErrorState, Field, Input, Select, Skeleton, Stamp } from '@/components/ui';
import { ItemSpecLine, Qty, shortName, unitFactor } from '@/features/explain';
import { ProductLookEditor } from '@/features/product-look-editor';
import { cx } from '@/lib/cx';
import {
  fmtDate,
  fmtDateTime,
  fmtDay,
  fmtNum,
  fmtNum1,
  fmtQty,
  fmtSigned,
  fmtTime,
  num,
  unitName,
} from '@/lib/format';
import { AUDIT_ACTION, DOC_KIND, FIELD_LABEL } from '@/lib/labels';
import { dailyOnHand, stockState, withRunningBalance } from '@/lib/stock';

const HISTORY_DAYS = 90;

export function ItemPage() {
  const { id } = useParams();
  const { data: item, error, refetch } = useItem(id);
  const navigate = useNavigate();
  const categories = useCategories().data ?? [];
  const [tab, setTab] = useState('stock');

  if (error) return <ErrorState error={error} onRetry={() => refetch()} />;
  if (!item)
    return (
      <div className="page space-y-4">
        <Skeleton className="h-10 w-96" />
        <Skeleton className="h-28" />
        <Skeleton className="h-72" />
      </div>
    );

  const st = stockState(item);
  const cat = categories.find((c) => c.id === item.category_id);

  return (
    <div className="page">
      <header className="mb-6">
        <Link to="/items" className="mb-1 inline-block text-[13px] text-ink-2 hover:text-ink">
          מוצרים{cat ? ` / ${cat.name_he}` : ''}
        </Link>
        <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
          <div className="min-w-0">
            <h1 className="flex flex-wrap items-center gap-x-3 gap-y-1 text-title-l font-semibold">
              <BidiText text={shortName(item.name_he)} />
              {st === 'out' && <Chip tone="danger">אזל</Chip>}
              {st === 'low' && <Chip tone="signal">מתחת לנקודת הזמנה</Chip>}
              {item.is_published && <Stamp>באתר</Stamp>}
              {!item.is_active && <Chip>לא פעיל</Chip>}
            </h1>
            <div className="mt-1.5 flex flex-wrap items-baseline gap-x-5 gap-y-1 text-[14px] text-ink-2">
              <ItemSpecLine item={item} />
              <span>
                מק״ט <span className="ltr tnum text-ink">{item.sku}</span>
              </span>
              {item.barcode && (
                <span>
                  ברקוד <span className="ltr tnum text-ink">{item.barcode}</span>
                </span>
              )}
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button size="m" icon={<Wrench className="size-4" />} onClick={() => navigate(`/adjustments/new?item=${item.id}`)}>
              תקן יתרה
            </Button>
            <Button icon={<ArrowDownToLine className="size-4" />} onClick={() => navigate(`/receipts/new?items=${item.id}`)}>
              קבלה
            </Button>
            <Button variant="primary" icon={<Truck className="size-4" />} onClick={() => navigate(`/shipments/new?items=${item.id}`)}>
              משלוח
            </Button>
          </div>
        </div>
      </header>

      <Kpis item={item} />

      <div className="mt-8 grid grid-cols-[minmax(0,1fr)] gap-8 xl:grid-cols-[minmax(0,1fr)_300px] 2xl:grid-cols-[minmax(0,1fr)_340px]">
      <T.Root value={tab} onValueChange={setTab} className="min-w-0">
        <T.List
          aria-label="פרטי המוצר"
          className="no-print -mx-1 mb-6 flex gap-1 overflow-x-auto border-b border-line px-1"
        >
          {[
            ['stock', 'מלאי'],
            ['spec', 'מפרט'],
            ['units', 'יחידות מידה'],
            ['reorder', 'נקודת הזמנה'],
            ['site', 'אתר'],
            ['history', 'היסטוריה'],
          ].map(([v, l]) => (
            <T.Trigger
              key={v}
              value={v!}
              className="relative h-11 shrink-0 px-3 text-[14px] text-ink-2 transition-colors hover:text-ink data-[state=active]:font-semibold data-[state=active]:text-ink data-[state=active]:after:absolute data-[state=active]:after:inset-x-2 data-[state=active]:after:-bottom-px data-[state=active]:after:h-[3px] data-[state=active]:after:rounded-t-full data-[state=active]:after:bg-bag"
            >
              {l}
            </T.Trigger>
          ))}
        </T.List>
        <T.Content value="stock">
          <StockTab item={item} />
        </T.Content>
        <T.Content value="spec">
          <SpecTab item={item} />
        </T.Content>
        <T.Content value="units">
          <UnitsTab item={item} />
        </T.Content>
        <T.Content value="reorder">
          <ReorderTab item={item} />
        </T.Content>
        <T.Content value="site">
          <SiteTab item={item} />
        </T.Content>
        <T.Content value="history">
          <HistoryTab item={item} />
        </T.Content>
      </T.Root>
      <ItemFacts item={item} categoryName={cat?.name_he} onTab={setTab} />
      </div>
    </div>
  );
}

/* ── KPI strip: three stock figures, always labelled, never sharing a column (02 §2.3) ── */

function Kpis({ item }: { item: ItemFull }) {
  const moves = useRecentMoves(30, item.id).data;
  const look = useLookups();
  const f = unitFactor(item);
  const demand = useMemo(() => {
    if (!moves || !look.ready) return null;
    const shipped = moves
      .filter((m) => m.document_kind === 'shipment')
      .reduce((s, m) => s + (look.internal.has(m.location_from_id) ? num(m.qty_base) : -num(m.qty_base)), 0);
    return shipped / 30 / f;
  }, [moves, look, f]);
  const avail = num(item.stat.available_display);
  const days = demand && demand > 0 ? avail / demand : null;
  const rp = num(item.reorder_point) / f;

  const cell = 'flex flex-col gap-2 px-5 py-4';
  return (
    <div className="grid grid-cols-2 divide-line overflow-hidden rounded-m border border-line sm:grid-cols-5 sm:divide-x sm:divide-x-reverse">
      <div className={cell}>
        <span className="text-kpi font-semibold">
          <Qty item={item} figure="on_hand" short={false} className="[&_.qty-unit]:text-[14px] [&_.qty-unit]:font-normal" />
        </span>
        <span className="text-[14px] text-ink-2">במלאי</span>
      </div>
      <div className={cell}>
        <span className="text-kpi font-semibold">
          <Qty item={item} figure="reserved" short={false} className="[&_.qty-unit]:text-[14px] [&_.qty-unit]:font-normal" />
        </span>
        <span className="text-[14px] text-ink-2">משוריין להזמנות</span>
      </div>
      <div className={cx(cell, 'bg-bag-tint/50')}>
        <span className={cx('text-kpi font-semibold', avail <= 0 ? 'text-danger' : avail < rp ? 'text-signal' : 'text-ink')}>
          <Qty item={item} figure="available" short={false} className="[&_.qty-unit]:text-[14px] [&_.qty-unit]:font-normal" />
        </span>
        <span className="text-[14px] font-medium text-ink">זמין למכירה</span>
      </div>
      <div className={cell}>
        <span className="tnum text-kpi font-semibold">
          {days === null ? '—' : days > 365 ? '365+' : fmtNum(Math.round(days))}
          <span className="ms-1.5 text-[14px] font-normal text-ink-2">ימים</span>
        </span>
        <span className="text-[14px] text-ink-2">
          {demand ? `מספיק לפי ${fmtNum1(demand)} ${unitName(item.display_uom_code, 2, true)} ליום` : 'אין יציאות ב-30 יום'}
        </span>
      </div>
      <div className={cell}>
        <span className="tnum text-kpi font-semibold">
          {fmtNum(Math.round(rp * 10) / 10)}
          <span className="ms-1.5 text-[14px] font-normal text-ink-2">{unitName(item.display_uom_code, rp)}</span>
        </span>
        <span className="text-[14px] text-ink-2">נקודת הזמנה</span>
      </div>
    </div>
  );
}

/* ── Stock tab ───────────────────────────────────────────────────────── */

function StockTab({ item }: { item: ItemFull }) {
  const { data: moves, isLoading } = useRecentMoves(HISTORY_DAYS, item.id);
  const look = useLookups();
  const docIndex = useDocIndex();
  const [view, setView] = useState<'level' | 'flow'>('level');
  const [shown, setShown] = useState(20);
  const f = unitFactor(item);
  const unitShort = unitName(item.display_uom_code, 2, true);

  const days = useMemo(
    () => (moves && look.ready ? dailyOnHand(moves, num(item.stat.on_hand), look.internal, HISTORY_DAYS) : []),
    [moves, look, item.stat.on_hand],
  );
  const rows = useMemo(
    () => (moves && look.ready ? withRunningBalance(moves, num(item.stat.on_hand), look.internal) : []),
    [moves, look, item.stat.on_hand],
  );
  const totals = useMemo(() => days.reduce((a, d) => ({ in: a.in + d.in, out: a.out + d.out }), { in: 0, out: 0 }), [days]);

  if (isLoading || !look.ready) return <Skeleton className="h-80" />;
  return (
    <div className="space-y-8">
      <section>
        <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-title-s font-semibold">
            {view === 'level' ? 'רמת המלאי' : 'כניסות ויציאות'} ב-{HISTORY_DAYS} הימים האחרונים
          </h2>
          <div role="radiogroup" aria-label="תצוגה" className="inline-flex rounded-s border border-control p-0.5">
            {(
              [
                ['level', 'רמת מלאי'],
                ['flow', 'כניסות ויציאות'],
              ] as const
            ).map(([v, l]) => (
              <button
                key={v}
                role="radio"
                aria-checked={view === v}
                onClick={() => setView(v)}
                className={cx(
                  'h-8 rounded-[3px] px-3 text-[13px] font-medium transition-colors',
                  view === v ? 'bg-ink text-white' : 'text-ink-2 hover:text-ink',
                )}
              >
                {l}
              </button>
            ))}
          </div>
        </div>
        <div className="rounded-m border border-line px-3 pt-4 pb-1">
          {view === 'level' ? (
            <StepChart
              points={days.map((d) => ({ x: d.date, y: d.onHand / f }))}
              reference={num(item.reorder_point) / f}
              referenceLabel="נקודת הזמנה"
              unit={unitShort}
              height={220}
            />
          ) : (
            <FlowBars days={days.map((d) => ({ date: d.date, in: d.in / f, out: d.out / f }))} unit={unitShort} height={220} />
          )}
        </div>
        <p className="mt-2 flex flex-wrap gap-x-5 text-[13px] text-ink-2">
          {view === 'flow' ? (
            <>
              <span className="inline-flex items-center gap-1.5">
                <span className="size-2.5 rounded-[2px] bg-bag" aria-hidden />
                נכנס {fmtNum(Math.round(totals.in / f))} {unitShort}
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="size-2.5 rounded-[2px] bg-ink-2" aria-hidden />
                יצא {fmtNum(Math.round(totals.out / f))} {unitShort}
              </span>
            </>
          ) : (
            <span>היתרה בסוף כל יום, משוחזרת מהתנועות. הקו המקווקו הוא נקודת ההזמנה.</span>
          )}
        </p>
      </section>

      <section>
        <div className="mb-3 flex items-baseline justify-between">
          <h2 className="text-title-s font-semibold">תנועות</h2>
          <Link to={`/moves?item=${item.id}`} className="text-[13px] font-medium text-bag hover:underline">
            בספר התנועות
          </Link>
        </div>
        {rows.length === 0 ? (
          <EmptyState text={`אין תנועות ב-${HISTORY_DAYS} הימים האחרונים. קבלה ראשונה תופיע כאן.`} />
        ) : (
          <div className="overflow-x-auto">
            <table className="dt dense min-w-[640px]">
              <thead>
                <tr>
                  <th scope="col">תאריך</th>
                  <th scope="col">מסמך</th>
                  <th scope="col">פרטים</th>
                  <th scope="col" className="num">
                    שינוי
                  </th>
                  <th scope="col" className="num">
                    יתרה אחרי
                  </th>
                </tr>
              </thead>
              <tbody>
                {rows.slice(0, shown).map(({ move, delta, after }) => (
                  <tr key={move.id}>
                    <td className="tnum text-ink-2">
                      {fmtDay(move.occurred_at)} <span className="text-ink-3">{fmtTime(move.occurred_at)}</span>
                    </td>
                    <td>
                      <Link to={`/documents/${move.document_id}`} className="hover:text-bag hover:underline">
                        {DOC_KIND[move.document_kind as keyof typeof DOC_KIND]?.one}{' '}
                        <span className="ltr tnum">{move.document_number}</span>
                      </Link>
                    </td>
                    <td className="text-ink-2">
                      {move.reverses_move_id
                        ? 'תנועה הפוכה'
                        : move.reason_code
                          ? look.reason.get(move.reason_code)?.name_he
                          : (look.partner.get(docIndex.get(move.document_id)?.partner_id ?? '') ??
                            (delta > 0
                              ? look.location.get(move.location_from_id)?.name
                              : look.location.get(move.location_to_id)?.name))}
                    </td>
                    <td className={cx('num font-medium', delta > 0 ? 'text-bag' : 'text-ink')}>
                      <span dir="ltr">{fmtSigned(delta / f)}</span>
                    </td>
                    <td className="num text-ink-2">{fmtNum(Math.round((after / f) * 100) / 100)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {rows.length > shown && (
              <Button variant="quiet" size="s" className="mt-2" onClick={() => setShown((s) => s + 40)}>
                הצג עוד ({rows.length - shown})
              </Button>
            )}
          </div>
        )}
      </section>
    </div>
  );
}

/* ── Spec tab: the same record the site renders (02 §6.2) ───────────── */

function usePatchItem(item: ItemFull) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: Record<string, unknown>) =>
      unwrap(
        api.PATCH('/api/v1/items/{item_id}', {
          params: { path: { item_id: item.id } },
          body: { ...body, version: item.version } as never,
        }),
      ),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: qk.items });
      toast.success('השינויים נשמרו');
    },
    onError: (e) => {
      if (e instanceof ApiError && e.status === 409) qc.invalidateQueries({ queryKey: qk.item(item.id) });
      toast.error(e instanceof ApiError ? e.userMessage : 'השמירה נכשלה. בדוק את החיבור ונסה שוב.');
    },
  });
}

function SpecTab({ item }: { item: ItemFull }) {
  const categories = useCategories().data ?? [];
  const patch = usePatchItem(item);
  const initial = useMemo(
    () => ({
      name_he: item.name_he,
      name_en: item.name_en ?? '',
      category_id: item.category_id,
      barcode: item.barcode ?? '',
      size_w_cm: item.spec.size_w_cm ?? '',
      size_h_cm: item.spec.size_h_cm ?? '',
      micron: item.spec.micron ?? '',
      volume_l: item.spec.volume_l ?? '',
      material: item.spec.material ?? '',
      color: item.spec.color ?? '',
      color_hex: item.spec.color_hex ?? null,
      icon: item.spec.icon ?? null,
      recycled_pct: item.spec.recycled_pct ?? '',
    }),
    [item],
  );
  const [f, setF] = useState(initial);
  useEffect(() => setF(initial), [initial]);
  const dirty = JSON.stringify(f) !== JSON.stringify(initial);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF((x) => ({ ...x, [k]: e.target.value }));
  const nul = (v: string) => (v.trim() === '' ? null : v.trim());

  const save = () =>
    patch.mutate({
      name_he: f.name_he.trim(),
      name_en: nul(f.name_en),
      category_id: f.category_id,
      barcode: nul(f.barcode),
      spec: {
        ...item.spec,
        size_w_cm: nul(String(f.size_w_cm)),
        size_h_cm: nul(String(f.size_h_cm)),
        micron: nul(String(f.micron)),
        volume_l: nul(String(f.volume_l)),
        material: nul(f.material),
        color: nul(f.color),
        color_hex: f.color_hex,
        icon: f.icon,
        recycled_pct: nul(String(f.recycled_pct)),
      },
    });

  return (
    <div className="max-w-[760px]">
      {item.is_published && dirty && (
        <p role="status" className="mb-5 rounded-s border border-bag/30 bg-bag-tint px-4 py-3 text-[14px] text-bag">
          השינוי יופיע באתר ובמפרט ה-PDF אחרי שמירה.
        </p>
      )}
      <section aria-label="מראה המוצר" className="mb-6">
        <h3 className="mb-2 text-title-s font-semibold">מראה</h3>
        <ProductLookEditor
          value={{ icon: f.icon, color: f.color, color_hex: f.color_hex }}
          onChange={(v) => setF((x) => ({ ...x, ...v }))}
          size={{ size_w_cm: String(f.size_w_cm), size_h_cm: String(f.size_h_cm), micron: String(f.micron) }}
          categorySlug={categories.find((c) => c.id === f.category_id)?.slug}
          name={f.name_he}
        />
      </section>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="שם" htmlFor="s-name" className="sm:col-span-2">
          <Input id="s-name" value={f.name_he} onChange={set('name_he')} />
        </Field>
        <Field label="שם באנגלית" htmlFor="s-en">
          <Input id="s-en" dir="ltr" value={f.name_en} onChange={set('name_en')} />
        </Field>
        <Field label="קטגוריה" htmlFor="s-cat">
          <Select id="s-cat" value={f.category_id} onChange={set('category_id')}>
            {categories.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name_he}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="ברקוד" htmlFor="s-bc">
          <Input id="s-bc" numeric value={f.barcode} onChange={set('barcode')} />
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="רוחב" htmlFor="s-w">
            <Input id="s-w" numeric value={String(f.size_w_cm)} onChange={set('size_w_cm')} suffix="ס״מ" />
          </Field>
          <Field label="אורך" htmlFor="s-h">
            <Input id="s-h" numeric value={String(f.size_h_cm)} onChange={set('size_h_cm')} suffix="ס״מ" />
          </Field>
        </div>
        <Field label="עובי" htmlFor="s-mic">
          <Input id="s-mic" numeric value={String(f.micron)} onChange={set('micron')} suffix="מיקרון" />
        </Field>
        <Field label="נפח" htmlFor="s-vol">
          <Input id="s-vol" numeric value={String(f.volume_l)} onChange={set('volume_l')} suffix="ליטר" />
        </Field>
        <Field label="חומר" htmlFor="s-mat">
          <Input id="s-mat" dir="ltr" value={f.material} onChange={set('material')} placeholder="LDPE" className="text-end" />
        </Field>
        <Field label="צבע" htmlFor="s-col">
          <Input id="s-col" value={f.color} onChange={set('color')} />
        </Field>
        <Field label="תכולה ממוחזרת" htmlFor="s-rec">
          <Input id="s-rec" numeric value={String(f.recycled_pct)} onChange={set('recycled_pct')} suffix="%" />
        </Field>
      </div>
      <div className="mt-6 flex gap-2 border-t border-line pt-5">
        <Button variant="primary" disabled={!dirty} loading={patch.isPending} onClick={save}>
          שמור מפרט
        </Button>
        {dirty && (
          <Button variant="quiet" onClick={() => setF(initial)}>
            בטל שינויים
          </Button>
        )}
      </div>
    </div>
  );
}

/* ── Units: the hierarchy, a converter, and safe edits (02 §6.2) ────── */

function UnitsTab({ item }: { item: ItemFull }) {
  const qc = useQueryClient();
  const nodes = useMemo(() => [...item.units].sort((a, b) => num(a.factor_to_base) - num(b.factor_to_base)), [item.units]);
  const [qty, setQty] = useState('1');
  const [from, setFrom] = useState(item.display_uom_code);
  const [factors, setFactors] = useState<Record<string, string>>({});
  useEffect(() => setFactors(Object.fromEntries(item.units.map((u) => [u.uom_code, u.factor_to_parent ?? '']))), [item.units]);
  const dirty = item.units.some((u) => (u.factor_to_parent ?? '') !== (factors[u.uom_code] ?? ''));

  const put = useMutation({
    mutationFn: () =>
      unwrap(
        api.PUT('/api/v1/items/{item_id}/units', {
          params: { path: { item_id: item.id } },
          body: {
            version: item.version,
            units: item.units.map((u) => ({
              uom_code: u.uom_code,
              parent_uom_code: u.parent_uom_code,
              factor_to_parent: u.parent_uom_code ? factors[u.uom_code] : null,
              rounding: u.rounding,
            })),
          } as never,
        }),
      ),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: qk.items });
      toast.success('יחידות המידה עודכנו');
    },
    onError: (e) => toast.error(e instanceof ApiError ? e.userMessage : 'השמירה נכשלה.'),
  });

  const base = num(qty) * num(nodes.find((n) => n.uom_code === from)?.factor_to_base ?? 1);
  return (
    <div className="grid gap-10 lg:grid-cols-2">
      <section>
        <h2 className="mb-1 text-title-s font-semibold">מבנה היחידות</h2>
        <p className="mb-4 text-[13px] text-ink-2">כל יחידה מוגדרת לפי היחידה שמתחתיה. ההמרה ליחידת הבסיס מחושבת.</p>
        <ol className="divide-y divide-line rounded-m border border-line">
          {[...nodes].reverse().map((n) => (
            <li key={n.uom_code} className="flex flex-wrap items-center gap-3 px-4 py-3">
              <span className="w-20 font-medium">1 {unitName(n.uom_code, 1)}</span>
              {n.parent_uom_code ? (
                <>
                  <span className="text-ink-2">=</span>
                  <Input
                    numeric
                    aria-label={`כמה ${unitName(n.parent_uom_code)} ב${unitName(n.uom_code, 1)}`}
                    value={factors[n.uom_code] ?? ''}
                    onChange={(e) => setFactors((f) => ({ ...f, [n.uom_code]: e.target.value }))}
                    className="h-9 w-24"
                  />
                  <span className="text-ink-2">{unitName(n.parent_uom_code)}</span>
                  <span className="tnum ms-auto text-[13px] text-ink-3">
                    = {fmtNum(n.factor_to_base)} {unitName(item.base_uom_code, num(n.factor_to_base), true)}
                  </span>
                </>
              ) : (
                <span className="text-[13px] text-ink-2">יחידת הבסיס: הלדג׳ר שומר כמויות ביחידה הזו</span>
              )}
              {n.uom_code === item.display_uom_code && <Chip tone="bag">יחידת תצוגה</Chip>}
            </li>
          ))}
        </ol>
        {dirty && (
          <div className="mt-4 space-y-3">
            <p className="rounded-s bg-signal-tint px-3 py-2 text-[13.5px] text-signal">
              ישפיע על מסמכים חדשים בלבד. תנועות שכבר נרשמו ימשיכו להציג את הכמות כפי שהייתה ביום הרישום.
            </p>
            <Button variant="primary" loading={put.isPending} onClick={() => put.mutate()}>
              שמור יחידות מידה
            </Button>
          </div>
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

/* ── Reorder point: manual, with the computed suggestion shown with its formula ── */

function ReorderTab({ item }: { item: ItemFull }) {
  const patch = usePatchItem(item);
  const moves = useRecentMoves(30, item.id).data;
  const look = useLookups();
  const f = unitFactor(item);
  const unit = item.display_uom_code;
  const [rp, setRp] = useState('');
  const [ss, setSs] = useState('');
  const [lt, setLt] = useState('');
  useEffect(() => {
    setRp(String(Math.round((num(item.reorder_point) / f) * 100) / 100));
    setSs(String(Math.round((num(item.safety_stock) / f) * 100) / 100));
    setLt(String(item.lead_time_days));
  }, [item, f]);

  const daily = useMemo(() => {
    if (!moves || !look.ready) return null;
    const shipped = moves
      .filter((m) => m.document_kind === 'shipment')
      .reduce((s, m) => s + (look.internal.has(m.location_from_id) ? num(m.qty_base) : -num(m.qty_base)), 0);
    return shipped / 30 / f;
  }, [moves, look, f]);
  const suggested = daily !== null ? Math.ceil(daily * num(lt) + num(ss)) : null;

  return (
    <div className="grid max-w-[980px] gap-10 lg:grid-cols-[1fr_380px]">
      <div className="grid gap-4 sm:grid-cols-3">
        <Field label="נקודת הזמנה" htmlFor="r-rp" hint="מתחת לזה המוצר מופיע ב„דורש טיפול”">
          <Input id="r-rp" numeric value={rp} onChange={(e) => setRp(e.target.value)} suffix={unitName(unit, 2, true)} />
        </Field>
        <Field label="מלאי ביטחון" htmlFor="r-ss">
          <Input id="r-ss" numeric value={ss} onChange={(e) => setSs(e.target.value)} suffix={unitName(unit, 2, true)} />
        </Field>
        <Field label="זמן אספקה מהספק" htmlFor="r-lt">
          <Input id="r-lt" numeric value={lt} onChange={(e) => setLt(e.target.value)} suffix="ימים" />
        </Field>
        <div className="sm:col-span-3">
          <Button
            variant="primary"
            loading={patch.isPending}
            onClick={() =>
              patch.mutate({
                reorder_point: String(num(rp) * f),
                safety_stock: String(num(ss) * f),
                lead_time_days: Math.round(num(lt)),
              })
            }
          >
            שמור נקודת הזמנה
          </Button>
        </div>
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
            {num(lt) === 0 && (
              <p className="mt-3 text-[13px] text-signal">הזן זמן אספקה כדי שההצעה תהיה שימושית.</p>
            )}
            <Button size="s" className="mt-4" disabled={!suggested} onClick={() => setRp(String(suggested))}>
              השתמש בערך המוצע
            </Button>
          </>
        )}
      </aside>
    </div>
  );
}

/* ── Site: publish toggle; one record serves the site and the app ───── */

function SiteTab({ item }: { item: ItemFull }) {
  const qc = useQueryClient();
  const toggle = useMutation({
    mutationFn: (on: boolean) =>
      unwrap(
        on
          ? api.POST('/api/v1/items/{item_id}/publish', { params: { path: { item_id: item.id } } })
          : api.POST('/api/v1/items/{item_id}/unpublish', { params: { path: { item_id: item.id } } }),
      ),
    onSuccess: (_d, on) => {
      qc.invalidateQueries({ queryKey: qk.items });
      toast.success(on ? 'המוצר פורסם באתר' : 'המוצר הוסר מהאתר');
    },
    onError: (e) => toast.error(e instanceof ApiError ? e.userMessage : 'הפעולה נכשלה.'),
  });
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
      <a
        href="#"
        onClick={(e) => e.preventDefault()}
        aria-disabled
        className="inline-flex items-center gap-1.5 text-[14px] text-ink-3"
        title="דף המוצר הציבורי יעלה עם אתר הנחיתה"
      >
        <ExternalLink className="size-4" />
        תצוגה מקדימה באתר (עם עליית אתר הנחיתה)
      </a>
    </div>
  );
}

/* ── History: field-level audit (who / when / what) ─────────────────── */

function HistoryTab({ item }: { item: ItemFull }) {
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

function Diff({ field, from, to }: { field: string; from: unknown; to: unknown }): ReactNode {
  const show = (v: unknown) =>
    v === null || v === undefined
      ? '—'
      : typeof v === 'boolean'
        ? v
          ? 'כן'
          : 'לא'
        : typeof v === 'object'
          ? Object.entries(v as object)
              .filter(([, x]) => x !== null && !(Array.isArray(x) && !x.length))
              .map(([k, x]) => `${k}: ${String(x)}`)
              .join(', ')
          : /^\d{4}-\d\d-\d\dT/.test(String(v))
            ? fmtDateTime(String(v))
            : String(v);
  return (
    <>
      <dt className="text-ink-2">{FIELD_LABEL[field] ?? field}</dt>
      <dd className="min-w-0 break-words">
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

/* ── Desktop side card: the facts that otherwise sit behind tabs (xl+) ── */

function ItemFacts({ item, categoryName, onTab }: { item: ItemFull; categoryName?: string; onTab: (t: string) => void }) {
  const moves = useRecentMoves(HISTORY_DAYS, item.id).data;
  const f = unitFactor(item);
  const unit = item.display_uom_code;
  const lastOf = (kind: string) =>
    moves?.filter((m) => m.document_kind === kind && !m.reverses_move_id).sort((a, b) => b.occurred_at.localeCompare(a.occurred_at))[0];
  const lastIn = lastOf('receipt');
  const lastOut = lastOf('shipment');
  const chain = [...item.units].sort((a, b) => num(b.factor_to_base) - num(a.factor_to_base));

  const row = (k: string, v: ReactNode) => (
    <>
      <dt className="text-ink-2">{k}</dt>
      <dd className="min-w-0 text-ink">{v}</dd>
    </>
  );
  return (
    <aside aria-label="כרטיס המוצר" className="hidden xl:block">
      <div className="sticky top-20 divide-y divide-line rounded-m border border-line">
        <section className="p-5">
          <h2 className="mb-3 text-[13px] font-medium text-ink-2">כרטיס</h2>
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-[13.5px]">
            {row('קטגוריה', categoryName ?? '—')}
            {row('מק״ט', <span className="ltr tnum">{item.sku}</span>)}
            {row('ברקוד', item.barcode ? <span className="ltr tnum">{item.barcode}</span> : '—')}
            {row('קבלה אחרונה', lastIn ? <Link to={`/documents/${lastIn.document_id}`} className="tnum hover:text-bag hover:underline">{fmtDate(lastIn.occurred_at)}</Link> : '—')}
            {row('משלוח אחרון', lastOut ? <Link to={`/documents/${lastOut.document_id}`} className="tnum hover:text-bag hover:underline">{fmtDate(lastOut.occurred_at)}</Link> : '—')}
            {row('באתר', item.is_published ? <Stamp>מפורסם</Stamp> : 'לא מפורסם')}
          </dl>
        </section>
        {chain.length > 1 && (
          <section className="p-5">
            <div className="mb-3 flex items-baseline justify-between">
              <h2 className="text-[13px] font-medium text-ink-2">יחידות</h2>
              <button className="text-[12.5px] font-medium text-bag hover:underline" onClick={() => onTab('units')}>
                מחשבון
              </button>
            </div>
            <ul className="space-y-1.5 text-[13.5px]">
              {chain
                .filter((u) => u.parent_uom_code)
                .map((u) => (
                  <li key={u.uom_code} className="flex items-baseline justify-between gap-3">
                    <span>
                      1 {unitName(u.uom_code, 1)} = <span className="tnum">{fmtNum(u.factor_to_parent ?? 0)}</span>{' '}
                      {unitName(u.parent_uom_code!, num(u.factor_to_parent))}
                    </span>
                    <span className="tnum text-[12.5px] text-ink-3">
                      {fmtNum(u.factor_to_base)} {unitName(item.base_uom_code, 2, true)}
                    </span>
                  </li>
                ))}
            </ul>
          </section>
        )}
        <section className="p-5">
          <div className="mb-3 flex items-baseline justify-between">
            <h2 className="text-[13px] font-medium text-ink-2">הזמנה מספק</h2>
            <button className="text-[12.5px] font-medium text-bag hover:underline" onClick={() => onTab('reorder')}>
              עריכה
            </button>
          </div>
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-[13.5px]">
            {row('נקודת הזמנה', <span className="tnum">{fmtNum(Math.round((num(item.reorder_point) / f) * 10) / 10)} {unitName(unit, 2, true)}</span>)}
            {row('מלאי ביטחון', <span className="tnum">{fmtNum(Math.round((num(item.safety_stock) / f) * 10) / 10)} {unitName(unit, 2, true)}</span>)}
            {row('זמן אספקה', <span className="tnum">{item.lead_time_days} ימים</span>)}
          </dl>
        </section>
      </div>
    </aside>
  );
}
