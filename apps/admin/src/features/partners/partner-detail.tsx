import { FileText, History, Pencil, StickyNote, Trash2, Truck } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { toast } from 'sonner';
import { type Audit, type Customer, type DocSummary, type Supplier } from '@/api/client';
import { useAllItems, useAudit, useCustomers, useLookups, useRecentMoves, useSuppliers } from '@/api/hooks';
import { Button, Chip, EmptyState, ErrorState, FilterChip, IconButton, PageHeader, Skeleton, Textarea } from '@/components/ui';
import { AddAddressDialog } from '@/features/partners/add-address';
import { AddressList } from '@/features/partners/addresses';
import { ContactActions, ContactRow } from '@/features/partners/contact';
import { usePartnerDocs, WINDOW_DAYS } from '@/features/partners/data';
import { LatestNote } from '@/features/partners/latest-note';
import { usePartnerNotes, type PartnerNote } from '@/features/partners/notes';
import { PartnerProducts } from '@/features/partners/products';
import { restockRows, SupplierRestock } from '@/features/partners/restock';
import { ShipDock } from '@/features/partners/ship-dock';
import { byMonth, MonthHeading } from '@/features/partners/timeline-months';
import { cadence, cancelledDocs, daysSince, daysText, flowByItem, fmtAgo, isDormant, nextOrderText, totalsByUnit } from '@/features/partners/stats';
import { cx } from '@/lib/cx';
import { fmtDate, fmtQty, linesText } from '@/lib/format';
import { CUSTOMER_KIND, DOC_KIND, PAYMENT_TERMS } from '@/lib/labels';
import { toastUndo } from '@/lib/undo';
import { useMedia } from '@/lib/use-media';
import { type Kind, type Partner, DORMANT_DAYS, DORMANT_LABEL, primaryContact } from '@/features/partners/shared';
import { StatusChip } from '@/pages/documents';
import { EntityNotFound } from '@/pages/not-found';
import { PartnerForm } from '@/features/partners/partner-form';

/* ═══ One partner: figures, details, contacts, timeline (02 §7.7) ════ */

export const CustomerPage = () => <PartnerPage kind="customer" />;
export const SupplierPage = () => <PartnerPage kind="supplier" />;

/**
 * One figure. The row is a grid on a hairline background (`gap-px`), so tiles of any span keep
 * their dividers. `muted`: there is no figure yet — say why in words instead of a dash.
 */
function Kpi({
  label,
  value,
  sub,
  tone,
  muted,
  className,
}: {
  label: string;
  value: ReactNode;
  sub?: ReactNode;
  tone?: 'signal';
  muted?: boolean;
  className?: string;
}) {
  return (
    <div className={cx('min-w-0 bg-paper px-5 py-4 max-sm:px-4', className)}>
      <dt className="text-[13px] text-ink-2">{label}</dt>
      <dd
        className={cx(
          'mt-1',
          muted ? 'text-[14.5px] leading-snug text-ink-2' : 'text-[17px] font-medium',
          tone === 'signal' && 'text-signal',
        )}
      >
        {value}
      </dd>
      {sub && <dd className="mt-0.5 text-[12.5px] text-ink-3">{sub}</dd>}
    </div>
  );
}

/** "200 יח'" big, and the other units of the same period quietly under it: units never add up. */
function UnitHeadline({ totals }: { totals: readonly (readonly [string, string])[] }) {
  const [head, ...rest] = totals;
  if (!head) return null;
  return (
    <>
      <span className="tnum">{fmtQty(head[1], head[0])}</span>
      {rest.length > 0 && (
        <span className="mt-0.5 block text-[13px] font-normal text-ink-2">
          וגם <span className="tnum">{rest.map(([u, q]) => fmtQty(q, u)).join(' · ')}</span>
        </span>
      )}
    </>
  );
}

