import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Plus, Search } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { toast } from 'sonner';
import { api, ApiError, unwrap, type Customer, type Supplier } from '@/api/client';
import { qk, useCustomers, useDocuments, useSuppliers } from '@/api/hooks';
import { Modal, ModalClose } from '@/components/overlay';
import { Button, Chip, EmptyState, ErrorState, Field, FilterChip, Input, PageHeader, Select, Skeleton } from '@/components/ui';
import { fmtDate, fmtWhen } from '@/lib/format';
import { CUSTOMER_KIND, DOC_KIND, PAYMENT_TERMS } from '@/lib/labels';
import { StatusChip } from './documents';

type Kind = 'customer' | 'supplier';

/* ═══ Lists ═══════════════════════════════════════════════════════════ */

export const CustomersPage = () => <PartnerList kind="customer" />;
export const SuppliersPage = () => <PartnerList kind="supplier" />;

function PartnerList({ kind }: { kind: Kind }) {
  const customers = useCustomers();
  const suppliers = useSuppliers();
  const q = kind === 'customer' ? customers : suppliers;
  const navigate = useNavigate();
  const [text, setText] = useState('');
  const [type, setType] = useState<string>('all');
  const [creating, setCreating] = useState(false);
  // Last activity per partner from the newest documents.
  const docs = useDocuments({ kind: kind === 'customer' ? 'shipment' : 'receipt', status: 'posted' });
  const last = useMemo(() => {
    const m = new Map<string, { at: string; n: number }>();
    docs.data?.pages
      .flatMap((p) => p.items)
      .forEach((d) => {
        if (!d.partner_id) return;
        const cur = m.get(d.partner_id);
        m.set(d.partner_id, { at: !cur || d.occurred_at > cur.at ? d.occurred_at : cur.at, n: (cur?.n ?? 0) + 1 });
      });
    return m;
  }, [docs.data]);

  const rows = ((q.data ?? []) as (Customer | Supplier)[])
    .filter((p) => !text.trim() || p.name.includes(text.trim()))
    .filter((p) => type === 'all' || (p as Customer).kind === type)
    .sort((a, b) => (last.get(b.id)?.at ?? '').localeCompare(last.get(a.id)?.at ?? '') || a.name.localeCompare(b.name, 'he'));

  const title = kind === 'customer' ? 'לקוחות' : 'ספקים';
  return (
    <div className="page-mid">
      <PageHeader
        title={title}
        meta={q.data ? `${q.data.length} ${title}` : undefined}
        actions={
          <Button variant="primary" icon={<Plus className="size-4" />} onClick={() => setCreating(true)}>
            {kind === 'customer' ? 'לקוח חדש' : 'ספק חדש'}
          </Button>
        }
      />
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <div className="relative w-full sm:w-72">
          <Search className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-ink-2" aria-hidden />
          <Input
            data-page-filter
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder={kind === 'customer' ? 'שם לקוח' : 'שם ספק'}
            aria-label="סינון לפי שם"
            className="ps-9"
          />
        </div>
        {kind === 'customer' && (
          <div className="flex flex-wrap gap-2" role="group" aria-label="סוג לקוח">
            <FilterChip active={type === 'all'} onClick={() => setType('all')}>
              הכול
            </FilterChip>
            {Object.entries(CUSTOMER_KIND).map(([k, v]) => (
              <FilterChip key={k} active={type === k} onClick={() => setType(k)}>
                {v}
              </FilterChip>
            ))}
          </div>
        )}
      </div>
      {q.error ? (
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      ) : q.isLoading ? (
        <Skeleton className="h-64" />
      ) : !rows.length ? (
        <EmptyState
          text={text ? `אין ${title} בשם „${text}”.` : `עוד אין ${title}.`}
          action={
            <Button variant="primary" onClick={() => setCreating(true)}>
              {kind === 'customer' ? 'לקוח חדש' : 'ספק חדש'}
            </Button>
          }
        />
      ) : (
        <div className="overflow-x-auto">
          <table className="dt min-w-[720px]">
            <thead>
              <tr>
                <th scope="col">שם</th>
                <th scope="col">{kind === 'customer' ? 'סוג' : 'זמן אספקה'}</th>
                {kind === 'customer' && <th scope="col">תנאי תשלום</th>}
                <th scope="col">איש קשר</th>
                <th scope="col">{kind === 'customer' ? 'משלוח אחרון' : 'קבלה אחרונה'}</th>
                <th scope="col" className="num">
                  ב-100 המסמכים האחרונים
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((p) => {
                const c = p as Customer;
                const s = p as Supplier;
                const contact = p.contacts.find((x) => x.is_primary) ?? p.contacts[0];
                const l = last.get(p.id);
                return (
                  <tr key={p.id} data-href tabIndex={0} onClick={() => navigate(`/${kind}s/${p.id}`)} onKeyDown={(e) => e.key === 'Enter' && navigate(`/${kind}s/${p.id}`)}>
                    <td className="font-medium">
                      {p.name}
                      {!p.is_active && (
                        <span className="ms-2">
                          <Chip>לא פעיל</Chip>
                        </span>
                      )}
                    </td>
                    <td className="text-ink-2">{kind === 'customer' ? CUSTOMER_KIND[c.kind] : `${s.lead_time_days} ימים`}</td>
                    {kind === 'customer' && <td className="text-ink-2">{c.payment_terms ? PAYMENT_TERMS[c.payment_terms] : '—'}</td>}
                    <td className="text-ink-2">
                      {contact ? (
                        <>
                          {contact.name}
                          {contact.phone && <span className="ltr tnum ms-2 text-ink-3">{contact.phone}</span>}
                        </>
                      ) : (
                        '—'
                      )}
                    </td>
                    <td className="tnum text-ink-2">{l ? fmtWhen(l.at) : '—'}</td>
                    <td className="num">{l?.n ?? 0}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <PartnerForm kind={kind} open={creating} onOpenChange={setCreating} />
    </div>
  );
}

/* ═══ Create / edit form ═════════════════════════════════════════════ */

function PartnerForm({
  kind,
  open,
  onOpenChange,
  partner,
}: {
  kind: Kind;
  open: boolean;
  onOpenChange: (o: boolean) => void;
  partner?: Customer | Supplier;
}) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const c = partner as Customer | undefined;
  const s = partner as Supplier | undefined;
  const contact = partner?.contacts[0];
  const init = useMemo(
    () => ({
      name: partner?.name ?? '',
      kind: c?.kind ?? 'municipality',
      payment_terms: c?.payment_terms ?? 'net60',
      tax_id: c?.tax_id ?? '',
      lead_time_days: String(s?.lead_time_days ?? 7),
      contact_name: contact?.name ?? '',
      contact_phone: contact?.phone ?? '',
      contact_email: contact?.email ?? '',
    }),
    [partner, c, s, contact],
  );
  const [f, setF] = useState(init);
  const [err, setErr] = useState<Record<string, string>>({});
  useEffect(() => {
    if (open) {
      setF(init);
      setErr({});
    }
  }, [open, init]);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF((x) => ({ ...x, [k]: e.target.value }));

  const save = useMutation({
    mutationFn: (): Promise<{ id: string }> => {
      const contacts = f.contact_name.trim()
        ? [{ name: f.contact_name.trim(), phone: f.contact_phone.trim() || null, email: f.contact_email.trim() || null, is_primary: true }]
        : [];
      if (kind === 'customer') {
        const body = { name: f.name.trim(), kind: f.kind, payment_terms: f.payment_terms, tax_id: f.tax_id.trim() || null, contacts };
        return (partner
          ? unwrap(api.PATCH('/api/v1/customers/{customer_id}', { params: { path: { customer_id: partner.id } }, body: body as never }))
          : unwrap(api.POST('/api/v1/customers', { body: body as never }))) as Promise<{ id: string }>;
      }
      const body = { name: f.name.trim(), lead_time_days: Number(f.lead_time_days) || 0, contacts };
      return (partner
        ? unwrap(api.PATCH('/api/v1/suppliers/{supplier_id}', { params: { path: { supplier_id: partner.id } }, body: body as never }))
        : unwrap(api.POST('/api/v1/suppliers', { body: body as never }))) as Promise<{ id: string }>;
    },
    onSuccess: (p) => {
      qc.invalidateQueries({ queryKey: kind === 'customer' ? qk.customers : qk.suppliers });
      toast.success(partner ? 'הפרטים נשמרו' : kind === 'customer' ? 'הלקוח נוסף' : 'הספק נוסף');
      onOpenChange(false);
      if (!partner) navigate(`/${kind}s/${p.id}`);
    },
    onError: (e) => {
      if (e instanceof ApiError && e.problem?.errors?.length) {
        const m: Record<string, string> = {};
        e.problem.errors.forEach((x) => (m[String(x.loc[x.loc.length - 1])] = x.message_he));
        setErr(m);
      }
      toast.error(e instanceof ApiError ? e.userMessage : 'השמירה נכשלה.');
    },
  });

  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      title={partner ? `עריכת ${partner.name}` : kind === 'customer' ? 'לקוח חדש' : 'ספק חדש'}
    >
      <form
        className="grid gap-4 sm:grid-cols-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (!f.name.trim()) return setErr({ name: 'הזן שם' });
          save.mutate();
        }}
        noValidate
      >
        <Field label="שם" htmlFor="p-name" required error={err.name} className="sm:col-span-2">
          <Input id="p-name" value={f.name} onChange={set('name')} invalid={!!err.name} placeholder={kind === 'customer' ? 'עיריית חולון' : 'פלסטופק'} />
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
              <Input id="p-tax" numeric value={f.tax_id} onChange={set('tax_id')} invalid={!!err.tax_id} />
            </Field>
          </>
        ) : (
          <Field label="זמן אספקה" htmlFor="p-lead">
            <Input id="p-lead" numeric value={f.lead_time_days} onChange={set('lead_time_days')} suffix="ימים" />
          </Field>
        )}
        <div className="sm:col-span-2 mt-2 border-t border-line pt-4 text-title-s font-semibold">איש קשר</div>
        <Field label="שם" htmlFor="p-cn">
          <Input id="p-cn" value={f.contact_name} onChange={set('contact_name')} placeholder="מחלקת רכש" />
        </Field>
        <Field label="טלפון" htmlFor="p-cp">
          <Input id="p-cp" type="tel" dir="ltr" className="text-end" value={f.contact_phone} onChange={set('contact_phone')} />
        </Field>
        <Field label="דוא״ל" htmlFor="p-ce" className="sm:col-span-2">
          <Input id="p-ce" type="email" dir="ltr" className="text-end" value={f.contact_email} onChange={set('contact_email')} />
        </Field>
        <div className="mt-2 flex flex-row-reverse justify-start gap-2 sm:col-span-2">
          <Button type="submit" variant="primary" loading={save.isPending}>
            {partner ? 'שמור פרטים' : kind === 'customer' ? 'הוסף לקוח' : 'הוסף ספק'}
          </Button>
          <ModalClose asChild>
            <Button type="button" variant="quiet">
              ביטול
            </Button>
          </ModalClose>
        </div>
      </form>
    </Modal>
  );
}

