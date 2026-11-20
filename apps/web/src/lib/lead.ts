import { site } from '../content/site.ts';

export type Lead = { name: string; contact: string; note: string };
export type LeadErrors = Partial<Record<keyof Lead, string>>;

const isEmail = (v: string) => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v);
const isPhone = (v: string) => /^[\d\s+\-()]+$/.test(v) && v.replace(/\D/g, '').length >= 9;

export function validate(lead: Lead): LeadErrors {
  const errors: LeadErrors = {};
  if (!lead.name.trim()) errors.name = 'כתבו את שמכם.';
  const contact = lead.contact.trim();
  if (!contact) errors.contact = 'כתבו טלפון או אימייל, כדי שנוכל לחזור אליכם.';
  else if (!isEmail(contact) && !isPhone(contact)) errors.contact = 'זה לא נראה כמו טלפון או אימייל. לדוגמה: 050-1234567';
  return errors;
}

/** The request as plain text, for the WhatsApp and email routes. */
export function leadText(lead: Lead): string {
  const lines = [`בקשה להצעת מחיר מהאתר של ${site.name}`, `שם: ${lead.name.trim()}`, `${isEmail(lead.contact.trim()) ? 'אימייל' : 'טלפון'}: ${lead.contact.trim()}`];
  if (lead.note.trim()) lines.push(`מה צריך: ${lead.note.trim()}`);
  return lines.join('\n');
}

export const whatsappUrl = (text: string) => `https://wa.me/${site.whatsapp}?text=${encodeURIComponent(text)}`;
export const whatsappHello = () => whatsappUrl(`שלום, אשמח לקבל הצעת מחיר מ${site.name}.`);
export const mailtoUrl = (text: string) => `mailto:${site.email}?subject=${encodeURIComponent('בקשה להצעת מחיר')}&body=${encodeURIComponent(text)}`;

/** Set when the backend's POST /api/v1/public/leads exists; until then requests go by WhatsApp or email. */
export const leadsUrl = process.env.NEXT_PUBLIC_LEADS_URL || '';

export async function postLead(lead: Lead, honeypot: string): Promise<void> {
  const contact = lead.contact.trim();
  const res = await fetch(leadsUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': crypto.randomUUID() },
    body: JSON.stringify({
      kind: 'rfq',
      name: lead.name.trim(),
      email: isEmail(contact) ? contact : null,
      phone: isEmail(contact) ? null : contact,
      note: lead.note.trim() || null,
      website: honeypot,
    }),
  });
  if (!res.ok) throw new Error(`lead ${res.status}`);
}