const PARTNER_FIELD: Record<string, string> = {
  name: 'שם',
  kind: 'סוג',
  payment_terms: 'תנאי תשלום',
  tax_id: 'ח.פ.',
  contacts: 'אנשי קשר',
  addresses: 'כתובות',
  lead_time_days: 'זמן אספקה',
  is_active: 'פעיל',
};

function auditValue(field: string, v: unknown): string | null {
  if (v === null || v === undefined || v === '') return '—';
  if (field === 'payment_terms') return PAYMENT_TERMS[v as keyof typeof PAYMENT_TERMS] ?? String(v);
  if (field === 'kind') return CUSTOMER_KIND[v as keyof typeof CUSTOMER_KIND] ?? String(v);
  if (field === 'lead_time_days') return `${String(v)} ימים`;
  if (field === 'is_active') return v ? 'כן' : 'לא';
  return typeof v === 'string' || typeof v === 'number' ? String(v) : null;
}

function auditText(a: Audit): string {
  if (a.action === 'create') return 'הרשומה נוצרה';
  const parts = Object.entries(a.diff ?? {}).map(([k, d]) => {
    const label = PARTNER_FIELD[k] ?? k;
    const ch = d as { from?: unknown; to?: unknown } | null;
    const to = ch && typeof ch === 'object' && 'to' in ch ? auditValue(k, ch.to) : null;
    const from = ch && typeof ch === 'object' && 'from' in ch ? auditValue(k, ch.from) : null;
    return to !== null && from !== null ? `${label}: ${to} (היה ${from})` : label;
  });
  return parts.length ? `הפרטים עודכנו — ${parts.join(', ')}` : 'הפרטים עודכנו';
}

type Entry =
  | { type: 'doc'; at: string; key: string; doc: DocSummary }
  | { type: 'note'; at: string; key: string; note: PartnerNote }
  | { type: 'audit'; at: string; key: string; audit: Audit };
type TimelineFilter = 'all' | 'doc' | 'note' | 'audit';