/* ═══ One partner: details and history (02 §7.7) ═════════════════════ */

export const CustomerPage = () => <PartnerPage kind="customer" />;
export const SupplierPage = () => <PartnerPage kind="supplier" />;

function PartnerPage({ kind }: { kind: Kind }) {
  const { id } = useParams();
  const navigate = useNavigate();
  const customers = useCustomers();
  const suppliers = useSuppliers();
  const list = kind === 'customer' ? customers : suppliers;
  const p = (list.data as (Customer | Supplier)[] | undefined)?.find((x) => x.id === id);
  const docs = useDocuments({ partner_id: id }, Boolean(id));
  const rows = docs.data?.pages.flatMap((x) => x.items) ?? [];
  const [editing, setEditing] = useState(false);

  if (list.error) return <ErrorState error={list.error} onRetry={() => list.refetch()} />;
  if (!p) return list.isLoading ? <Skeleton className="h-64" /> : <EmptyState text="הרשומה לא נמצאה." />;
  const c = p as Customer;
  const s = p as Supplier;
  const posted = rows.filter((d) => d.status === 'posted');

  const facts: [string, React.ReactNode][] =
    kind === 'customer'
      ? [
          ['סוג', CUSTOMER_KIND[c.kind]],
          ['תנאי תשלום', c.payment_terms ? PAYMENT_TERMS[c.payment_terms] : '—'],
          ['ח.פ.', c.tax_id ? <span className="ltr tnum">{c.tax_id}</span> : '—'],
          ['משלוחים', posted.length],
        ]
      : [
          ['זמן אספקה', `${s.lead_time_days} ימים`],
          ['קבלות', posted.length],
          ['אחרונה', posted[0] ? fmtDate(posted[0].occurred_at) : '—'],
        ];

  return (
    <div className="page-mid">
      <PageHeader
        back={
          <Link to={`/${kind}s`} className="mb-1 inline-block text-[13px] text-ink-2 hover:text-ink">
            {kind === 'customer' ? 'לקוחות' : 'ספקים'}
          </Link>
        }
        title={p.name}
        actions={
          <>
            <Button onClick={() => setEditing(true)}>ערוך פרטים</Button>
            <Button variant="primary" onClick={() => navigate(kind === 'customer' ? '/shipments/new' : '/receipts/new')}>
              {kind === 'customer' ? 'משלוח ללקוח' : 'קבלה מהספק'}
            </Button>
          </>
        }
      />
      <dl className="mb-8 grid grid-cols-2 overflow-hidden rounded-m border border-line sm:grid-cols-4">
        {facts.map(([k, v]) => (
          <div key={k} className="border-line px-5 py-4 [&:not(:last-child)]:border-e">
            <dt className="text-[13px] text-ink-2">{k}</dt>
            <dd className="mt-1 text-[17px] font-medium">{v}</dd>
          </div>
        ))}
      </dl>
      {p.contacts.length > 0 && (
        <section className="mb-8">
          <h2 className="mb-2 text-title-s font-semibold">אנשי קשר</h2>
          <ul className="divide-y divide-line border-y border-line">
            {p.contacts.map((x, i) => (
              <li key={i} className="flex flex-wrap gap-x-6 gap-y-1 py-2.5 text-[14px]">
                <span className="font-medium">{x.name}</span>
                {x.role && <span className="text-ink-2">{x.role}</span>}
                {x.phone && (
                  <a href={`tel:${x.phone}`} className="ltr tnum text-bag hover:underline">
                    {x.phone}
                  </a>
                )}
                {x.email && (
                  <a href={`mailto:${x.email}`} className="ltr text-bag hover:underline">
                    {x.email}
                  </a>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
      <section>
        <h2 className="mb-3 text-title-s font-semibold">היסטוריה</h2>
        {docs.isLoading ? (
          <Skeleton className="h-40" />
        ) : !rows.length ? (
          <EmptyState text={kind === 'customer' ? 'עוד לא נשלחה סחורה ללקוח הזה.' : 'עוד לא התקבלה סחורה מהספק הזה.'} />
        ) : (
          <table className="dt">
            <thead>
              <tr>
                <th scope="col">מסמך</th>
                <th scope="col">תאריך</th>
                <th scope="col">אסמכתא</th>
                <th scope="col" className="num">
                  שורות
                </th>
                <th scope="col">מצב</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((d) => (
                <tr key={d.id} data-href onClick={() => navigate(`/documents/${d.id}`)}>
                  <td className="font-medium">
                    {DOC_KIND[d.kind].one} <span className="ltr tnum">{d.display_number ?? ''}</span>
                  </td>
                  <td className="tnum text-ink-2">{fmtDate(d.occurred_at)}</td>
                  <td className="text-ink-2">{d.external_ref ? <span className="ltr tnum">{d.external_ref}</span> : '—'}</td>
                  <td className="num">{d.line_count}</td>
                  <td>
                    <StatusChip status={d.status} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
      <PartnerForm kind={kind} open={editing} onOpenChange={setEditing} partner={p} />
    </div>
  );
}

