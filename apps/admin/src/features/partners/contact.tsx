import { Copy, Mail, MessageCircle, Phone } from 'lucide-react';
import type { ReactNode } from 'react';
import { toast } from 'sonner';
import type { Customer } from '@/api/client';
import { IconButton } from '@/components/ui';
import { cx } from '@/lib/cx';
import { telHref, whatsappHref } from './stats';

export type Contact = Customer['contacts'][number];

/** Copies text and says so; falls back to a hidden textarea where the Clipboard API is blocked. */
export async function copyText(text: string, what: string) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    if (!ok) {
      toast.error('ההעתקה נכשלה');
      return;
    }
  }
  toast.success(`${what} הועתק`);
}

/** One contact with tel: / WhatsApp / mailto: links and copy buttons (PRT-4). */
export function ContactRow({ contact }: { contact: Contact }) {
  const wa = contact.phone ? whatsappHref(contact.phone) : null;
  return (
    <li className="flex flex-wrap items-center gap-x-5 gap-y-1.5 py-2.5 text-[14px]" data-testid="contact-row">
      <span className="flex min-w-[10rem] flex-col">
        <span className="font-medium">{contact.name}</span>
        {contact.role && <span className="text-[13px] text-ink-2">{contact.role}</span>}
      </span>
      {contact.phone && (
        <span className="inline-flex items-center gap-1">
          <Phone className="size-4 text-ink-3" aria-hidden />
          <a href={telHref(contact.phone)} className="ltr tnum text-bag hover:underline">
            {contact.phone}
          </a>
          <IconButton size="s" label={`העתק טלפון של ${contact.name}`} onClick={() => void copyText(contact.phone!, 'הטלפון')}>
            <Copy className="size-3.5" />
          </IconButton>
          {wa && (
            <a
              href={wa}
              target="_blank"
              rel="noreferrer"
              aria-label={`WhatsApp ל${contact.name}`}
              title="WhatsApp"
              className="inline-flex size-8 items-center justify-center rounded-s text-ink-2 hover:bg-mist hover:text-ink"
            >
              <MessageCircle className="size-4" aria-hidden />
            </a>
          )}
        </span>
      )}
      {contact.email && (
        <span className="inline-flex items-center gap-1">
          <Mail className="size-4 text-ink-3" aria-hidden />
          <a href={`mailto:${contact.email}`} className="ltr text-bag hover:underline">
            {contact.email}
          </a>
          <IconButton size="s" label={`העתק דוא״ל של ${contact.name}`} onClick={() => void copyText(contact.email!, 'הדוא״ל')}>
            <Copy className="size-3.5" />
          </IconButton>
        </span>
      )}
    </li>
  );
}

/** Big call / WhatsApp / mail buttons for the primary contact, at the top of the card on a phone. */
export function ContactActions({ contact, className }: { contact: Contact; className?: string }) {
  const wa = contact.phone ? whatsappHref(contact.phone) : null;
  const items: { href: string; label: string; icon: ReactNode; external?: boolean }[] = [];
  if (contact.phone) items.push({ href: telHref(contact.phone), label: 'התקשר', icon: <Phone className="size-5" aria-hidden /> });
  if (wa) items.push({ href: wa, label: 'WhatsApp', icon: <MessageCircle className="size-5" aria-hidden />, external: true });
  if (contact.email) items.push({ href: `mailto:${contact.email}`, label: 'שלח מייל', icon: <Mail className="size-5" aria-hidden /> });
  if (!items.length) return null;
  return (
    <nav aria-label={`יצירת קשר עם ${contact.name}`} className={cx('grid gap-2', className)} style={{ gridTemplateColumns: `repeat(${items.length}, minmax(0, 1fr))` }}>
      {items.map((it) => (
        <a
          key={it.label}
          href={it.href}
          target={it.external ? '_blank' : undefined}
          rel={it.external ? 'noreferrer' : undefined}
          className="inline-flex h-12 items-center justify-center gap-2 rounded-s border border-control bg-paper text-[15px] font-medium text-ink hover:bg-mist"
        >
          {it.icon}
          {it.label}
        </a>
      ))}
    </nav>
  );
}
