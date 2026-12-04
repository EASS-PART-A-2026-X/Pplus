import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ArrowDownToLine, Download, FileText, History, Pencil, Plus, StickyNote, Trash2, Truck, UserPlus } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { toast } from 'sonner';
import { api, ApiError, unwrap, type Audit, type Customer, type DocSummary, type Supplier } from '@/api/client';
import { qk, useAllItems, useAudit, useCustomers, useLookups, useRecentMoves, useSuppliers } from '@/api/hooks';
import { DataTable, useTableRows, useTableState, type Column } from '@/components/data-table';
import { UnsavedChangesDialog } from '@/components/form-status';
import { ConfirmDialog, Modal, ModalClose } from '@/components/overlay';
import { Button, Chip, EmptyState, ErrorState, Field, FilterChip, IconButton, Input, Kbd, PageHeader, Select, Skeleton, Textarea } from '@/components/ui';
import { AddAddressDialog } from '@/features/partners/add-address';
import { AddressList } from '@/features/partners/addresses';
import { ChipStrip } from '@/features/partners/chip-strip';
import { ContactActions, ContactRow } from '@/features/partners/contact';
import { usePartnerActivity, usePartnerDocs, WINDOW_DAYS, type PartnerKind } from '@/features/partners/data';
import { LatestNote } from '@/features/partners/latest-note';
import { usePartnerNotes, type PartnerNote } from '@/features/partners/notes';
import { PartnerProducts, unitTotalsText } from '@/features/partners/products';
import { restockBySupplier, restockHref, restockRows, restockText, RestockLane, SupplierRestock, type RestockRow } from '@/features/partners/restock';
import { DueLane, KindGlyph, RhythmStrip, rhythmOf, type Rhythm } from '@/features/partners/rhythm';
import { ShipDock } from '@/features/partners/ship-dock';
import { byMonth, MonthHeading } from '@/features/partners/timeline-months';
import {
  cadence,
  cancelledDocs,
  daysSince,
  daysText,
  flowByItem,
  fmtAgo,
  isDormant,
  nextOrderText,
  totalsByUnit,
  validEmail,
  validPhone,
  validTaxId,
} from '@/features/partners/stats';
import { downloadCsv } from '@/lib/csv';
import { cx } from '@/lib/cx';
import { fmtDate, fmtQty, linesText } from '@/lib/format';
import { useHotkeys, useUnsavedGuard } from '@/lib/forms';
import { CUSTOMER_KIND, DOC_KIND, PAYMENT_TERMS } from '@/lib/labels';
import { toastUndo } from '@/lib/undo';
import { useMedia } from '@/lib/use-media';
import { StatusChip } from './documents';
import { EntityNotFound } from './not-found';

type Kind = PartnerKind;
type Partner = Customer | Supplier;

/** Customers who ordered before but not in this many days are "dormant" (PRT-6). */
const DORMANT_DAYS = 60;
/** Below this many customers the header leads with "new customer" and keeps "new shipment" as the quieter action. */
const FEW_CUSTOMERS = 5;
const DORMANT_LABEL = `לא הזמין ${DORMANT_DAYS}+ יום`;

const byName = (a: Partner, b: Partner) => a.name.localeCompare(b.name, 'he');
const primaryContact = (p: Partner) => p.contacts.find((x) => x.is_primary) ?? p.contacts[0];

/* ═══ Lists ═══════════════════════════════════════════════════════════ */

export const CustomersPage = () => <PartnerList kind="customer" />;
export const SuppliersPage = () => <PartnerList kind="supplier" />;

