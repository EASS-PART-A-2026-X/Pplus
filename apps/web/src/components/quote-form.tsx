'use client';

import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { leadText, leadsUrl, mailtoUrl, postLead, validate, whatsappUrl, type Lead, type LeadErrors } from '@/lib/lead';
import { Check, Mail } from './icons';
import { PRODUCT_EVENT } from './product-grid';

type Sent = { via: 'api' | 'whatsapp' | 'email'; url: string | null };

/** Three fields. Every extra field costs requests; size and quantity can come in the reply. */
export function QuoteForm() {
  const uid = useId();
  const form = useRef<HTMLFormElement>(null);
  const done = useRef<HTMLDivElement>(null);
  const [v, setV] = useState<Lead & { website: string }>({ name: '', contact: '', note: '', website: '' });
  const [errors, setErrors] = useState<LeadErrors>({});
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [sent, setSent] = useState<Sent | null>(null);

  // A product card was tapped: name it in the request and put the cursor after it.
  useEffect(() => {
    const onProduct = (e: Event) => {
      const name = (e as CustomEvent<string>).detail;
      setSent(null);
      setV((prev) => ({ ...prev, note: `${name}. מידה וכמות: ` }));
      setTimeout(() => {
        const note = form.current?.querySelector<HTMLTextAreaElement>('[name="note"]');
        note?.focus({ preventScroll: true });
        note?.setSelectionRange(note.value.length, note.value.length);
      }, 50);
    };
    window.addEventListener(PRODUCT_EVENT, onProduct);
    return () => window.removeEventListener(PRODUCT_EVENT, onProduct);
  }, []);

  useEffect(() => {
    if (sent) done.current?.focus();
  }, [sent]);

  const field = (name: 'name' | 'contact' | 'note' | 'website') => ({
    name,
    value: v[name],
    onChange: (e: { target: { value: string } }) => {
      setV((prev) => ({ ...prev, [name]: e.target.value }));
      if (name !== 'website' && errors[name]) setErrors((prev) => ({ ...prev, [name]: undefined }));
    },
  });

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const via = ((e.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null)?.value ?? 'api';
    const found = validate(v);
    setErrors(found);
    const first = (['name', 'contact'] as const).find((k) => found[k]);
    if (first) {
      form.current?.querySelector<HTMLElement>(`[name="${first}"]`)?.focus();
      return;
    }
    // Honeypot: bots fill the hidden field. Answer as if it worked and send nothing.
    if (v.website) {
      setSent({ via: 'api', url: null });
      return;
    }
    const text = leadText(v);
    if (via === 'whatsapp' || via === 'email') {
      const url = via === 'whatsapp' ? whatsappUrl(text) : mailtoUrl(text);
      if (via === 'whatsapp') window.open(url, '_blank', 'noopener');
      else window.location.href = url;
      setSent({ via, url });
      return;
    }
    setBusy(true);
    setFailed(false);
    try {
      await postLead(v, v.website);
      setSent({ via: 'api', url: null });
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }

  if (sent) {
    return (
      <div ref={done} tabIndex={-1} role="status" className="rounded-m border border-bag bg-bag-tint p-6 outline-none">
        <p className="flex items-center gap-2 text-title font-semibold">
          <Check className="text-bag" />
          {sent.via === 'api' ? 'הבקשה התקבלה' : sent.via === 'whatsapp' ? 'נשאר רק ללחוץ ״שלח״ בוואטסאפ' : 'נשאר רק ללחוץ ״שלח״ במייל'}
        </p>
        <p className="mt-2">{sent.via === 'api' ? 'נחזור אליכם עם הצעת מחיר.' : 'ההודעה כבר כתובה עם הפרטים שמילאתם.'}</p>
        {sent.via !== 'api' ? (
          <div className="mt-4 flex flex-wrap gap-3">
            {sent.url ? (
              <a href={sent.url} target={sent.via === 'whatsapp' ? '_blank' : undefined} rel="noopener noreferrer" className="btn btn-secondary">
                לא נפתח? פתחו שוב
              </a>
            ) : null}
            <button type="button" className="btn btn-secondary" onClick={() => setSent(null)}>
              חזרה לטופס
            </button>
          </div>
        ) : null}
      </div>
    );
  }

  const describe = (name: 'name' | 'contact') => ({ 'aria-invalid': errors[name] ? true : undefined, 'aria-describedby': errors[name] ? `${uid}-${name}-err` : undefined });
  const error = (name: 'name' | 'contact') =>
    errors[name] ? (
      <p id={`${uid}-${name}-err`} className="error">
        {errors[name]}
      </p>
    ) : null;

  return (
    <form ref={form} onSubmit={onSubmit} noValidate className="grid gap-4">
      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <label htmlFor={`${uid}-name`} className="label">
            שם
          </label>
          <input id={`${uid}-name`} autoComplete="name" className="input" {...field('name')} {...describe('name')} />
          {error('name')}
        </div>
        <div>
          <label htmlFor={`${uid}-contact`} className="label">
            טלפון או אימייל
          </label>
          <input id={`${uid}-contact`} dir="auto" autoComplete="tel" className="input" {...field('contact')} {...describe('contact')} />
          {error('contact')}
        </div>
      </div>
      <div>
        <label htmlFor={`${uid}-note`} className="label">
          מה אתם צריכים? <span className="font-normal text-ink-2">(לא חובה)</span>
        </label>
        <textarea id={`${uid}-note`} rows={3} maxLength={1000} className="input" {...field('note')} />
      </div>

      {/* Honeypot: hidden from people and from assistive technology. */}
      <div aria-hidden="true" className="hidden">
        <input tabIndex={-1} autoComplete="off" {...field('website')} />
      </div>

      {failed ? (
        <p role="alert" className="rounded-m border border-danger bg-danger-tint p-4 font-medium">
          השליחה נכשלה, והפרטים נשמרו בטופס. נסו שוב, או שלחו את אותה בקשה בוואטסאפ.
        </p>
      ) : null}

      <div className="flex flex-wrap gap-3">
        {leadsUrl ? (
          <button type="submit" value="api" disabled={busy} className="btn btn-primary btn-l">
            {busy ? 'שולח…' : failed ? 'נסו שוב' : 'שלחו בקשה'}
          </button>
        ) : null}
        {!leadsUrl || failed ? (
          <>
            <button type="submit" value="whatsapp" className={`btn btn-l ${leadsUrl ? 'btn-secondary' : 'btn-primary'}`}>
              שלחו בוואטסאפ
            </button>
            <button type="submit" value="email" className="btn btn-secondary btn-l">
              <Mail size={18} />
              שלחו במייל
            </button>
          </>
        ) : null}
      </div>
      <p className="text-body-s text-ink-2">בלי התחייבות. הפרטים משמשים רק כדי לחזור אליכם.</p>
    </form>
  );
}
