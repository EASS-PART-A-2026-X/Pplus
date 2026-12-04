import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { toast } from 'sonner';
import { api, ApiError, unwrap, type Customer, type Supplier } from '@/api/client';
import { qk } from '@/api/hooks';
import { UnsavedChangesDialog } from '@/components/form-status';
import { ConfirmDialog, Modal, ModalClose } from '@/components/overlay';
import { Button, Field, Input, Kbd, Select } from '@/components/ui';
import { validEmail, validPhone, validTaxId } from '@/features/partners/stats';
import { useHotkeys, useUnsavedGuard } from '@/lib/forms';
import { CUSTOMER_KIND, PAYMENT_TERMS } from '@/lib/labels';
import { type Kind, type Partner, primaryContact } from '@/features/partners/shared';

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
export function PartnerForm({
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