function PartnerList({ kind }: { kind: Kind }) {
  const isC = kind === 'customer';
  const customers = useCustomers();
  const suppliers = useSuppliers();
  const q = isC ? customers : suppliers;
  const navigate = useNavigate();
  const activity = usePartnerActivity(kind);
  const items = useAllItems();
  const t = useTableState({ filters: isC ? ['kind', 'dormant'] : ['restock'], defaultSort: { key: 'last', dir: 'desc' } });
  const [creating, setCreating] = useState<string | null>(null);
  const phone = useMedia('(max-width: 767px)');
  // Quick shipment panel: open for one customer (or on "למי שולחים?" with null).
  const [ship, setShip] = useState<{ open: boolean; customerId: string | null }>({ open: false, customerId: null });
  const [fresh, setFresh] = useState<string | null>(null);
  const openShip = (customerId: string | null) => setShip({ open: true, customerId });

  const title = isC ? 'לקוחות' : 'ספקים';
  const newLabel = isC ? 'לקוח חדש' : 'ספק חדש';
  const lastLabel = isC ? 'משלוח אחרון' : 'קבלה אחרונה';
  const recentLabel = `${isC ? 'משלוחים' : 'קבלות'} (${WINDOW_DAYS} יום)`;
  const kindF = t.filters.kind;
  const dormantF = t.filters.dormant === '1';
  const restockF = t.filters.restock === '1';

  const all = useMemo(() => ((q.data ?? []) as Partner[]).slice().sort(byName), [q.data]);
  const rhythms = useMemo(() => new Map<string, Rhythm>(all.map((p) => [p.id, rhythmOf(activity.dates.get(p.id))])), [all, activity.dates]);
  // The rhythm strip needs two shipments; until some customer has them the column would say "no rhythm yet" on every row.
  const anyRhythm = useMemo(() => isC && [...rhythms.values()].some((r) => r.cad), [isC, rhythms]);
  const dormantCount = useMemo(() => (isC ? all.filter((p) => isDormant(activity.map.get(p.id), DORMANT_DAYS)).length : 0), [all, activity.map, isC]);
  const restock = useMemo(() => (isC ? new Map<string, RestockRow[]>() : restockBySupplier(activity.flows, items.data)), [isC, activity.flows, items.data]);
  const restockOf = (p: Partner) => (p.is_active ? restock.get(p.id) : undefined);
  const restockCount = useMemo(() => all.filter((p) => p.is_active && restock.get(p.id)?.length).length, [all, restock]);
  const itemName = useMemo(() => new Map((items.data ?? []).map((it) => [it.id, it.name_he] as const)), [items.data]);
  const recentTotal = useMemo(() => [...activity.map.values()].reduce((n, a) => n + a.recent, 0), [activity.map]);
  const filtered = useMemo(
    () =>
      q.data
        ? all
            .filter((p) => !isC || !kindF || (p as Customer).kind === kindF)
            .filter((p) => !isC || !dormantF || isDormant(activity.map.get(p.id), DORMANT_DAYS))
            .filter((p) => isC || !restockF || Boolean(p.is_active && restock.get(p.id)?.length))
        : undefined,
    [q.data, all, isC, kindF, dormantF, restockF, activity.map, restock],
  );

  const stop = (e: { stopPropagation: () => void }) => e.stopPropagation();
  const restockTone = (rows: readonly RestockRow[]) => (rows.some((r) => r.state === 'out') ? 'font-medium text-danger' : 'font-medium text-signal');

  const columns: Column<Partner>[] = [
    {
      id: 'name',
      header: 'שם',
      sortValue: (p) => p.name,
      cellClassName: 'font-medium',
      cell: (p) => {
        const inactive = !p.is_active && (
          <span className="ms-2">
            <Chip>לא פעיל</Chip>
          </span>
        );
        if (!isC) {
          const rows = restockOf(p);
          return (
            <span className="block min-w-0">
              <span>{p.name}</span>
              {inactive}
              {/* On a narrow table the lead time and the reorder columns fold under the name. */}
              <span className="block text-[13px] font-normal text-ink-2 @min-[640px]:hidden">
                {rows?.length ? <span className={restockTone(rows)}>{restockText(rows)}</span> : `אספקה תוך ${(p as Supplier).lead_time_days} ימים`}
              </span>
            </span>
          );
        }
        const cu = p as Customer;
        return (
          <span className="flex items-center gap-3">
            <KindGlyph kind={cu.kind} className="@max-[479px]:hidden" />
            <span className="min-w-0">
              <span>{p.name}</span>
              {inactive}
              <span className="block text-[13px] font-normal text-ink-2">
                {CUSTOMER_KIND[cu.kind]}
                {cu.payment_terms ? `, ${PAYMENT_TERMS[cu.payment_terms]}` : ''}
              </span>
            </span>
          </span>
        );
      },
    },
    ...(isC
      ? []
      : ([
          {
            id: 'lead',
            header: 'זמן אספקה',
            className: 'hidden @min-[640px]:table-cell',
            sortValue: (p) => (p as Supplier).lead_time_days,
            cellClassName: 'tnum text-ink-2',
            cell: (p) => `${(p as Supplier).lead_time_days} ימים`,
          },
          {
            id: 'restock',
            header: 'להזמין',
            title: `מוצרים שהספק סיפק ב-${WINDOW_DAYS} הימים האחרונים ונגמרו או ירדו מתחת לנקודת ההזמנה`,
            className: 'hidden @min-[640px]:table-cell',
            firstDir: 'desc',
            sortValue: (p) => restockOf(p)?.length ?? 0,
            cell: (p) => {
              const rows = restockOf(p);
              if (rows?.length)
                return (
                  <span className={restockTone(rows)} data-testid="restock">
                    {restockText(rows)}
                  </span>
                );
              return <span className="text-ink-3">{p.is_active && activity.flows.get(p.id)?.length ? 'הכול במלאי' : '—'}</span>;
            },
          },
        ] satisfies Column<Partner>[])),
    {
      id: 'contact',
      header: 'איש קשר',
      className: isC ? 'hidden @min-[560px]:table-cell' : 'hidden @min-[900px]:table-cell',
      cellClassName: 'text-ink-2',
      cell: (p) => {
        const contact = primaryContact(p);
        // PRT-1: one flex wrapper with a gap, so the LTR phone never sticks to the name.
        return contact ? (
          <span className="inline-flex flex-wrap items-baseline gap-x-2" data-testid="contact">
            <span>{contact.name}</span>
            {contact.phone && <span className="ltr tnum text-ink-3">{contact.phone}</span>}
          </span>
        ) : (
          // Nothing to read here: offer the one thing that fills it (opens the edit form on the contact field).
          <Link
            to={`/${kind}s/${p.id}?edit=contact`}
            onClick={stop}
            onDoubleClick={stop}
            className="text-[13px] font-medium text-bag hover:underline"
            aria-label={`הוסף איש קשר ל${p.name}`}
          >
            הוסף איש קשר
          </Link>
        );
      },
    },
    ...(isC
      ? ([
          {
            id: 'top',
            header: 'מה הוא לוקח',
            title: `המוצר שנשלח אליו הכי הרבה ב-${WINDOW_DAYS} הימים האחרונים`,
            className: 'hidden @min-[860px]:table-cell max-w-[280px]',
            cell: (p) => {
              const fl = activity.flows.get(p.id);
              const top = fl?.[0];
              if (!fl || !top) return <span className="text-[13px] text-ink-3">לא נשלח ב-{WINDOW_DAYS} יום</span>;
              return (
                <span className="block min-w-0" data-testid="top-item">
                  <span className="block truncate text-ink">{itemName.get(top.item_id) ?? 'מוצר לא פעיל'}</span>
                  <span className="block text-[13px] text-ink-3">
                    <span className="tnum">{unitTotalsText([...top.byUnit], 1)}</span>
                    {fl.length > 1 && ` · ועוד ${fl.length === 2 ? 'מוצר אחד' : `${fl.length - 1} מוצרים`}`}
                  </span>
                </span>
              );
            },
          },
          ...(anyRhythm
            ? ([
                {
                  id: 'rhythm',
                  header: 'קצב משלוחים',
                  title: '90 הימים האחרונים: נקודה לכל יום משלוח, טבעת מקווקווה במועד ההזמנה הצפוי',
                  className: 'hidden @min-[1000px]:table-cell w-[24%] min-w-[180px]',
                  cell: (p) => {
                    const r = rhythms.get(p.id) ?? rhythmOf(undefined);
                    return r.cad ? (
                      <RhythmStrip rhythm={r} fresh={fresh === p.id} />
                    ) : (
                      <span className="text-[13px] text-ink-3" data-testid="rhythm">
                        {r.dates.length ? 'משלוח אחד, עוד אין קצב' : 'עוד לא נשלח'}
                      </span>
                    );
                  },
                },
              ] satisfies Column<Partner>[])
            : []),
        ] satisfies Column<Partner>[])
      : []),
    {
      id: 'last',
      header: lastLabel,
      firstDir: 'desc',
      sortValue: (p) => activity.map.get(p.id)?.lastAt ?? null,
      cellClassName: 'whitespace-nowrap',
      cell: (p) => {
        const a = activity.map.get(p.id);
        if (!a?.lastAt) return <span className="text-ink-3">{isC ? 'עוד לא נשלח' : 'עוד לא התקבל'}</span>;
        const dormant = isC && isDormant(a, DORMANT_DAYS);
        return (
          <span className={dormant ? 'font-medium text-signal' : 'text-ink-2'} title={fmtDate(a.lastAt)}>
            {fmtAgo(a.lastAt)}
          </span>
        );
      },
    },
    {
      id: 'recent',
      header: recentLabel,
      num: true,
      className: 'hidden @min-[480px]:table-cell',
      firstDir: 'desc',
      sortValue: (p) => activity.map.get(p.id)?.recent ?? 0,
      cell: (p) => activity.map.get(p.id)?.recent ?? 0,
    },
    ...(isC
      ? ([
          {
            id: 'ship',
            header: <span className="sr-only">משלוח</span>,
            className: 'w-px whitespace-nowrap',
            cell: (p) =>
              p.is_active ? (
                <span onClick={stop} onDoubleClick={stop}>
                  <Button size="s" icon={<Truck className="size-4" />} aria-label={`משלוח ל${p.name}`} onClick={() => openShip(p.id)}>
                    {/* A narrow table keeps the truck only, so the name gets the room. */}
                    <span className="@max-[479px]:hidden">משלוח</span>
                  </Button>
                </span>
              ) : null,
          },
        ] satisfies Column<Partner>[])
      : ([
          {
            id: 'receipt',
            header: <span className="sr-only">קבלה</span>,
            className: 'w-px whitespace-nowrap',
            cell: (p) => {
              if (!p.is_active) return null;
              const rows = restockOf(p);
              return (
                <span onClick={stop} onDoubleClick={stop}>
                  <Button
                    size="s"
                    variant={rows?.length ? 'primary' : 'secondary'}
                    icon={<ArrowDownToLine className="size-4" />}
                    title={rows?.length ? 'קבלה עם המוצרים שצריך להזמין כבר בפנים' : undefined}
                    onClick={() => navigate(rows?.length ? restockHref(p.id, rows) : `/receipts/new?partner=${p.id}`)}
                  >
                    קבלה<span className="sr-only"> מ{p.name}</span>
                    {rows?.length ? <span className="tnum"> · {rows.length}</span> : null}
                  </Button>
                </span>
              );
            },
          },
        ] satisfies Column<Partner>[])),
  ];

  const rows = useTableRows(filtered, {
    state: t,
    columns,
    searchText: (p) => [p.name, ...p.contacts.flatMap((c) => [c.name, c.phone ?? '', c.email ?? '']), (p as Customer).tax_id ?? ''].join(' '),
  });

  const exportCsv = () => {
    const list = rows ?? [];
    downloadCsv(
      isC ? 'customers' : 'suppliers',
      ['שם', isC ? 'סוג' : 'זמן אספקה (ימים)', ...(isC ? ['תנאי תשלום', 'ח.פ.'] : ['מוצרים להזמין']), 'איש קשר', 'טלפון', 'דוא״ל', lastLabel, recentLabel, 'פעיל'],
      list.map((p) => {
        const c = primaryContact(p);
        const a = activity.map.get(p.id);
        const cu = p as Customer;
        return [
          p.name,
          isC ? CUSTOMER_KIND[cu.kind] : (p as Supplier).lead_time_days,
          ...(isC ? [cu.payment_terms ? PAYMENT_TERMS[cu.payment_terms] : '', cu.tax_id ?? ''] : [restockOf(p)?.length ?? 0]),
          c?.name ?? '',
          c?.phone ?? '',
          c?.email ?? '',
          a?.lastAt ? fmtDate(a.lastAt) : '',
          a?.recent ?? 0,
          p.is_active ? 'כן' : 'לא',
        ];
      }),
    );
  };

  const createButton = (name?: string) => (
    <Button variant="primary" onClick={() => setCreating(name ?? '')}>
      {newLabel}
    </Button>
  );

  // One summary line for both lists: how many, how busy (90 days), and the one exception in colour.
  const meta = q.data ? (
    <>
      {q.data.length} {title}
      {!activity.loading && (
        <>
          {' · '}
          {recentTotal === 1 ? (isC ? 'משלוח אחד' : 'קבלה אחת') : `${recentTotal} ${isC ? 'משלוחים' : 'קבלות'}`} ב-{WINDOW_DAYS} יום
        </>
      )}
      {isC && dormantCount > 0 && <span className="text-signal"> · {dormantCount} {DORMANT_LABEL.replace('לא הזמין', 'לא הזמינו')}</span>}
      {!isC && restockCount > 0 && (
        <span className="text-signal"> · {restockCount === 1 ? 'ספק אחד עם מוצרים להזמין' : `${restockCount} ספקים עם מוצרים להזמין`}</span>
      )}
    </>
  ) : undefined;

  // A first-time owner looks for "add a customer", not "ship": until the list has a few, that leads.
  const fewCustomers = isC && q.data !== undefined && q.data.length < FEW_CUSTOMERS;
  const newShipment = { label: 'משלוח חדש', icon: <Truck className="size-4" />, onClick: () => openShip(null) };
  const newPartner = { label: newLabel, icon: <Plus className="size-4" />, onClick: () => setCreating('') };

  const showLane = !t.query && !kindF && !dormantF && !restockF;

  return (
    <div className="page-mid">
      <PageHeader
        title={title}
        meta={meta}
        primary={
          isC
            ? fewCustomers
              ? newPartner
              : newShipment
            : phone
              ? newPartner
              : { label: 'קבלה חדשה', icon: <ArrowDownToLine className="size-4" />, onClick: () => navigate('/receipts/new') }
        }
        secondary={
          fewCustomers ? (
            <Button icon={<Truck className="size-4" />} onClick={() => openShip(null)}>
              משלוח חדש
            </Button>
          ) : (
            <Button icon={<Plus className="size-4" />} onClick={() => setCreating('')}>
              {newLabel}
            </Button>
          )
        }
        overflow={[
          ...(isC && phone
            ? [
                fewCustomers
                  ? { label: 'משלוח חדש', icon: <Truck className="size-4" />, onSelect: () => openShip(null) }
                  : { label: newLabel, icon: <UserPlus className="size-4" />, onSelect: () => setCreating('') },
              ]
            : []),
          { label: 'ייצוא CSV', icon: <Download className="size-4" />, onSelect: exportCsv, disabled: !rows?.length },
        ]}
      />
      {showLane &&
        (isC ? (
          <DueLane customers={(q.data ?? []) as Customer[]} rhythms={rhythms} onShip={(c) => openShip(c.id)} />
        ) : (
          <RestockLane suppliers={(q.data ?? []) as Supplier[]} restock={restock} onOpen={(href) => navigate(href)} />
        ))}
      <DataTable
        label={title}
        rows={rows}
        columns={columns}
        rowKey={(p) => p.id}
        state={t}
        search={{ placeholder: isC ? 'שם לקוח, איש קשר או טלפון' : 'שם ספק, איש קשר או טלפון', label: 'סינון לפי שם' }}
        toolbarInline
        toolbar={
          isC ? (
            // The kind chips and the dormant chip share one strip, so the whole row scrolls (with edge fades) on a phone.
            <ChipStrip>
              <div role="group" aria-label="סוג לקוח" className="contents">
                {[{ value: null, label: 'הכול' }, ...Object.entries(CUSTOMER_KIND).map(([k, v]) => ({ value: k as string | null, label: v }))].map((f) => (
                  <FilterChip
                    key={f.value ?? 'all'}
                    active={(kindF ?? null) === f.value}
                    onClick={() => t.setFilter('kind', (kindF ?? null) === f.value && f.value !== null ? null : f.value)}
                  >
                    {f.label}
                  </FilterChip>
                ))}
              </div>
              <span className="h-5 w-px shrink-0 bg-line max-sm:hidden" aria-hidden />
              <FilterChip
                active={dormantF}
                count={activity.loading ? undefined : dormantCount}
                title={`לקוחות שהזמינו בעבר ולא הזמינו ${DORMANT_DAYS} יום או יותר`}
                onClick={() => t.setFilter('dormant', dormantF ? null : '1')}
              >
                {DORMANT_LABEL}
              </FilterChip>
            </ChipStrip>
          ) : (
            <FilterChip
              active={restockF}
              count={activity.loading || items.isLoading ? undefined : restockCount}
              title="ספקים שמוצרים שהם סיפקו נגמרו או ירדו מתחת לנקודת ההזמנה"
              onClick={() => t.setFilter('restock', restockF ? null : '1')}
            >
              צריך להזמין מהם
            </FilterChip>
          )
        }
        loading={q.isLoading}
        error={q.error}
        onRetry={() => q.refetch()}
        empty={`עוד אין ${title}.`}
        emptyAction={createButton()}
        noResults={t.query ? `אין ${title} בשם „${t.query}”.` : `אין ${title} שמתאימים לסינון.`}
        noResultsAction={createButton(t.query)}
        onRowClick={(p) => navigate(`/${kind}s/${p.id}`)}
        rowClassName={(p) => (p.is_active ? undefined : 'text-ink-3 [&_td]:text-ink-3 [&_.font-medium]:font-normal')}
      />
      <PartnerForm kind={kind} open={creating !== null} onOpenChange={(o) => !o && setCreating(null)} initialName={creating ?? ''} />
      {isC && (
        <ShipDock
          open={ship.open}
          customerId={ship.customerId}
          onOpenChange={(o) => setShip((s) => ({ ...s, open: o }))}
          onPosted={(id) => setFresh(id)}
        />
      )}
    </div>
  );
}

