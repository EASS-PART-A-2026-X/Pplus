/**
 * Business facts shown on the site, taken from the current site (plast-plus.com).
 * A `null` hides the element that would show it; do not fill a gap with a guess.
 */
export const site = {
  name: 'פלסט פלוס',
  legalName: 'פלסט א.ע פלוס בע״מ',
  foundedYear: 1998,

  phone: '09-7658125',
  phone2: '09-7669910',
  email: 'plstplus@013.net',
  address: 'דרך הים 9, אזור התעשייה כפר סבא',

  /**
   * WhatsApp number in international format without "+" (for wa.me links).
   * TODO(owners): the current site lists no WhatsApp number. This is the office line;
   * replace it with the number that actually answers WhatsApp, or the links will fail.
   */
  whatsapp: '97297658125',

  /** Opening hours, e.g. 'א׳–ה׳ ⁦8:00–17:00⁩'. Not on the current site. */
  hours: null as string | null,
  /** A response-time promise, e.g. 'תוך יום עסקים'. Show one only if it is kept. */
  responsePromise: null as string | null,

  /** The accessibility statement (regulation 35ה). Update `updated` whenever it changes. */
  accessibility: {
    /**
     * TODO(owners): the person who handles accessibility requests, by name. The law requires
     * a formal coordinator only from a certain business size, but naming someone costs
     * nothing and makes the 60-day process traceable.
     */
    coordinator: null as string | null,
    /**
     * TODO(owners): confirm. If customers can collect goods at the factory, replace this with
     * the accessibility arrangements there (parking, entrance, counter).
     */
    premises: 'המפעל אינו נקודת קבלת קהל. הסחורה מסופקת לאתר הלקוח, ואין צורך להגיע אלינו כדי לקבל שירות.',
    /** Date of the last internal check (automated rules, keyboard, zoom, 320 px reflow). */
    checked: '10.11.2026',
    updated: '10.11.2026',
  },
};

export const siteUrl = (process.env.NEXT_PUBLIC_SITE_URL ?? 'http://localhost:3001').replace(/\/$/, '');

export const telHref = (phone: string) => `tel:${phone.replace(/\D/g, '')}`;