function PartnerPage({ kind }: { kind: Kind }) {
  const isC = kind === 'customer';
  const { id } = useParams();
  const navigate = useNavigate();
  const phone = useMedia('(max-width: 767px)');
  const wide = useMedia('(min-width: 1024px)');
  const customers = useCustomers();
  const suppliers = useSuppliers();
  const list = isC ? customers : suppliers;
  const p = (list.data as Partner[] | undefined)?.find((x) => x.id === id);
  const docsQ = usePartnerDocs(id);
  const moves = useRecentMoves(WINDOW_DAYS);
  const items = useAllItems();
  const look = useLookups();
  const audit = useAudit(kind, id);
  const notes = usePartnerNotes(kind, id);
  const [editing, setEditing] = useState(false);
  const [filter, setFilter] = useState<TimelineFilter>('all');
  const [limit, setLimit] = useState(30);
  const [draft, setDraft] = useState('');
  const [shipOpen, setShipOpen] = useState(false);
  const [addingAddress, setAddingAddress] = useState(false);
  const [params, setParams] = useSearchParams();
  const timelineRef = useRef<HTMLElement>(null);

  const docs = docsQ.data ?? [];
  const deliveryKind = isC ? 'shipment' : 'receipt';
  const m = useMemo(() => {
    const mv = moves.data ?? [];
    const skip = cancelledDocs(mv);
    const real = docs.filter((d) => d.status === 'posted' && d.kind === deliveryKind && !skip.has(d.id));
    const recent = real.filter((d) => daysSince(d.occurred_at) < WINDOW_DAYS);
    const posted = new Set(docs.filter((d) => d.status === 'posted').map((d) => d.id));
    const flows = flowByItem(mv, posted, look.internal, isC ? 'out' : 'in');
    return { real, recent, flows, totals: totalsByUnit(flows), cad: isC ? cadence(real.map((d) => d.occurred_at)) : null, last: real[0] };
  }, [docs, moves.data, look.internal, isC, deliveryKind]);
  const restock = useMemo(() => (isC ? [] : restockRows(m.flows.map((f) => f.item_id), items.data)), [isC, m.flows, items.data]);
  const latestNote = useMemo(() => notes.notes.reduce<PartnerNote | undefined>((best, n) => (!best || n.at > best.at ? n : best), undefined), [notes.notes]);

  // "הוסף איש קשר" on a list row lands here: open the edit form on the contact field, then drop the hint from the URL.
  const wantsContact = params.get('edit') === 'contact';
  const found = Boolean(p);
  useEffect(() => {
    if (!wantsContact || !found) return;
    setEditing(true);
    setParams((prev) => {
      const next = new URLSearchParams(prev);
      next.delete('edit');
      return next;
    }, { replace: true });
    // After the dialog's own "focus the first field". Not cleared on cleanup: dropping the hint re-runs this effect.
    window.setTimeout(() => document.getElementById('p-cn')?.focus(), 150);
  }, [wantsContact, found, setParams]);

  const entries = useMemo<Entry[]>(() => {
    const out: Entry[] = [
      ...docs.map((d) => ({ type: 'doc' as const, at: d.occurred_at, key: `d-${d.id}`, doc: d })),
      ...notes.notes.map((n) => ({ type: 'note' as const, at: n.at, key: `n-${n.id}`, note: n })),
      ...(audit.data ?? []).map((a) => ({ type: 'audit' as const, at: a.at, key: `a-${a.id}`, audit: a })),
    ];
    return out.sort((a, b) => b.at.localeCompare(a.at));
  }, [docs, notes.notes, audit.data]);

  if (list.error) return <ErrorState error={list.error} onRetry={() => list.refetch()} />;
  if (!p) return list.isLoading ? <Skeleton className="h-64" /> : <EntityNotFound entity={kind} />;
  const c = p as Customer;
  const s = p as Supplier;
  const contact = primaryContact(p);
  const a = { lastAt: m.last?.occurred_at ?? null, recent: m.recent.length };
  const dormant = isC && isDormant(a, DORMANT_DAYS);
  const countText = (n: number) => (isC ? (n === 1 ? 'משלוח אחד' : `${n} משלוחים`) : n === 1 ? 'קבלה אחת' : `${n} קבלות`);
  const lastKpi = (
    <Kpi
      label={isC ? 'משלוח אחרון' : 'קבלה אחרונה'}
      value={m.last ? fmtAgo(m.last.occurred_at) : isC ? 'עוד לא נשלח' : 'עוד לא התקבלה'}
      muted={!m.last}
      sub={m.last ? <span className="tnum">{fmtDate(m.last.occurred_at)}</span> : undefined}
      tone={dormant ? 'signal' : undefined}
    />
  );
  const moved = (
    <Kpi
      label={`${isC ? 'נשלח' : 'התקבל'} ב-${WINDOW_DAYS} יום`}
      value={m.totals.length ? <UnitHeadline totals={m.totals} /> : isC ? 'אין משלוחים בתקופה' : 'אין קבלות בתקופה'}
      muted={!m.totals.length}
      sub={m.recent.length ? countText(m.recent.length) : undefined}
    />
  );
  const expectedAt = m.cad ? new Date(Date.now() + m.cad.nextInDays * 86_400_000) : null;

  const shown = entries.filter((e) => filter === 'all' || e.type === filter);
  const counts = { doc: docs.length, note: notes.notes.length, audit: audit.data?.length ?? 0 };

  // A chip for a kind with nothing in it only leads to an empty list; the active one stays so it can be turned off.
  const filterChips = (
    [
      ['all', 'הכול', undefined],
      ['doc', 'מסמכים', counts.doc],
      ['note', 'הערות', counts.note],
      ['audit', 'שינויי פרטים', counts.audit],
    ] as const
  ).filter(([k, , n]) => k === 'all' || n === undefined || n > 0 || filter === k);

  const addNote = async () => {
    if (notes.adding) return;
    if (await notes.add(draft)) {
      setDraft('');
      toast.success('ההערה נשמרה');
    }
  };
  const removeNote = async (n: PartnerNote) => {
    if (await notes.remove(n.id)) toastUndo({ message: 'ההערה נמחקה', undo: () => notes.restore(n) });
  };

  return (
    <div className="page">
      <PageHeader
        back={
          <Link to={`/${kind}s`} className="mb-1 inline-block text-[13px] text-ink-2 hover:text-ink">
            {isC ? 'לקוחות' : 'ספקים'}
          </Link>
        }
        title={p.name}
        meta={
          <span className="inline-flex flex-wrap items-center gap-2">
            {isC ? CUSTOMER_KIND[c.kind] : 'ספק'}
            {!p.is_active && <Chip>לא פעיל</Chip>}
            {dormant && <Chip tone="signal">{DORMANT_LABEL}</Chip>}
          </span>
        }
        primary={
          isC
            ? { label: 'משלוח ללקוח', icon: <Truck className="size-4" />, onClick: () => setShipOpen(true) }
            : { label: 'קבלה מהספק', to: `/receipts/new?partner=${p.id}` }
        }
        secondary={
          <Button icon={<Pencil className="size-4" />} onClick={() => setEditing(true)}>
            ערוך פרטים
          </Button>
        }
        overflow={phone ? [{ label: 'ערוך פרטים', icon: <Pencil className="size-4" />, onSelect: () => setEditing(true) }] : undefined}
      />

      {contact && <ContactActions contact={contact} className="mb-4 md:hidden" />}
      {latestNote && (
        <LatestNote
          note={latestNote}
          total={notes.notes.length}
          onShowAll={() => {
            setFilter('note');
            timelineRef.current?.scrollIntoView({ behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' });
          }}
        />
      )}

      <dl aria-label="מדדים" className="mb-6 grid grid-cols-2 gap-px overflow-hidden rounded-m border border-line bg-line sm:grid-cols-4">
        {isC ? (
          <>
            {moved}
            {m.cad ? (
              <>
                <Kpi
                  label="תדירות הזמנה"
                  value={`כל ~${daysText(Math.max(1, Math.round(m.cad.everyDays)))}`}
                  sub={`לפי ${m.cad.basis} ימי משלוח`}
                />
                <Kpi
                  label="הזמנה צפויה"
                  value={nextOrderText(m.cad)}
                  sub={expectedAt ? <span className="tnum">{fmtDate(expectedAt)}</span> : undefined}
                  tone={m.cad.nextInDays < 0 ? 'signal' : undefined}
                />
              </>
            ) : (
              // No rhythm yet: one tile that says why, instead of two dashes. On a phone it takes the last row.
              <Kpi
                className="col-span-2 max-sm:order-last"
                label="קצב הזמנות"
                muted
                value={
                  // Progress in words: dots beside a "will be calculated" line read like a loading spinner.
                  <span className="tnum">{Math.min(m.real.length, 2)} מתוך 2 משלוחים נדרשים</span>
                }
                sub="צריך לפחות שני משלוחים כדי לדעת כל כמה זמן הלקוח מזמין ומתי צפויה ההזמנה הבאה."
              />
            )}
            {lastKpi}
          </>
        ) : (
          <>
            <Kpi label="זמן אספקה" value={`${s.lead_time_days} ימים`} sub="מה שהספק מתחייב לו" />
            {moved}
            <Kpi
              label="מוצרים מהספק"
              value={<span className="tnum">{m.flows.length}</span>}
              sub={
                restock.length ? (
                  <span className="font-medium text-signal">{restock.length === 1 ? 'אחד מתחת לנקודת ההזמנה' : `${restock.length} מתחת לנקודת ההזמנה`}</span>
                ) : (
                  `ב-${WINDOW_DAYS} יום`
                )
              }
            />
            {lastKpi}
          </>
        )}
      </dl>

      <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_300px]">
        <div className="min-w-0 space-y-8">
          {/* Below the two-column layout the reorder callout would sink under the timeline: it leads instead. */}
          {!isC && !wide && <SupplierRestock supplierId={p.id} rows={restock} />}
          {p.contacts.length > 0 && (
            <section aria-labelledby="sec-contacts">
              <h2 id="sec-contacts" className="mb-2 text-title-s font-semibold">
                אנשי קשר
              </h2>
              <ul className="divide-y divide-line border-y border-line">
                {p.contacts.map((x, i) => (
                  <ContactRow key={i} contact={x} />
                ))}
              </ul>
            </section>
          )}

          <section aria-labelledby="sec-timeline" ref={timelineRef} className="scroll-mt-4">
            <h2 id="sec-timeline" className="mb-3 text-title-s font-semibold">
              ציר זמן
            </h2>
            <form
              className="group mb-4 flex flex-col gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                void addNote();
              }}
            >
              <label htmlFor="p-note" className="sr-only">
                הערה חדשה
              </label>
              <Textarea
                id="p-note"
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
                    e.preventDefault();
                    void addNote();
                  }
                }}
                placeholder={isC ? 'למשל: מעדיפים משלוח בימי ראשון; לשאול על הזמנה לחורף' : 'למשל: מינימום הזמנה 20 קרטונים'}
                rows={1}
                className={draft ? 'min-h-24!' : 'h-10 min-h-10! resize-none py-2 focus:h-24'}
              />
              {/* One line until the box is used: the button and the sharing note appear on focus or with a draft. */}
              <div className={cx('flex-wrap items-center gap-3', draft ? 'flex' : 'hidden group-focus-within:flex')}>
                <Button type="submit" size="s" variant={draft.trim() ? 'primary' : 'secondary'} disabled={!draft.trim()} loading={notes.adding}>
                  הוסף הערה
                </Button>
                <span className="text-[12.5px] text-ink-3">ההערות משותפות לכל המשתמשים בעסק.</span>
              </div>
            </form>
            {filterChips.length > 1 && (
              <div className="mb-3 flex flex-wrap gap-2" role="group" aria-label="סינון ציר הזמן">
                {filterChips.map(([k, label, n]) => (
                  <FilterChip key={k} active={filter === k} count={n} onClick={() => setFilter(k)}>
                    {label}
                  </FilterChip>
                ))}
              </div>
            )}
            {docsQ.isLoading ? (
              <Skeleton className="h-40" />
            ) : (
              <>
                {shown.length > 0 && (
                  <ol aria-label="ציר זמן" className="divide-y divide-line border-y border-line">
                    {byMonth(shown.slice(0, limit)).flatMap((g) => [
                      <MonthHeading key={`m-${g.key}`} label={g.label} count={g.items.length} />,
                      ...g.items.map((e) => <TimelineItem key={e.key} entry={e} onOpen={(d) => navigate(`/documents/${d.id}`)} onRemoveNote={removeNote} />),
                    ])}
                  </ol>
                )}
                {shown.length > limit && (
                  <Button variant="quiet" size="s" className="mt-2" onClick={() => setLimit((l) => l + 30)}>
                    הצג עוד {Math.min(30, shown.length - limit)}
                  </Button>
                )}
                {!docs.length && (filter === 'all' || filter === 'doc') && (
                  <div className={shown.length ? 'mt-4' : undefined}>
                    <EmptyState text={isC ? 'עוד לא נשלחה סחורה ללקוח הזה.' : 'עוד לא התקבלה סחורה מהספק הזה.'} />
                  </div>
                )}
              </>
            )}
          </section>
        </div>

        <aside className="space-y-8">
          {!isC && wide && <SupplierRestock supplierId={p.id} rows={restock} />}
          <section aria-labelledby="sec-details">
            <h2 id="sec-details" className="mb-2 text-title-s font-semibold">
              פרטים
            </h2>
            <dl className="divide-y divide-line border-y border-line text-[14px]">
              {/* Type, active state and lead time are left out: the header and the figures already show them. */}
              {(
                (isC
                  ? [
                      ['תנאי תשלום', c.payment_terms ? PAYMENT_TERMS[c.payment_terms] : '—'],
                      ['ח.פ.', c.tax_id ? <span className="ltr tnum">{c.tax_id}</span> : '—'],
                    ]
                  : []) as [string, ReactNode][]
              )
                .concat([[isC ? 'לקוח מאז' : 'ספק מאז', <span className="tnum">{fmtDate(p.created_at)}</span>]])
                .map(([k, v]) => (
                  <div key={k} className="flex items-baseline justify-between gap-4 py-2">
                    <dt className="text-ink-2">{k}</dt>
                    <dd className="font-medium">{v}</dd>
                  </div>
                ))}
            </dl>
          </section>

          {isC && <AddressList addresses={c.addresses ?? []} onAdd={() => setAddingAddress(true)} />}

          <PartnerProducts
            title={isC ? 'מוצרים עיקריים' : 'מוצרים שהוא מספק'}
            windowDays={WINDOW_DAYS}
            flows={m.flows}
            items={items.data}
            loading={moves.isLoading}
            countText={countText}
            empty={isC ? 'לא נשלחו מוצרים בתקופה.' : 'לא התקבלו מוצרים בתקופה.'}
            restockFirst={!isC}
          />
        </aside>
      </div>
      <PartnerForm kind={kind} open={editing} onOpenChange={setEditing} partner={p} />
      {isC && <ShipDock open={shipOpen} customerId={p.id} onOpenChange={setShipOpen} />}
      {isC && <AddAddressDialog customer={c} open={addingAddress} onOpenChange={setAddingAddress} />}
    </div>
  );
}