/* ═══ Create / edit form ═════════════════════════════════════════════ */

type FormValues = {
  name: string;
  kind: Customer['kind'];
  payment_terms: NonNullable<Customer['payment_terms']>;
  tax_id: string;
  lead_time_days: string;
  contact_name: string;
  contact_phone: string;
  contact_email: string;
};
type FieldKey = keyof FormValues;

function validate(f: FormValues, kind: Kind): Partial<Record<FieldKey, string>> {
  const e: Partial<Record<FieldKey, string>> = {};
  if (!f.name.trim()) e.name = 'הזן שם';
  if (kind === 'customer' && f.tax_id.trim() && !validTaxId(f.tax_id.trim())) e.tax_id = 'מספר ח.פ. לא תקין';
  if (kind === 'supplier' && !/^\d{1,4}$/.test(f.lead_time_days.trim())) e.lead_time_days = 'הזן מספר ימים שלם';
  if (f.contact_phone.trim() && !validPhone(f.contact_phone.trim())) e.contact_phone = 'מספר טלפון לא תקין';
  if (f.contact_email.trim() && !validEmail(f.contact_email.trim())) e.contact_email = 'כתובת דוא״ל לא תקינה';
  return e;
}

/** Server field names (last part of `loc`) → form fields. */
const SERVER_FIELD: Record<string, FieldKey> = { phone: 'contact_phone', email: 'contact_email' };
const FIELD_ID: Record<FieldKey, string> = {
  name: 'p-name',
  kind: 'p-kind',
  payment_terms: 'p-terms',
  tax_id: 'p-tax',
  lead_time_days: 'p-lead',
  contact_name: 'p-cn',
  contact_phone: 'p-cp',
  contact_email: 'p-ce',
};

