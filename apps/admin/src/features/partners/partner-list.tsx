import { ArrowDownToLine, Download, Plus, Truck, UserPlus } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { type Customer, type Supplier } from '@/api/client';
import { useAllItems, useCustomers, useSuppliers } from '@/api/hooks';
import { DataTable, useTableRows, useTableState, type Column } from '@/components/data-table';
import { Button, Chip, FilterChip, PageHeader } from '@/components/ui';
import { ChipStrip } from '@/features/partners/chip-strip';
import { usePartnerActivity, WINDOW_DAYS } from '@/features/partners/data';
import { unitTotalsText } from '@/features/partners/products';
import { restockBySupplier, restockHref, restockText, RestockLane, type RestockRow } from '@/features/partners/restock';
import { DueLane, KindGlyph, RhythmStrip, rhythmOf, type Rhythm } from '@/features/partners/rhythm';
import { ShipDock } from '@/features/partners/ship-dock';
import { fmtAgo, isDormant } from '@/features/partners/stats';
import { downloadCsv } from '@/lib/csv';
import { fmtDate } from '@/lib/format';
import { CUSTOMER_KIND, PAYMENT_TERMS } from '@/lib/labels';
import { useMedia } from '@/lib/use-media';
import { type Kind, type Partner, DORMANT_DAYS, DORMANT_LABEL, FEW_CUSTOMERS, byName, primaryContact } from '@/features/partners/shared';
import { PartnerForm } from '@/features/partners/partner-form';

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

