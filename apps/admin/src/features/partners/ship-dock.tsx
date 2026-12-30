import { UnitFactorsButton } from '@/features/unit-factors';
import { useMutation, useQueries } from '@tanstack/react-query';
import { Check, ChevronLeft, Minus, Plus, RotateCcw, Search, X } from 'lucide-react';
import { useCallback, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { Link } from 'react-router';
import { toast } from 'sonner';
import { api, ApiError, unwrap, type Customer, type Doc, type Item, type ItemFull } from '@/api/client';
import { qk, useAllItems, useCustomers, useInvalidateStock, useShape } from '@/api/hooks';
import { BidiText } from '@/components/bidi';
import { Drawer } from '@/components/overlay';
import { Button, IconButton, Input, Kbd, Skeleton, Textarea } from '@/components/ui';
import { useDocDetail } from '@/features/documents/shared';
import { cx } from '@/lib/cx';
import { fmtQty, fmtQtyIn, num, unitLadder, unitName } from '@/lib/format';
import { useHotkeys } from '@/lib/forms';
import { CUSTOMER_KIND, PAYMENT_TERMS } from '@/lib/labels';
import { usePartnerActivity, usePartnerDocs } from './data';
import { KindGlyph, rhythmOf, type Rhythm } from './rhythm';
import {
  addLine,
  cleanQty,
  clearDraft,
  emptyHead,
  findItems,
  linesFromDoc,
  outlook,
  readDraft,
  removeLine,
  setLine,
  shipmentBody,
  shortName,
  stepQty,
  totalsText,
  writeDraft,
  type Outlook,
  type ShipHead,
  type ShipLine,
} from './ship-logic';
import { dueOf, dueRank, dueText, fmtAgo } from './stats';
import '@/features/documents/documents.css';

const primaryContact = (c: Customer) => c.contacts.find((x) => x.is_primary) ?? c.contacts[0];

/**
 * Quick shipment from the customers list (and a customer's page): pick the customer (or come in
 * with one), tap what they usually take, adjust, post. Lines are kept in this browser per customer
 * until posted, so closing the panel loses nothing. The full document editor stays the place for
 * everything else (notes per line, copying, approval flows mid-way).
 */
export function ShipDock({
  open,
  customerId,
  onOpenChange,
  onPosted,
}: {
  open: boolean;
  /** Start with this customer; null opens on "למי שולחים?". */
  customerId: string | null;
  onOpenChange: (open: boolean) => void;
  onPosted?: (customerId: string, doc: Doc) => void;
}) {
  const customers = useCustomers().data;
  const items = useAllItems().data;
  const rules = useShape().data?.rules;
  const allowNegative = rules?.allow_negative_stock ?? false;
  const needsApproval = rules?.require_approval_before_post ?? false;
  const invalidateStock = useInvalidateStock();
  const activity = usePartnerActivity('customer');

  const [cid, setCid] = useState<string | null>(null);
  const [lines, setLines] = useState<ShipLine[]>([]);
  const [head, setHead] = useState<ShipHead>(() => emptyHead());
  const [posted, setPosted] = useState<Doc | null>(null);
  const [flash, setFlash] = useState<string | null>(null);
  /** A draft the server already holds after a failed post: the retry updates it instead of creating another. */
  const saved = useRef<{ id: string; version: number } | null>(null);
  const finderRef = useRef<HTMLInputElement>(null);
  const pickRef = useRef<HTMLInputElement>(null);
  const [findOpen, setFindOpen] = useState(false);

  // Only state setters and refs inside, so it is stable and the effect below reruns on (open, customerId) alone.
  const choose = useCallback((id: string | null) => {
    setCid(id);
    const d = id ? readDraft(id) : null;
    setLines(d?.lines ?? []);
    setHead(d?.head ? { ...emptyHead(), ...d.head } : emptyHead());
    setPosted(null);
    saved.current = null;
    requestAnimationFrame(() => (id ? finderRef : pickRef).current?.focus());
  }, []);

  // Every opening starts from the customer it was opened for (and that customer's kept draft).
  useEffect(() => {
    if (open) choose(customerId);
  }, [open, customerId, choose]);

  useEffect(() => {
    if (cid && !posted) writeDraft(cid, { lines, head });
  }, [cid, lines, head, posted]);

  const customer = customers?.find((c) => c.id === cid) ?? null;
  const itemById = useMemo(() => new Map((items ?? []).map((i) => [i.id, i] as const)), [items]);

  // Unit trees of the items on the shipment (same cache entries as the editor's useItem).
  const fulls = useQueries({
    queries: lines.map((l) => ({
      queryKey: qk.item(l.item_id),
      queryFn: () => unwrap(api.GET('/api/v1/items/{item_id}', { params: { path: { item_id: l.item_id } } })) as Promise<ItemFull>,
    })),
  });
  const fullById = new Map(fulls.map((q, i) => [lines[i]!.item_id, q.data] as const));

  const outlooks = new Map<string, Outlook | null>(
    lines.map((l) => {
      const it = itemById.get(l.item_id);
      const unit = fullById.get(l.item_id)?.units.find((u) => u.uom_code === l.uom_code);
      if (!it || !unit) return [l.item_id, null];
      return [l.item_id, outlook(num(it.stat.on_hand), num(l.qty) * num(unit.factor_to_base), num(it.reorder_point))];
    }),
  );
  const shortCount = [...outlooks.values()].filter((o) => o?.tone === 'short').length;
  const valid = lines.filter((l) => num(l.qty) > 0);
  const blocked = !valid.length || (!allowNegative && shortCount > 0);

  const add = (l: ShipLine) => {
    setLines((ls) => addLine(ls, l));
    setFlash(l.item_id);
  };

  const post = useMutation({
    mutationFn: async () => {
      const body = shipmentBody(cid!, head, valid);
      const s = saved.current;
      const draft = (
        s
          ? await unwrap(
              api.PATCH('/api/v1/documents/{document_id}', {
                params: { path: { document_id: s.id } },
                body: {
                  version: s.version,
                  partner_id: body.customer_id,
                  external_ref: body.external_ref,
                  notes: body.notes,
                  ...(body.occurred_at ? { occurred_at: body.occurred_at } : {}),
                  lines: body.lines,
                } as never,
              }),
            )
          : await unwrap(api.POST('/api/v1/shipments', { body: body as never }))
      ) as Doc;
      saved.current = { id: draft.id, version: draft.version };
      const path = { params: { path: { document_id: draft.id } }, body: { version: draft.version } };
      return (await unwrap(
        needsApproval ? api.POST('/api/v1/documents/{document_id}/approve', path) : api.POST('/api/v1/documents/{document_id}/post', path),
      )) as Doc;
    },
    onSuccess: async (d) => {
      clearDraft(cid!);
      saved.current = null;
      setPosted(d);
      onPosted?.(cid!, d);
      await invalidateStock();
    },
    onError: (e) => {
      const draftNote = saved.current ? ' הטיוטה נשמרה; אפשר לתקן ולנסות שוב.' : '';
      if (e instanceof ApiError) {
        if (e.code === 'stock.negative') {
          const p = e.problem as unknown as { item_id?: string };
          const it = p.item_id ? itemById.get(p.item_id) : undefined;
          toast.error(`${it ? shortName(it.name_he) : 'אחד המוצרים'}: אין מספיק מלאי. היתרה השתנתה בינתיים או שהכמות גדולה מהמלאי.${draftNote}`);
          return;
        }
        if (e.code === 'version.conflict') saved.current = null;
        toast.error(`${e.problem?.errors?.length ? e.problem.errors.map((x) => x.message_he).join('. ') : e.userMessage}${draftNote}`);
        return;
      }
      toast.error(`אין חיבור לשרת. המשלוח לא נרשם; נסה שוב.${draftNote}`);
    },
  });

  const submit = () => {
    if (!cid || blocked || post.isPending || posted) return;
    post.mutate();
  };
  useHotkeys({ 'mod+enter': submit }, { enabled: open && Boolean(cid) && !posted });

  const verb = needsApproval ? 'אשר משלוח' : 'רשום משלוח';
  const step = !cid ? 'pick' : posted ? 'done' : 'build';

  return (
    <Drawer
      open={open}
      onOpenChange={onOpenChange}
      width={600}
      onOpenAutoFocus={(e) => {
        e.preventDefault();
        (customerId ? finderRef : pickRef).current?.focus();
      }}
      onEscapeKeyDown={(e) => {
        if (findOpen) {
          e.preventDefault();
          setFindOpen(false);
        }
      }}
      title={step === 'pick' ? 'למי שולחים?' : step === 'done' ? `משלוח ${posted?.display_number ?? ''}` : (customer?.name ?? 'משלוח חדש')}
      subtitle={
        step === 'build' && customer ? (
          <CustomerLine customer={customer} onChange={() => choose(null)} />
        ) : step === 'done' && customer ? (
          customer.name
        ) : (
          'משלוח חדש'
        )
      }
      footer={
        step === 'build' ? (
          <>
            <div className="min-w-0 text-[13.5px] leading-snug text-ink-2" aria-live="polite">
              {valid.length ? (
                <>
                  <strong className="font-semibold text-ink">{valid.length === 1 ? 'מוצר אחד' : `${valid.length} מוצרים`}</strong>, {totalsText(valid)}
                </>
              ) : (
                'עוד לא נבחרו מוצרים'
              )}
              <div className={shortCount && !allowNegative ? 'text-danger' : 'text-ink-3'}>
                {shortCount && !allowNegative
                  ? `${shortCount === 1 ? 'בשורה אחת' : `ב-${shortCount} שורות`} אין מספיק מלאי`
                  : lines.length
                    ? 'השורות נשמרות בדפדפן עד שתרשום'
                    : ''}
              </div>
            </div>
            <Button variant="primary" className="ms-auto" loading={post.isPending} disabled={blocked} onClick={submit} title="Ctrl+Enter">
              {verb}
              <span className="ltr hidden gap-1 sm:inline-flex" aria-hidden>
                <Kbd>Ctrl</Kbd>
                <Kbd>Enter</Kbd>
              </span>
            </Button>
          </>
        ) : undefined
      }
    >
      {step === 'pick' && (
        <CustomerPicker inputRef={pickRef} customers={customers} dates={activity.dates} onPick={(c) => choose(c.id)} />
      )}
      {step === 'build' && customer && (
        <div className="grid gap-7">
          <Usual customerId={customer.id} lines={lines} itemById={itemById} onAdd={add} onRemove={(id) => setLines((ls) => removeLine(ls, id))} onAddAll={(ls) => {
            setLines((cur) => ls.reduce((acc, l) => (acc.some((x) => x.item_id === l.item_id) ? acc : [...acc, l]), cur));
            toast.success('השורות מהמשלוח הקודם נוספו. אפשר לשנות כמויות.');
          }} />
          <section aria-labelledby="ship-lines-t">
            <div className="mb-2.5 flex items-baseline gap-2">
              <h3 id="ship-lines-t" className="text-[15px] font-semibold">
                מוצרים במשלוח
              </h3>
              {lines.length > 0 && <span className="text-[13px] text-ink-3">{lines.length === 1 ? 'שורה אחת' : `${lines.length} שורות`}</span>}
            </div>
            <Finder
              inputRef={finderRef}
              items={items}
              open={findOpen}
              onOpenChange={setFindOpen}
              onPick={(it) => add({ item_id: it.id, qty: '1', uom_code: it.display_uom_code })}
            />
            {lines.length ? (
              <ul className="mt-2.5 grid gap-2" aria-label="שורות המשלוח">
                {lines.map((l) => (
                  <LineCard
                    key={l.item_id}
                    line={l}
                    item={itemById.get(l.item_id)}
                    full={fullById.get(l.item_id)}
                    out={outlooks.get(l.item_id) ?? null}
                    allowNegative={allowNegative}
                    flash={flash === l.item_id}
                    onChange={(p) => setLines((ls) => setLine(ls, l.item_id, p))}
                    onRemove={() => {
                      setLines((ls) => removeLine(ls, l.item_id));
                      finderRef.current?.focus();
                    }}
                  />
                ))}
              </ul>
            ) : (
              <p className="mt-2.5 rounded-m border border-dashed border-line-strong px-4 py-5 text-center text-[14px] text-ink-2">
                המשלוח ריק. בחר מהמוצרים הרגילים, או חפש מוצר או סרוק ברקוד.
              </p>
            )}
          </section>
          <Details head={head} onChange={(p) => setHead((h) => ({ ...h, ...p }))} />
        </div>
      )}
      {step === 'done' && posted && customer && (
        <Posted
          doc={posted}
          approvedOnly={needsApproval}
          itemById={itemById}
          onAnother={() => choose(null)}
          onClose={() => onOpenChange(false)}
        />
      )}
    </Drawer>
  );
}

/* ── pieces ───────────────────────────────────────────────────────────── */

function CustomerLine({ customer, onChange }: { customer: Customer; onChange: () => void }) {
  const contact = primaryContact(customer);
  return (
    <span className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 text-[13.5px]">
      <span>
        {CUSTOMER_KIND[customer.kind]}
        {customer.payment_terms ? `, ${PAYMENT_TERMS[customer.payment_terms]}` : ''}
      </span>
      {contact && (
        <span className="inline-flex gap-1.5">
          {contact.name}
          {contact.phone && <span className="ltr tnum text-ink-3">{contact.phone}</span>}
        </span>
      )}
      <button type="button" onClick={onChange} className="font-medium text-bag underline underline-offset-2 hover:text-bag-hover">
        החלף לקוח
      </button>
    </span>
  );
}

function CustomerPicker({
  customers,
  dates,
  onPick,
  inputRef,
}: {
  customers: Customer[] | undefined;
  dates: ReadonlyMap<string, string[]>;
  onPick: (c: Customer) => void;
  inputRef: React.RefObject<HTMLInputElement | null>;
}) {
  const [q, setQ] = useState('');
  const [sel, setSel] = useState(0);
  const listId = useId();
  const list = useMemo(() => {
    const t = q.trim();
    return (customers ?? [])
      .filter((c) => c.is_active && (!t || c.name.includes(t) || c.contacts.some((x) => x.name.includes(t) || (x.phone ?? '').includes(t))))
      .map((c) => ({ c, r: rhythmOf(dates.get(c.id)) }))
      .sort((a, b) => {
        const da = a.r.cad && dueOf(a.r.cad) ? dueRank(a.r.cad) : Infinity;
        const db = b.r.cad && dueOf(b.r.cad) ? dueRank(b.r.cad) : Infinity;
        return da - db || a.c.name.localeCompare(b.c.name, 'he');
      });
  }, [customers, dates, q]);
  const i = Math.min(sel, Math.max(0, list.length - 1));
  const onKey = (e: ReactKeyboardEvent) => {
    if (e.key === 'ArrowDown') (e.preventDefault(), setSel(Math.min(list.length - 1, i + 1)));
    if (e.key === 'ArrowUp') (e.preventDefault(), setSel(Math.max(0, i - 1)));
    if (e.key === 'Enter' && list[i]) (e.preventDefault(), onPick(list[i].c));
  };
  if (!customers) return <Skeleton className="h-48" />;
  return (
    <div className="grid gap-3">
      <div className="relative">
        <Search className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-ink-3" aria-hidden />
        <Input
          ref={inputRef}
          value={q}
          onChange={(e) => (setQ(e.target.value), setSel(0))}
          onKeyDown={onKey}
          placeholder="שם הלקוח, איש קשר או טלפון"
          aria-label="חיפוש לקוח"
          role="combobox"
          aria-expanded
          aria-controls={listId}
          aria-activedescendant={list[i] ? `${listId}-${list[i].c.id}` : undefined}
          className="ps-9"
        />
      </div>
      <ul id={listId} role="listbox" aria-label="לקוחות" className="grid gap-1.5">
        {list.map(({ c, r }, n) => (
          <PickRow key={c.id} id={`${listId}-${c.id}`} customer={c} rhythm={r} active={n === i} onPick={() => onPick(c)} />
        ))}
        {!list.length && <li className="py-6 text-center text-[14px] text-ink-2">אין לקוח פעיל בשם „{q}”.</li>}
      </ul>
      <p className="text-[13px] text-ink-3 max-sm:hidden">
        מי שצפוי להזמין מופיע ראשון. <Kbd>↑</Kbd> <Kbd>↓</Kbd> ו-<Kbd>Enter</Kbd> לבחירה.
      </p>
    </div>
  );
}

function PickRow({ id, customer, rhythm, active, onPick }: { id: string; customer: Customer; rhythm: Rhythm; active: boolean; onPick: () => void }) {
  const due = dueOf(rhythm.cad);
  return (
    <li
      id={id}
      role="option"
      aria-selected={active}
      onClick={onPick}
      className={cx(
        'grid cursor-pointer grid-cols-[auto_1fr_auto] items-center gap-3 rounded-m border px-3 py-2.5 transition-colors',
        active ? 'border-bag bg-bag-tint/50' : 'border-line hover:border-line-strong',
      )}
    >
      <KindGlyph kind={customer.kind} />
      <span className="min-w-0">
        <span className="block font-semibold">{customer.name}</span>
        <span className="text-[13px] text-ink-2">{rhythm.lastAt ? `משלוח אחרון ${fmtAgo(rhythm.lastAt)}` : 'עוד לא נשלחה סחורה'}</span>
      </span>
      {due && rhythm.cad && rhythm.lastAt && (
        <span className={cx('text-end text-[12.5px] font-medium', due === 'soon' ? 'text-bag' : 'text-signal')}>{dueText(rhythm.cad, rhythm.lastAt)}</span>
      )}
    </li>
  );
}

/** What the customer took last time: tap to add at last time's quantity, tap again to take it off. */
function Usual({
  customerId,
  lines,
  itemById,
  onAdd,
  onRemove,
  onAddAll,
}: {
  customerId: string;
  lines: ShipLine[];
  itemById: ReadonlyMap<string, Item>;
  onAdd: (l: ShipLine) => void;
  onRemove: (itemId: string) => void;
  onAddAll: (lines: ShipLine[]) => void;
}) {
  const docs = usePartnerDocs(customerId);
  const last = docs.data?.find((d) => d.kind === 'shipment' && d.status === 'posted');
  const detail = useDocDetail(last?.id);
  const usual = useMemo(
    () => (detail.data ? linesFromDoc(detail.data).filter((l) => itemById.get(l.item_id)?.is_active) : []),
    [detail.data, itemById],
  );
  if (docs.isLoading || (last && detail.isLoading)) return <Skeleton className="h-28" />;
  if (!last || !usual.length)
    return (
      <section>
        <h3 className="text-[15px] font-semibold">משלוח ראשון ללקוח</h3>
        <p className="mt-1 text-[14px] text-ink-2">אין עדיין משלוחים קודמים. חפש מוצר או סרוק ברקוד כדי להתחיל.</p>
      </section>
    );
  const missing = usual.filter((u) => !lines.some((l) => l.item_id === u.item_id));
  return (
    <section aria-labelledby="ship-usual-t">
      <div className="mb-2.5 flex flex-wrap items-center gap-x-3 gap-y-1.5">
        <h3 id="ship-usual-t" className="text-[15px] font-semibold">
          מה שהם לוקחים בדרך כלל
        </h3>
        <span className="text-[13px] text-ink-3">
          מהמשלוח <BidiText text={last.display_number ?? ''} />, {fmtAgo(last.occurred_at)}
        </span>
        <Button size="s" className="ms-auto" icon={<RotateCcw className="size-4" />} disabled={!missing.length} onClick={() => onAddAll(missing)}>
          כמו המשלוח הקודם
        </Button>
      </div>
      <ul aria-labelledby="ship-usual-t" className="grid grid-cols-[repeat(auto-fill,minmax(160px,1fr))] gap-2">
        {usual.map((u) => {
          const it = itemById.get(u.item_id)!;
          const on = lines.find((l) => l.item_id === u.item_id);
          const spec = it.name_he.split(',').slice(1).join(',').trim();
          return (
            <li key={u.item_id}>
              <button
                type="button"
                aria-pressed={Boolean(on)}
                onClick={() => (on ? onRemove(u.item_id) : onAdd(u))}
                className={cx(
                  'relative grid h-full w-full gap-0.5 rounded-m border px-3 py-2.5 text-start transition-colors',
                  on ? 'border-bag bg-bag-tint' : 'border-dashed border-line-strong hover:border-solid hover:border-bag',
                )}
              >
                {on ? (
                  <Check className="absolute end-2 top-2 size-4 text-bag" aria-hidden />
                ) : (
                  <Plus className="absolute end-2 top-2 size-4 text-bag" aria-hidden />
                )}
                <span className="pe-5 text-[13.5px] leading-snug font-medium">
                  <BidiText text={shortName(it.name_he)} />
                  {spec && <span className="font-normal text-ink-3">, {spec}</span>}
                </span>
                <span className={cx('text-[12.5px]', on ? 'font-medium text-bag' : 'text-ink-3')}>
                  {on ? `במשלוח: ${fmtQty(on.qty, on.uom_code)}` : `בפעם הקודמת: ${fmtQty(u.qty, u.uom_code)}`}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** Product search inside the panel: name, SKU, spec words, or a scanned barcode + Enter. */
function Finder({
  items,
  onPick,
  inputRef,
  open,
  onOpenChange,
}: {
  items: Item[] | undefined;
  onPick: (it: Item) => void;
  inputRef: React.RefObject<HTMLInputElement | null>;
  open: boolean;
  onOpenChange: (o: boolean) => void;
}) {
  const [q, setQ] = useState('');
  const [sel, setSel] = useState(0);
  const listId = useId();
  const hits = useMemo(() => findItems(items ?? [], q), [items, q]);
  const shown = open && q.trim().length > 0;
  const i = Math.min(sel, Math.max(0, hits.length - 1));
  const pick = (it: Item) => {
    onPick(it);
    setQ('');
    onOpenChange(false);
    inputRef.current?.focus();
  };
  return (
    <div className="relative">
      <Search className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-ink-3" aria-hidden />
      <Input
        ref={inputRef}
        value={q}
        onChange={(e) => (setQ(e.target.value), setSel(0), onOpenChange(true))}
        onFocus={() => q && onOpenChange(true)}
        onBlur={() => setTimeout(() => onOpenChange(false), 120)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') (e.preventDefault(), onOpenChange(true), setSel(Math.min(hits.length - 1, i + 1)));
          if (e.key === 'ArrowUp') (e.preventDefault(), setSel(Math.max(0, i - 1)));
          if (e.key === 'Enter' && shown && hits[i]) (e.preventDefault(), pick(hits[i]));
        }}
        placeholder="הוסף מוצר: שם, מק״ט או ברקוד"
        aria-label="הוסף מוצר למשלוח"
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={shown}
        aria-controls={listId}
        aria-activedescendant={shown && hits[i] ? `${listId}-${hits[i].id}` : undefined}
        className="h-11 ps-9 text-[15px]"
      />
      {shown && (
        <ul
          id={listId}
          role="listbox"
          aria-label="מוצרים"
          className="absolute inset-x-0 top-[calc(100%+4px)] z-10 max-h-72 overflow-y-auto rounded-m border border-line bg-paper p-1 shadow-float"
        >
          {hits.map((it, n) => {
            const none = num(it.stat.on_hand) <= 0;
            return (
              <li
                key={it.id}
                id={`${listId}-${it.id}`}
                role="option"
                aria-selected={n === i}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => pick(it)}
                className={cx('flex cursor-pointer items-baseline gap-3 rounded-s px-2.5 py-2', n === i && 'bg-mist')}
              >
                <span className="min-w-0 flex-1">
                  <span className="block text-[14px]">
                    <BidiText text={it.name_he} />
                  </span>
                  <span className="ltr block text-[12px] text-ink-3">{it.sku}</span>
                </span>
                <span className={cx('shrink-0 text-[12.5px]', none ? 'text-danger' : 'text-ink-2')}>
                  {none ? 'אזל מהמלאי' : `במלאי ${fmtQty(Math.round(num(it.stat.on_hand_display) * 100) / 100, it.stat.display_uom_code)}`}
                </span>
              </li>
            );
          })}
          {!hits.length && <li className="px-2.5 py-2 text-[14px] text-ink-2">לא נמצא מוצר. נסה מק״ט, מידה („75x90”) או ברקוד.</li>}
        </ul>
      )}
    </div>
  );
}

function LineCard({
  line,
  item,
  full,
  out,
  allowNegative,
  flash,
  onChange,
  onRemove,
}: {
  line: ShipLine;
  item: Item | undefined;
  full: ItemFull | undefined;
  out: Outlook | null;
  allowNegative: boolean;
  flash: boolean;
  onChange: (p: Partial<ShipLine>) => void;
  onRemove: () => void;
}) {
  const units = full ? unitLadder(full.units).reverse() : [];
  const name = item?.name_he ?? 'מוצר';
  const onHand = num(item?.stat.on_hand);
  const unitsFull = full?.units ?? [];
  const inUnit = (base: number) => fmtQtyIn(base, unitsFull, line.uom_code);
  const ship = out ? onHand - out.afterBase : 0;
  const max = Math.max(onHand, ship, 1);
  const keep = Math.max(0, out?.afterBase ?? onHand);
  const reorder = num(item?.reorder_point);

  return (
    <li
      className={cx(
        'grid grid-cols-[1fr_auto] gap-x-3 gap-y-2.5 rounded-m border px-3.5 py-3',
        out?.tone === 'short' && !allowNegative ? 'border-danger/50' : 'border-line',
        flash && 'doc-line-flash',
      )}
      data-line={line.item_id}
    >
      <div className="min-w-0">
        <span className="block text-[14.5px] leading-snug font-medium">
          <BidiText text={name} />
        </span>
        <span className="ltr text-[12px] text-ink-3">{item?.sku}</span>
      </div>
      <IconButton size="s" label={`הסר את ${shortName(name)}`} onClick={onRemove} className="-me-1 -mt-1">
        <X className="size-4" />
      </IconButton>
      <div className="col-span-2 flex flex-wrap items-center gap-2">
        <div className="inline-flex h-9 items-center rounded-m border border-control">
          <button
            type="button"
            aria-label="הוסף אחד"
            onClick={() => onChange({ qty: stepQty(line.qty, 1) })}
            className="grid h-full w-9 place-items-center text-ink-2 hover:bg-mist hover:text-ink"
          >
            <Plus className="size-4" />
          </button>
          <input
            value={line.qty}
            inputMode="decimal"
            aria-label={`כמות של ${shortName(name)}`}
            onChange={(e) => onChange({ qty: cleanQty(e.target.value) })}
            onBlur={() => !(num(line.qty) > 0) && onChange({ qty: '1' })}
            onKeyDown={(e) => {
              if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
                e.preventDefault();
                onChange({ qty: stepQty(line.qty, e.key === 'ArrowUp' ? 1 : -1) });
              }
            }}
            className="tnum h-full w-14 border-x border-line bg-transparent text-center font-semibold outline-none focus-visible:ring-2 focus-visible:ring-focus"
          />
          <button
            type="button"
            aria-label="הורד אחד"
            disabled={num(line.qty) <= 1}
            onClick={() => onChange({ qty: stepQty(line.qty, -1) })}
            className="grid h-full w-9 place-items-center text-ink-2 hover:bg-mist hover:text-ink disabled:text-ink-3/50 disabled:hover:bg-transparent"
          >
            <Minus className="size-4" />
          </button>
        </div>
        {units.length > 1 ? (
          <div role="group" aria-label="יחידה" className="inline-flex h-9 rounded-m border border-line p-0.5">
            {units.map((u) => (
              <button
                key={u.uom_code}
                type="button"
                aria-pressed={u.uom_code === line.uom_code}
                onClick={() => onChange({ uom_code: u.uom_code })}
                className={cx(
                  'rounded-[6px] px-2.5 text-[13px]',
                  u.uom_code === line.uom_code ? 'bg-mist font-semibold text-ink' : 'text-ink-2 hover:text-ink',
                )}
              >
                {unitName(u.uom_code, 1)}
              </button>
            ))}
          </div>
        ) : (
          <span className="text-[13.5px] text-ink-2">{unitName(line.uom_code, num(line.qty))}</span>
        )}
        {full && <UnitFactorsButton item={full} n={1} />}
      </div>
      <div className="col-span-2 grid gap-1">
        {out ? (
          <>
            <div className="relative h-1.5 overflow-hidden rounded-full bg-mist" aria-hidden>
              <span className="absolute inset-y-0 start-0 rounded-full bg-line-strong" style={{ width: `${(keep / max) * 100}%` }} />
              <span
                className={cx(
                  'absolute inset-y-0 rounded-full transition-[inset-inline-start,width] duration-200',
                  out.tone === 'short' ? 'bg-danger' : out.tone === 'low' ? 'bg-signal' : 'bg-bag',
                )}
                style={{ insetInlineStart: `${(keep / max) * 100}%`, width: `${(Math.min(ship, onHand || ship) / max) * 100}%` }}
              />
              {reorder > 0 && reorder < max && <span className="absolute -inset-y-0.5 w-0.5 bg-ink-3" style={{ insetInlineStart: `${(reorder / max) * 100}%` }} />}
            </div>
            <span
              className={cx(
                'text-[12.5px]',
                out.tone === 'short' ? (allowNegative ? 'text-signal' : 'font-medium text-danger') : out.tone === 'low' ? 'text-signal' : 'text-ink-2',
              )}
            >
              {out.tone === 'short'
                ? `חסרים ${inUnit(-out.afterBase)}. במלאי ${inUnit(onHand)} בלבד${allowNegative ? '; המלאי ירד מתחת לאפס' : ''}.`
                : out.tone === 'low'
                  ? `אחרי המשלוח יישארו ${inUnit(out.afterBase)}, מתחת לנקודת ההזמנה.`
                  : `אחרי המשלוח יישארו ${inUnit(out.afterBase)} במלאי.`}
            </span>
          </>
        ) : (
          <Skeleton className="h-4 w-48" />
        )}
      </div>
    </li>
  );
}

function Details({ head, onChange }: { head: ShipHead; onChange: (p: Partial<ShipHead>) => void }) {
  const filled = Boolean(head.external_ref || head.notes);
  return (
    <details className="group" open={filled || undefined}>
      <summary className="flex cursor-pointer list-none items-center gap-2 text-[15px] font-semibold [&::-webkit-details-marker]:hidden">
        <ChevronLeft className="size-4 text-ink-3 transition-transform group-open:-rotate-90" aria-hidden />
        פרטי המשלוח
        <span className="text-[13px] font-normal text-ink-3">תאריך, מס׳ הזמנה, הערות</span>
      </summary>
      <div className="mt-3 grid gap-3 sm:grid-cols-2">
        <label className="grid gap-1 text-[13px] font-medium text-ink-2">
          תאריך
          <Input type="date" value={head.date} onChange={(e) => onChange({ date: e.target.value })} />
        </label>
        <label className="grid gap-1 text-[13px] font-medium text-ink-2">
          מס׳ הזמנת הלקוח
          <Input dir="ltr" className="text-end" value={head.external_ref} placeholder="לא חובה" onChange={(e) => onChange({ external_ref: e.target.value })} />
        </label>
        <label className="grid gap-1 text-[13px] font-medium text-ink-2 sm:col-span-2">
          הערות
          <Textarea value={head.notes} className="min-h-16" placeholder="למשל: פריקה ברציף 2, עד 12:00" onChange={(e) => onChange({ notes: e.target.value })} />
        </label>
      </div>
    </details>
  );
}

function Posted({
  doc,
  approvedOnly,
  itemById,
  onAnother,
  onClose,
}: {
  doc: Doc;
  approvedOnly: boolean;
  itemById: ReadonlyMap<string, Item>;
  onAnother: () => void;
  onClose: () => void;
}) {
  const lines = linesFromDoc(doc);
  const openRef = useRef<HTMLAnchorElement>(null);
  useEffect(() => openRef.current?.focus(), []);
  return (
    <div className="grid justify-items-start gap-4 pt-1">
      <span className="anim-pop grid size-12 place-items-center rounded-full bg-bag text-on-accent" aria-hidden>
        <Check className="size-6" strokeWidth={2.6} />
      </span>
      <div role="status">
        <h3 className="text-title-m font-semibold">{approvedOnly ? 'המשלוח אושר' : 'המשלוח נרשם'}</h3>
        <p className="mt-1 max-w-[46ch] text-ink-2">
          {approvedOnly
            ? 'המשלוח ממתין לרישום. המלאי יתעדכן כשיירשם.'
            : `${lines.length === 1 ? 'תנועת יציאה אחת נרשמה' : `${lines.length} תנועות יציאה נרשמו`} והמלאי עודכן.`}
        </p>
      </div>
      <ul className="w-full divide-y divide-line rounded-m border border-line text-[14px]">
        {lines.map((l) => (
          <li key={l.item_id} className="flex justify-between gap-3 px-3.5 py-2">
            <BidiText text={itemById.get(l.item_id)?.name_he ?? 'מוצר'} />
            <span className="tnum shrink-0 text-ink-2">{fmtQty(l.qty, l.uom_code)}</span>
          </li>
        ))}
      </ul>
      <div className="flex flex-wrap gap-2">
        <Link
          ref={openRef}
          to={`/documents/${doc.id}`}
          className="inline-flex h-10 items-center rounded-s bg-bag px-4 text-[14px] font-medium text-on-accent hover:bg-bag-hover"
        >
          פתח להדפסה
        </Link>
        <Button onClick={onAnother}>משלוח ללקוח אחר</Button>
        <Button variant="quiet" onClick={onClose}>
          סגור
        </Button>
      </div>
    </div>
  );
}
