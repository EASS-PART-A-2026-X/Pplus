import type { Capability } from '@/api/client';
import { CAPABILITY } from '@/lib/labels';
import { matchesSearch } from '@/lib/table';

/**
 * Every settings screen and every single setting, as plain data (SET-3). The settings page filters
 * its side nav with it, and the command palette can list it: each entry has a label, the tab it
 * lives in, a deep link (`/settings/<tab>#<anchor>`) and extra search words (English, synonyms).
 *
 *   SETTINGS_INDEX.filter((e) => matchesSettings(e, 'ברקוד'))
 *   // → [{ label: 'ברקוד', tabLabel: 'פרופיל ויכולות', to: '/settings/profile#cap-barcode', … }]
 */

export type SettingsTab = 'profile' | 'business' | 'rules' | 'catalog' | 'reasons' | 'users' | 'ledger' | 'guide';

/** The settings side nav, in order. */
export const SETTINGS_TABS: readonly { id: SettingsTab; label: string; kw: string }[] = [
  { id: 'profile', label: 'פרופיל ויכולות', kw: 'profile capabilities features יכולת' },
  { id: 'business', label: 'פרטי העסק', kw: 'business company עסק חברה' },
  { id: 'rules', label: 'כללים', kw: 'rules policy כלל' },
  { id: 'catalog', label: 'קטגוריות ויחידות', kw: 'categories units uom קטגוריה יחידה' },
  { id: 'reasons', label: 'סיבות התאמה', kw: 'adjustment reasons סיבה התאמה' },
  { id: 'users', label: 'משתמשים והרשאות', kw: 'users permissions roles משתמש הרשאה' },
  { id: 'ledger', label: 'בדיקת יתרות', kw: 'ledger balance check rebuild לדגר' },
  { id: 'guide', label: 'מדריך', kw: 'guide help tour עזרה' },
];

export type SettingsEntry = {
  /** Stable id; also the element id the deep link scrolls to. */
  id: string;
  /** What the person looks for ("מע״מ", "ברקוד"). */
  label: string;
  tab: SettingsTab;
  /** The tab's name, for a secondary line ("כללים"). */
  tabLabel: string;
  /** Deep link: the tab, then the setting's anchor. */
  to: string;
  /** Extra search words (English, synonyms, spelling variants). Not shown. */
  keywords: string;
};

const tabLabel = (t: SettingsTab) => SETTINGS_TABS.find((x) => x.id === t)!.label;

function entry(tab: SettingsTab, id: string, label: string, keywords = ''): SettingsEntry {
  return { id, label, tab, tabLabel: tabLabel(tab), to: `/settings/${tab}#${id}`, keywords };
}

const CAP_KW: Partial<Record<Capability, string>> = {
  multi_uom: 'units uom גליל קרטון משטח',
  reservations: 'reservations שריון הזמנות',
  photo_receiving: 'photo receiving ocr צילום תעודה',
  suppliers: 'suppliers vendors ספק',
  computed_reorder: 'reorder point נקודת הזמנה',
  barcode: 'barcode scan סריקה ברקוד',
  locations: 'locations warehouse shelves מדפים מחסן מיקום',
  lots: 'lots batch expiry אצווה תפוגה',
  abc_counting: 'abc count ספירה',
  api_webhooks: 'api webhooks integrations',
  custom_fields: 'custom fields שדה',
  tenders: 'tenders מכרז',
};

/** Every setting a person may search for. */
export const SETTINGS_INDEX: readonly SettingsEntry[] = [
  entry('profile', 'profile', 'פרופיל העסק', 'profile בסיסי עסקי מתקדם'),
  ...(Object.keys(CAPABILITY) as Capability[]).map((c) =>
    entry('profile', `cap-${c}`, CAPABILITY[c].name, `יכולת capability ${c} ${CAP_KW[c] ?? ''}`),
  ),
  entry('business', 'biz-name', 'שם העסק', 'business name company'),
  entry('business', 'biz-logo', 'לוגו', 'logo image סמל'),
  entry('business', 'biz-tax', 'ח.פ. / עוסק מורשה', 'tax id vat number חפ עמ ח״פ ע״מ מספר חברה'),
  entry('business', 'biz-address', 'כתובת העסק', 'address כתובת'),
  entry('rules', 'rule-negative', 'מלאי שלילי', 'negative stock'),
  entry('rules', 'rule-approval', 'אישור לפני רישום', 'approval two person אישור'),
  entry('rules', 'rule-reservation', 'אופק שריון', 'reservation window days'),
  entry('rules', 'rule-recount', 'סף לספירה חוזרת', 'recount threshold count ספירה'),
  entry('rules', 'rule-weight', 'סטיית משקל מותרת', 'weight tolerance משקל קג'),
  entry('rules', 'rule-reorder', 'מדיניות נקודת הזמנה', 'reorder policy'),
  entry('rules', 'rule-quote', 'תוקף הצעת מחיר', 'quote validity'),
  entry('rules', 'rule-vat', 'מע״מ', 'vat מעמ מס tax'),
  entry('catalog', 'categories', 'קטגוריות', 'categories category קטגוריה'),
  entry('catalog', 'uoms', 'יחידות מידה', 'units uom unit יחידה גליל קרטון'),
  entry('reasons', 'reasons', 'סיבות התאמה', 'adjustment reasons סיבה'),
  entry('reasons', 'reason-new', 'סיבת התאמה חדשה', 'new adjustment reason הוספה'),
  entry('users', 'users', 'משתמשים והרשאות', 'users permissions roles invite משתמש הרשאה הזמנה תפקיד'),
  entry('ledger', 'ledger', 'בדיקת יתרות מול התנועות', 'ledger rebuild balance check לדגר יתרות'),
  entry('guide', 'guide', 'מדריך למשתמש', 'guide help tour עזרה'),
];

/** Niqqud- and order-insensitive match on the label, the tab and the keywords. */
export function matchesSettings(e: SettingsEntry, query: string): boolean {
  return matchesSearch(`${e.label} ${e.tabLabel} ${e.keywords} ${e.label.replace(/[״׳".]/g, '')}`, query);
}

/** The entries that match `query` (all of them for an empty query). */
export function searchSettings(query: string): SettingsEntry[] {
  return SETTINGS_INDEX.filter((e) => matchesSettings(e, query));
}