function TimelineItem({ entry, onOpen, onRemoveNote }: { entry: Entry; onOpen: (d: DocSummary) => void; onRemoveNote: (n: PartnerNote) => unknown }) {
  const when = <span className="tnum shrink-0 text-[13px] text-ink-3">{fmtDate(entry.at)}</span>;
  if (entry.type === 'doc') {
    const d = entry.doc;
    return (
      <li data-kind="doc">
        <Link
          to={`/documents/${d.id}`}
          onClick={(e) => {
            e.preventDefault();
            onOpen(d);
          }}
          className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2.5 text-[14px] hover:bg-mist/60"
        >
          <FileText className="size-4 shrink-0 text-ink-3" aria-hidden />
          <span className="font-medium">
            {DOC_KIND[d.kind].one} <span className="ltr tnum">{d.display_number ?? ''}</span>
          </span>
          <span className="text-ink-2">{linesText(d.line_count)}</span>
          {d.external_ref && (
            <span className="text-ink-2">
              אסמכתא <span className="ltr tnum">{d.external_ref}</span>
            </span>
          )}
          <StatusChip status={d.status} />
          <span className="ms-auto">{when}</span>
        </Link>
      </li>
    );
  }
  if (entry.type === 'note') {
    const n = entry.note;
    return (
      <li data-kind="note" className="flex items-start gap-3 py-2.5 text-[14px]">
        <StickyNote className="mt-0.5 size-4 shrink-0 text-signal" aria-hidden />
        <p className="min-w-0 flex-1 whitespace-pre-wrap">
          {n.text}
          {n.author && <span className="mt-0.5 block text-[12.5px] text-ink-3">{n.author}</span>}
        </p>
        {when}
        <IconButton size="s" label="מחק הערה" onClick={() => void onRemoveNote(n)}>
          <Trash2 className="size-3.5" />
        </IconButton>
      </li>
    );
  }
  return (
    <li data-kind="audit" className="flex items-start gap-3 py-2.5 text-[14px] text-ink-2">
      <History className="mt-0.5 size-4 shrink-0 text-ink-3" aria-hidden />
      <span className="min-w-0 flex-1">{auditText(entry.audit)}</span>
      {when}
    </li>
  );
}

