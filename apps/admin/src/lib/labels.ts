import type { Capability, DocKind, DocStatus, Schemas } from '@/api/client';

/** Terminology fallbacks. The tenant dictionary (GET /tenant/shape → terminology) wins where it has a term. */
export const DOC_KIND: Record<
  DocKind,
  { one: string; many: string; path: string; partner: 'supplier' | 'customer' | null; post: string; posted: string }
> = {
  receipt: { one: 'קבלה', many: 'קבלות', path: '/receipts', partner: 'supplier', post: 'רשום קבלה', posted: 'נרשמה' },
  shipment: { one: 'משלוח', many: 'משלוחים', path: '/shipments', partner: 'customer', post: 'רשום משלוח', posted: 'נרשם' },
  adjustment: { one: 'התאמה', many: 'התאמות', path: '/adjustments', partner: null, post: 'רשום התאמה', posted: 'נרשמה' },
  // Transfers move stock between internal locations (shelves or warehouses); behind the `locations` capability.
  transfer: { one: 'העברה', many: 'העברות', path: '/transfers', partner: null, post: 'רשום העברה', posted: 'נרשמה' },
};

export const DOC_STATUS: Record<DocStatus, string> = {
  draft: 'טיוטה',
  approved: 'מאושר',
  posted: 'נרשם',
  cancelled: 'בוטל',
};

export const CUSTOMER_KIND: Record<Schemas['CustomerKind'], string> = {
  municipality: 'רשות מקומית',
  healthcare: 'בריאות',
  landscaping: 'גינון ונוף',
  institution: 'מוסד',
  other: 'אחר',
};

export const PAYMENT_TERMS: Record<Schemas['PaymentTerms'], string> = {
  immediate: 'מיידי',
  net30: 'שוטף+30',
  net45: 'שוטף+45',
  net60: 'שוטף+60',
  net90: 'שוטף+90',
};

export const PROFILE: Record<Schemas['Profile'], { name: string; text: string }> = {
  basic: { name: 'בסיסי', text: 'מוצר, כמות, קבלה ומשלוח. בלי יחידות מידה מרובות ובלי שריונים.' },
  business: { name: 'עסקי', text: 'יחידות מידה, שריונים מהזמנות, קבלה מצילום, ספקים ונקודת הזמנה מחושבת.' },
  advanced: { name: 'מתקדם', text: 'כל היכולות: מיקומים במחסן, אצוות ותוקף, ספירת ABC, חיבורים חיצוניים.' },
};

export const CAPABILITY: Record<Capability, { name: string; text: string; needs?: Capability[] }> = {
  multi_uom: { name: 'יחידות מידה מרובות', text: 'גליל, קרטון ומשטח מעל יחידת הבסיס, עם המרה מדויקת.' },
  reservations: { name: 'שריונים', text: 'הזמנות לקוח מורידות מהזמין עוד לפני המשלוח.' },
  photo_receiving: { name: 'קבלה מצילום', text: 'צילום תעודת משלוח הופך לטיוטת קבלה לבדיקה.' },
  suppliers: { name: 'ספקים', text: 'ספק לכל מוצר, זמן אספקה והזמנות רכש.' },
  computed_reorder: { name: 'נקודת הזמנה מחושבת', text: 'ביקוש יומי ממוצע × זמן אספקה + מלאי ביטחון.' },
  barcode: { name: 'ברקוד', text: 'סריקה במצלמה פותחת את כרטיס המוצר.' },
  locations: { name: 'מיקומים במחסן', text: 'יותר ממחסן אחד או מדפים בתוכו.' },
  lots: { name: 'אצוות ותוקף', text: 'מספר אצווה ותאריך תפוגה על כל קבלה.', needs: ['locations'] },
  abc_counting: { name: 'ספירת ABC', text: 'ספירה תכופה יותר למוצרים שזזים יותר.' },
  api_webhooks: { name: 'חיבורים חיצוניים', text: 'התראות למערכות אחרות כשמסמך נרשם.' },
  custom_fields: { name: 'שדות מותאמים', text: 'שדות נוספים על מוצרים ומסמכים.' },
  tenders: { name: 'מכרזים', text: 'סוכן שמאתר מכרזים מתאימים ועוקב אחרי מועדים.' },
};

export const AUDIT_ACTION: Record<Schemas['AuditAction'], string> = {
  create: 'נוצר',
  update: 'עודכן',
  delete: 'נמחק',
  post: 'נרשם',
  cancel: 'בוטל',
  reverse: 'בוטל בתנועה הפוכה',
  capabilities: 'יכולות שונו',
  rules: 'כללים שונו',
  totp_enabled: 'אימות דו-שלבי הופעל',
  totp_reset: 'אימות דו-שלבי אופס',
  recovery_used: 'נעשה שימוש בקוד שחזור',
  invited: 'נשלחה הזמנה',
  accepted: 'הזמנה התקבלה',
  reset_link: 'נוצר קישור איפוס',
  password_reset: 'הסיסמה אופסה',
};

export const FIELD_LABEL: Record<string, string> = {
  name_he: 'שם',
  name_en: 'שם באנגלית',
  sku: 'מק״ט',
  barcode: 'ברקוד',
  category_id: 'קטגוריה',
  display_uom_code: 'יחידת תצוגה',
  reorder_point: 'נקודת הזמנה',
  safety_stock: 'מלאי ביטחון',
  lead_time_days: 'זמן אספקה',
  is_published: 'מפורסם באתר',
  published_at: 'תאריך פרסום',
  is_active: 'פעיל',
  spec: 'מפרט',
  units: 'יחידות מידה',
  status: 'מצב',
  number: 'מספר',
  lines: 'שורות',
  notes: 'הערות',
  external_ref: 'אסמכתא',
  price_tiers: 'מדרגות מחיר',
  sector_tags: 'תגיות מגזר',
  tracks_lots: 'מעקב אצוות',
  base_uom_code: 'יחידת בסיס',
  reorder_policy: 'מדיניות הזמנה',
};