/**
 * One form for create and edit (G-4): errors on blur once a field was changed, a sticky actions
 * bar, Ctrl+S / Ctrl+Enter to save, and a question before closing or leaving with changes.
 */
function PartnerForm({
  kind,
  open,
  onOpenChange,
  partner,
  initialName = '',
}: {
  kind: Kind;
  open: boolean;
  onOpenChange: (o: boolean) => void;
  partner?: Partner;
  initialName?: string;
}) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const formRef = useRef<HTMLFormElement>(null);
  const c = partner as Customer | undefined;
  const s = partner as Supplier | undefined;
  const contact = partner ? primaryContact(partner) : undefined;
  const init = useMemo<FormValues>(
    () => ({
      name: partner?.name ?? initialName,
      kind: c?.kind ?? 'municipality',
      payment_terms: c?.payment_terms ?? 'net60',
      tax_id: c?.tax_id ?? '',
      lead_time_days: String(s?.lead_time_days ?? 7),
      contact_name: contact?.name ?? '',
      contact_phone: contact?.phone ?? '',
      contact_email: contact?.email ?? '',
    }),
    [partner, c, s, contact, initialName],
  );
  const [f, setF] = useState(init);
  const [err, setErr] = useState<Partial<Record<FieldKey, string>>>({});
  const [touched, setTouched] = useState<Partial<Record<FieldKey, boolean>>>({});
  const [askClose, setAskClose] = useState(false);
  useEffect(() => {
    if (open) {
      setF(init);
      setErr({});
      setTouched({});
    }
  }, [open, init]);
  const dirty = JSON.stringify(f) !== JSON.stringify(init);

  const set = (k: FieldKey) => (e: { target: { value: string } }) => {
    const next = { ...f, [k]: e.target.value };
    setF(next);
    setTouched((x) => ({ ...x, [k]: true }));
    // A shown error clears as soon as the value is fixed; new errors wait for blur.
    if (err[k] && !validate(next, kind)[k]) setErr((x) => ({ ...x, [k]: undefined }));
  };
  const blur = (k: FieldKey) => () => {
    if (touched[k]) setErr((x) => ({ ...x, [k]: validate(f, kind)[k] }));
  };
  const fieldProps = (k: FieldKey) => ({ value: f[k], onChange: set(k), onBlur: blur(k), invalid: Boolean(err[k]), 'aria-describedby': err[k] ? `${FIELD_ID[k]}-err` : undefined });

  const save = useMutation({
    mutationFn: (): Promise<{ id: string }> => {
      const others = partner ? partner.contacts.filter((x) => x !== contact) : [];
      const contacts = f.contact_name.trim()
        ? [
            {
              ...(contact ?? {}),
              name: f.contact_name.trim(),
              phone: f.contact_phone.trim() || null,
              email: f.contact_email.trim() || null,
              is_primary: true,
            },
            ...others,
          ]
        : others;
      if (kind === 'customer') {
        const body = { name: f.name.trim(), kind: f.kind, payment_terms: f.payment_terms, tax_id: f.tax_id.trim() || null, contacts };
        return (partner
          ? unwrap(api.PATCH('/api/v1/customers/{customer_id}', { params: { path: { customer_id: partner.id } }, body: body as never }))
          : unwrap(api.POST('/api/v1/customers', { body: body as never }))) as Promise<{ id: string }>;
      }
      const body = { name: f.name.trim(), lead_time_days: Number.parseInt(f.lead_time_days.trim(), 10) || 0, contacts };
      return (partner
        ? unwrap(api.PATCH('/api/v1/suppliers/{supplier_id}', { params: { path: { supplier_id: partner.id } }, body: body as never }))
        : unwrap(api.POST('/api/v1/suppliers', { body: body as never }))) as Promise<{ id: string }>;
    },
    onSuccess: (p) => {
      qc.invalidateQueries({ queryKey: kind === 'customer' ? qk.customers : qk.suppliers });
      qc.invalidateQueries({ queryKey: ['audit', kind, p.id] });
      toast.success(partner ? 'הפרטים נשמרו' : kind === 'customer' ? 'הלקוח נוסף' : 'הספק נוסף');
      onOpenChange(false);
      if (!partner) navigate(`/${kind}s/${p.id}`);
    },
    onError: (e) => {
      if (e instanceof ApiError && e.problem?.errors?.length) {
        const m: Partial<Record<FieldKey, string>> = {};
        e.problem.errors.forEach((x) => {
          const k = String(x.loc[x.loc.length - 1]);
          m[SERVER_FIELD[k] ?? (k as FieldKey)] = x.message_he;
        });
        setErr(m);
      }
      toast.error(e instanceof ApiError ? e.userMessage : 'השמירה נכשלה.');
    },
  });

  // Leaving the page (a link, Back) while the form holds changes asks first.
  const guard = useUnsavedGuard(open && dirty && !save.isPending);
  useHotkeys(
    { 'mod+s': () => formRef.current?.requestSubmit(), 'mod+enter': () => formRef.current?.requestSubmit() },
    { enabled: open && !askClose },
  );

  const requestClose = (o: boolean) => {
    if (o) return onOpenChange(true);
    if (dirty && !save.isPending) setAskClose(true);
    else onOpenChange(false);
  };

  const submit = () => {
    if (save.isPending) return;
    const e = validate(f, kind);
    const first = (Object.keys(e) as FieldKey[])[0];
    if (first) {
      setErr(e);
      document.getElementById(FIELD_ID[first])?.focus();
      return;
    }
    save.mutate();
  };

  const contactHint =
    !f.contact_name.trim() && (f.contact_phone.trim() || f.contact_email.trim()) ? 'בלי שם, הטלפון והדוא״ל לא יישמרו' : undefined;

  return (
    <>
      <Modal open={open} onOpenChange={requestClose} title={partner ? `עריכת ${partner.name}` : kind === 'customer' ? 'לקוח חדש' : 'ספק חדש'}>
        <form
          ref={formRef}
          className="grid gap-4 sm:grid-cols-2"
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
          noValidate
        >
          <Field label="שם" htmlFor="p-name" required error={err.name} className="sm:col-span-2">
            <Input id="p-name" {...fieldProps('name')} placeholder={kind === 'customer' ? 'עיריית חולון' : 'פלסטופק'} />
          </Field>
          {kind === 'customer' ? (
            <>
              <Field label="סוג" htmlFor="p-kind">
                <Select id="p-kind" value={f.kind} onChange={set('kind')}>
                  {Object.entries(CUSTOMER_KIND).map(([k, v]) => (
                    <option key={k} value={k}>
                      {v}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="תנאי תשלום" htmlFor="p-terms">
                <Select id="p-terms" value={f.payment_terms} onChange={set('payment_terms')}>
                  {Object.entries(PAYMENT_TERMS).map(([k, v]) => (
                    <option key={k} value={k}>
                      {v}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="ח.פ. / ע.מ." htmlFor="p-tax" error={err.tax_id} hint="9 ספרות, נבדק בספרת ביקורת">
                <Input id="p-tax" numeric {...fieldProps('tax_id')} />
              </Field>
            </>
          ) : (
            <Field label="זמן אספקה" htmlFor="p-lead" error={err.lead_time_days} hint="מה שהספק מתחייב לו">
              <Input id="p-lead" numeric suffix="ימים" {...fieldProps('lead_time_days')} />
            </Field>
          )}
          <div className="mt-2 border-t border-line pt-4 text-title-s font-semibold sm:col-span-2">איש קשר</div>
          <Field label="שם" htmlFor="p-cn" hint={contactHint}>
            <Input id="p-cn" {...fieldProps('contact_name')} placeholder="מחלקת רכש" />
          </Field>
          <Field label="טלפון" htmlFor="p-cp" error={err.contact_phone}>
            <Input id="p-cp" type="tel" dir="ltr" className="text-end" {...fieldProps('contact_phone')} />
          </Field>
          <Field label="דוא״ל" htmlFor="p-ce" error={err.contact_email} className="sm:col-span-2">
            <Input id="p-ce" type="email" dir="ltr" className="text-end" {...fieldProps('contact_email')} />
          </Field>
          {/* Sticky actions bar (G-4): stays at the bottom of the dialog while it scrolls. */}
          <div className="sticky -bottom-6 z-10 -mx-6 -mb-6 mt-2 flex flex-wrap items-center gap-2 border-t border-line bg-paper px-6 py-3 sm:col-span-2">
            <span className="me-auto text-[12.5px] text-ink-3" aria-live="polite">
              {dirty ? 'יש שינויים שלא נשמרו · ' : ''}
              <span className="hidden sm:inline">
                <Kbd>Ctrl</Kbd>+<Kbd>S</Kbd> לשמירה
              </span>
            </span>
            <ModalClose asChild>
              <Button type="button" variant="quiet">
                ביטול
              </Button>
            </ModalClose>
            <Button type="submit" variant="primary" loading={save.isPending}>
              {partner ? 'שמור פרטים' : kind === 'customer' ? 'הוסף לקוח' : 'הוסף ספק'}
            </Button>
          </div>
        </form>
      </Modal>
      <ConfirmDialog
        open={askClose}
        onOpenChange={setAskClose}
        title="לסגור בלי לשמור?"
        body="יש בטופס שינויים שלא נשמרו. אם תסגור עכשיו הם יאבדו."
        confirm="סגור בלי לשמור"
        tone="danger"
        onConfirm={() => {
          setAskClose(false);
          onOpenChange(false);
        }}
      />
      <UnsavedChangesDialog guard={guard} />
    </>
  );
}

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
