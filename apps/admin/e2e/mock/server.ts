import type { Page, Route } from '@playwright/test';
import type { Item, Move } from '@/api/client';
import { coverageByItem } from '@/lib/stock';
import { facetsOf, filterAndSort, pageOf, type ItemCtx } from '@/test/item-query';
import { daysAgo, seed, type Db, type Kind, type MDoc, type MItem, type Unit } from './db';

type Ctx = {
  params: string[];
  query: URLSearchParams;
  body: any; // eslint-disable-line @typescript-eslint/no-explicit-any
  headers: Record<string, string>;
};
type Reply = { status: number; body?: unknown; headers?: Record<string, string> };
type Handler = (db: Db, ctx: Ctx) => Reply;

export type Call = { method: string; path: string; query: Record<string, string>; body: unknown; headers: Record<string, string> };
export type Failure = {
  method: string;
  path: RegExp | string;
  status: number;
  body?: unknown;
  times?: number;
  /** Narrows the match further, e.g. by query string. */
  when?: (c: Call) => boolean;
};

const ok = (body: unknown, headers?: Record<string, string>): Reply => ({ status: 200, body, headers });
const created = (body: unknown): Reply => ({ status: 201, body });

export const problem = (status: number, code: string, message_he: string, extra: Record<string, unknown> = {}) => ({
  type: `https://pplus.example/problems/${code}`,
  title: code,
  status,
  code,
  message_he,
  message_en: code,
  instance: '/api/v1',
  ...extra,
});
const fail = (status: number, code: string, message_he: string, extra: Record<string, unknown> = {}): Reply => ({
  status,
  body: problem(status, code, message_he, extra),
});
const invalid = (field: string, message_he: string): Reply =>
  fail(422, 'validation.failed', 'הנתונים לא תקינים', {
    errors: [{ code: 'invalid', loc: ['body', field], message_he, message_en: message_he }],
  });

function page<T>(list: T[], q: URLSearchParams, total = false): Reply {
  const limit = Number(q.get('limit') ?? 50);
  const offset = Number(q.get('cursor') ?? 0);
  const slice = list.slice(offset, offset + limit);
  const next = offset + limit < list.length ? String(offset + limit) : null;
  return ok({ items: slice, next_cursor: next }, total ? { 'X-Total-Count': String(list.length) } : undefined);
}

const norm = (s: string) => s.toLowerCase().replace(/[×x*]/g, 'x').replace(/[״"׳']/g, '');
const byNewest = <T extends { occurred_at: string; id: string }>(a: T, b: T) =>
  b.occurred_at.localeCompare(a.occurred_at) || b.id.localeCompare(a.id);

/* `GET /items` facets, facet counts and sort (backend IF1–IF5): the shared fake in `@/test/item-query`. */
const DEMAND_DAYS = 30;
function itemCtx(db: Db, list: Item[]): ItemCtx {
  const internal = new Set(db.locations.filter((l) => l.kind === 'internal').map((l) => l.id));
  const from = new Date(Date.now() - DEMAND_DAYS * 86_400_000).toISOString();
  let days: Map<string, { daysLeft: number | null }> | null = null;
  return {
    slugOf: (id) => db.categories.find((c) => c.id === id)?.slug,
    categoryName: (id) => db.categories.find((c) => c.id === id)?.name_he,
    daysLeft: (id) => {
      days ??= coverageByItem(db.moves.filter((m) => m.occurred_at >= from) as unknown as Move[], list, internal, DEMAND_DAYS);
      return days.get(id)?.daysLeft ?? null;
    },
  };
}
/** The base filters of `GET /items` and `/items/facets` (not the facets). */
function baseItems(db: Db, query: URLSearchParams): Item[] {
  let list = db.items.filter((i) => i.is_active);
  const q = query.get('q');
  if (q) {
    const tokens = norm(q).split(/\s+/).filter(Boolean);
    list = list.filter((i) => tokens.every((t) => norm(`${i.name_he} ${i.name_en ?? ''} ${i.sku} ${i.barcode ?? ''}`).includes(t)));
  }
  if (query.get('below_reorder_point') === 'true') list = list.filter((i) => i.on_hand - i.reserved < Number(i.reorder_point));
  if (query.get('barcode')) list = list.filter((i) => i.barcode === query.get('barcode'));
  // The backend lists by id; the mock's ids keep insertion order, as the list did before.
  return list.map((i) => db.itemSummary(i) as unknown as Item);
}

function item(db: Db, id: string) {
  return db.items.find((i) => i.id === id);
}
function doc(db: Db, id: string) {
  return db.docs.find((d) => d.id === id);
}
const notFound = (what: string) => fail(404, `${what}.not_found`, 'הרשומה לא נמצאה');
const conflict = () => fail(409, 'version.conflict', 'הרשומה שונתה בינתיים');

/** Valid Israeli company / ID number: 9 digits, Luhn-style check digit. */
export function validTaxId(v: string) {
  if (!/^\d{9}$/.test(v)) return false;
  const sum = [...v].reduce((s, ch, i) => {
    const d = Number(ch) * ((i % 2) + 1);
    return s + (d > 9 ? d - 9 : d);
  }, 0);
  return sum % 10 === 0;
}

function shape(db: Db) {
  return { profile: db.profile, capabilities: db.capabilities, rules: db.rules, terminology: {}, document_requirements: {} };
}

function audit(db: Db, entity: string, entity_id: string, action: string, diff: Record<string, unknown>) {
  db.audit.unshift({ id: db.nextId('aud'), entity, entity_id, action, at: new Date().toISOString(), diff, user_id: 'user-seed', request_id: null });
}

/** Changed fields of a partner PATCH, as the audit log records them ({ field: { from, to } }). */
function partnerDiff(cur: object, body: Record<string, unknown>): Record<string, unknown> {
  const diff: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(body)) {
    const was = (cur as Record<string, unknown>)[k];
    if (JSON.stringify(was ?? null) !== JSON.stringify(v ?? null)) diff[k] = { from: was ?? null, to: v ?? null };
  }
  return diff;
}

function buildUnits(base: string, units: { uom_code: string; parent_uom_code?: string; factor_to_parent?: string }[] | null): Unit[] {
  if (!units?.length) return [{ uom_code: base, parent_uom_code: null, factor_to_parent: null, factor_to_base: '1', rounding: 'none', sort: 0 }];
  const out: Unit[] = [];
  units.forEach((u, i) => {
    const parent = out.find((p) => p.uom_code === u.parent_uom_code);
    const ftb = parent ? Number(parent.factor_to_base) * Number(u.factor_to_parent) : 1;
    out.push({
      uom_code: u.uom_code,
      parent_uom_code: u.parent_uom_code ?? null,
      factor_to_parent: u.parent_uom_code ? String(u.factor_to_parent) : null,
      factor_to_base: String(ftb),
      rounding: 'none',
      sort: i,
    });
  });
  return out;
}

function validateLines(db: Db, lines: { item_id: string; qty: string; uom_code: string }[] | undefined): Reply | null {
  if (!lines?.length) return invalid('lines', 'מסמך צריך לפחות שורה אחת');
  for (const l of lines) {
    const it = item(db, l.item_id);
    if (!it) return invalid('item_id', 'מוצר לא קיים');
    if (!it.units.some((u) => u.uom_code === l.uom_code)) return invalid('uom_code', 'היחידה לא מוגדרת למוצר');
  }
  return null;
}

function createDoc(kind: Kind): Handler {
  return (db, { body }) => {
    const partner = kind === 'receipt' ? body.supplier_id : kind === 'shipment' ? body.customer_id : undefined;
    if (kind === 'receipt' && !db.suppliers.some((s) => s.id === partner)) return invalid('supplier_id', 'בחר ספק');
    if (kind === 'shipment' && !db.customers.some((c) => c.id === partner)) return invalid('customer_id', 'בחר לקוח');
    if (kind === 'adjustment' && !db.reasons.some((r) => r.code === body.reason_code)) return invalid('reason_code', 'בחר סיבה');
    // A shipment may start empty: it is opened on a ramp first, and filled by loading the truck.
    const bad = kind === 'shipment' && !body.lines?.length ? null : validateLines(db, body.lines);
    if (bad) return bad;
    const d = db.draft(kind, {
      partner,
      reason: body.reason_code,
      external_ref: body.external_ref,
      notes: body.notes,
      occurred_at: body.occurred_at,
      lines: body.lines ?? [],
    });
    return created(d);
  };
}

const routes: [string, RegExp, Handler][] = [
  /* tenant & reference */
  ['GET', /^\/health$/, (db) => ok({ status: 'ok', version: db.version })],
  ['GET', /^\/tenant\/shape$/, (db) => ok(shape(db))],
  ['GET', /^\/me$/, (db) => ok({ ...db.me, tenant: { id: 'tenant-seed', slug: 'pplus', name_he: db.tenantProfile.name_he } })],
  ['GET', /^\/tenant\/profile$/, (db) => ok(db.tenantProfile)],
  [
    'PATCH',
    /^\/tenant\/profile$/,
    (db, { body }) => {
      if (body?.tax_id != null && !/^\d{9}$/.test(body.tax_id)) return invalid('tax_id', 'מספר ח.פ. לא תקין');
      if ('name_he' in (body ?? {}) && !body.name_he) return invalid('name_he', 'הזן שם');
      for (const k of ['name_he', 'name_en', 'tax_id', 'address'] as const) if (k in body) db.tenantProfile[k] = body[k];
      return ok(db.tenantProfile);
    },
  ],
  ...(['customer', 'supplier'] as const).flatMap((kind): [string, RegExp, Handler][] => {
    const list = (db: Db, id: string) => (kind === 'customer' ? db.customers : db.suppliers).some((p) => p.id === id);
    const re = new RegExp(`^\\/${kind}s\\/([^/]+)\\/notes$`);
    const one = new RegExp(`^\\/${kind}s\\/([^/]+)\\/notes\\/([^/]+)$`);
    return [
      ['GET', re, (db, { params }) => (list(db, params[0]!) ? ok({ items: db.notes[`${kind}:${params[0]}`] ?? [], next_cursor: null }) : notFound(kind))],
      [
        'POST',
        re,
        (db, { params, body }) => {
          if (!list(db, params[0]!)) return notFound(kind);
          const text = String(body?.body ?? '').trim();
          if (!text) return invalid('body', 'הזן הערה');
          const n = { id: db.nextId('note'), body: text, author_user_id: db.me.id, author_name: db.me.display_name, created_at: new Date().toISOString() };
          db.notes[`${kind}:${params[0]}`] = [n, ...(db.notes[`${kind}:${params[0]}`] ?? [])];
          return created(n);
        },
      ],
      [
        'DELETE',
        one,
        (db, { params }) => {
          const k = `${kind}:${params[0]}`;
          if (!(db.notes[k] ?? []).some((n) => n.id === params[1])) return notFound('note');
          db.notes[k] = db.notes[k]!.filter((n) => n.id !== params[1]);
          return { status: 204 };
        },
      ],
    ];
  }),
  ['GET', /^\/tenant\/capabilities$/, (db) => ok({ profile: db.profile, capabilities: db.capabilities, on: [], off: [] })],
  [
    'PATCH',
    /^\/tenant\/capabilities$/,
    (db, { body }) => {
      const on: string[] = body.on ?? [];
      const off: string[] = body.off ?? [];
      db.capabilities = [...new Set([...db.capabilities.filter((c) => !off.includes(c)), ...on])];
      return ok({ profile: db.profile, capabilities: db.capabilities, on, off });
    },
  ],
  [
    'PATCH',
    /^\/tenant\/rules$/,
    (db, { body }) => {
      db.rules = { ...db.rules, ...body };
      return ok(shape(db));
    },
  ],
  ['GET', /^\/uoms$/, (db) => ok({ items: db.uoms })],
  ['GET', /^\/categories$/, (db) => ok({ items: db.categories })],
  ...catalogRefRoutes(),
  ['GET', /^\/locations$/, (db) => ok({ items: db.locations })],
  ...warehouseRoutes(),
  ...authRoutes(),
  ['GET', /^\/adjustment-reasons$/, (db) => ok({ items: [...db.reasons].sort((a, b) => a.sort - b.sort) })],
  [
    'POST',
    /^\/adjustment-reasons$/,
    (db, { body }) => {
      if (db.reasons.some((r) => r.code === body.code)) return fail(409, 'reason.code_taken', 'כבר יש סיבה עם הקוד הזה');
      const r = { code: body.code, name_he: body.name_he, name_en: null, requires_note: !!body.requires_note, is_active: true, sort: body.sort ?? 99 };
      db.reasons.push(r);
      return created(r);
    },
  ],
  [
    'PATCH',
    /^\/adjustment-reasons\/([^/]+)$/,
    (db, { params, body }) => {
      const r = db.reasons.find((x) => x.code === params[0]);
      if (!r) return notFound('reason');
      Object.assign(r, body);
      return ok(r);
    },
  ],

  /* partners */
  ['GET', /^\/customers$/, (db, { query }) => page(db.customers, query)],
  ['GET', /^\/suppliers$/, (db, { query }) => page(db.suppliers, query)],
  [
    'POST',
    /^\/customers$/,
    (db, { body }) => {
      if (!body.name?.trim()) return invalid('name', 'הזן שם');
      if (body.tax_id && !validTaxId(body.tax_id)) return invalid('tax_id', 'מספר ח.פ. לא תקין');
      const at = new Date().toISOString();
      const c = { id: db.nextId('cus'), addresses: [], default_quote_validity_days: null, is_active: true, created_at: at, updated_at: at, ...body };
      db.customers.push(c);
      return created(c);
    },
  ],
  [
    'PATCH',
    /^\/customers\/([^/]+)$/,
    (db, { params, body }) => {
      const c = db.customers.find((x) => x.id === params[0]);
      if (!c) return notFound('customer');
      if (body.tax_id && !validTaxId(body.tax_id)) return invalid('tax_id', 'מספר ח.פ. לא תקין');
      audit(db, 'customer', c.id, 'update', partnerDiff(c, body));
      Object.assign(c, body, { updated_at: new Date().toISOString() });
      return ok(c);
    },
  ],
  [
    'POST',
    /^\/suppliers$/,
    (db, { body }) => {
      if (!body.name?.trim()) return invalid('name', 'הזן שם');
      const at = new Date().toISOString();
      const s = { id: db.nextId('sup'), is_active: true, created_at: at, updated_at: at, ...body };
      db.suppliers.push(s);
      return created(s);
    },
  ],
  [
    'PATCH',
    /^\/suppliers\/([^/]+)$/,
    (db, { params, body }) => {
      const s = db.suppliers.find((x) => x.id === params[0]);
      if (!s) return notFound('supplier');
      audit(db, 'supplier', s.id, 'update', partnerDiff(s, body));
      Object.assign(s, body, { updated_at: new Date().toISOString() });
      return ok(s);
    },
  ],

  /* items */
  [
    'GET',
    /^\/items$/,
    (db, { query }) => {
      const list = baseItems(db, query);
      const rows = filterAndSort(list, query, itemCtx(db, list));
      return ok(pageOf(rows, query), { 'X-Total-Count': String(rows.length) });
    },
  ],
  [
    'GET',
    /^\/items\/facets$/,
    (db, { query }) => {
      const list = baseItems(db, query);
      return ok(facetsOf(list, query, itemCtx(db, list)));
    },
  ],
  [
    'POST',
    /^\/items$/,
    (db, { body }) => {
      if (!body.name_he) return invalid('name_he', 'הזן שם מוצר');
      if (db.items.some((i) => i.sku === body.sku)) return invalid('sku', 'המק״ט כבר קיים במערכת');
      const units = buildUnits(body.base_uom_code, body.units);
      const it = db.addItem({
        id: db.nextId('item'),
        sku: body.sku,
        name_he: body.name_he,
        category_id: body.category_id,
        barcode: body.barcode,
        units,
        base_uom_code: body.base_uom_code,
        display_uom_code: body.display_uom_code,
        reorder_point: body.reorder_point,
        spec: body.spec ?? {},
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      });
      audit(db, 'item', it.id, 'create', { sku: { from: null, to: it.sku } });
      return created(db.itemFull(it));
    },
  ],
  [
    'GET',
    /^\/items\/([^/]+)$/,
    (db, { params }) => {
      const it = item(db, params[0]!);
      return it ? ok(db.itemFull(it)) : notFound('item');
    },
  ],
  [
    'PATCH',
    /^\/items\/([^/]+)$/,
    (db, { params, body }) => {
      const it = item(db, params[0]!);
      if (!it) return notFound('item');
      if (body.version !== it.version) return conflict();
      const { version: _v, ...changes } = body;
      const diff: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(changes)) {
        const cur = (it as unknown as Record<string, unknown>)[k];
        if (JSON.stringify(cur) !== JSON.stringify(v)) diff[k] = { from: cur, to: v };
      }
      Object.assign(it, changes, { version: it.version + 1, updated_at: new Date().toISOString() });
      audit(db, 'item', it.id, 'update', diff);
      return ok(db.itemFull(it));
    },
  ],
  [
    'GET',
    /^\/items\/([^/]+)\/units$/,
    (db, { params }) => {
      const it = item(db, params[0]!);
      return it ? ok(it.units) : notFound('item');
    },
  ],
  [
    'PUT',
    /^\/items\/([^/]+)\/units$/,
    (db, { params, body }) => {
      const it = item(db, params[0]!);
      if (!it) return notFound('item');
      if (body.version !== it.version) return conflict();
      it.units = buildUnits(it.base_uom_code, body.units);
      it.version += 1;
      return ok(it.units);
    },
  ],
  [
    'POST',
    /^\/items\/([^/]+)\/(publish|unpublish)$/,
    (db, { params }) => {
      const it = item(db, params[0]!);
      if (!it) return notFound('item');
      const on = params[1] === 'publish';
      it.is_published = on;
      it.published_at = on ? new Date().toISOString() : null;
      it.version += 1;
      audit(db, 'item', it.id, 'update', { is_published: { from: !on, to: on } });
      return ok(db.itemFull(it));
    },
  ],
  [
    'GET',
    /^\/items\/([^/]+)\/explain$/,
    (db, { params }) => {
      const it = item(db, params[0]!);
      if (!it) return notFound('item');
      const s = db.itemSummary(it).stat;
      return ok({
        arithmetic: [
          { label_he: 'במלאי', qty_base: s.on_hand, qty_display: s.on_hand_display },
          { label_he: 'משוריין להזמנות', qty_base: s.reserved, qty_display: s.reserved_display },
          { label_he: 'זמין', qty_base: s.available, qty_display: s.available_display },
        ],
        available: s.available,
        available_display: s.available_display,
        reservations: [],
        last_moves: db.moves.filter((m) => m.item_id === it.id).sort(byNewest).slice(0, 10),
      });
    },
  ],

  /* moves */
  [
    'GET',
    /^\/moves$/,
    (db, { query }) => {
      let list = [...db.moves];
      const f = (k: string) => query.get(k);
      if (f('item_id')) list = list.filter((m) => m.item_id === f('item_id'));
      if (f('document_kind')) list = list.filter((m) => m.document_kind === f('document_kind'));
      if (f('document_id')) list = list.filter((m) => m.document_id === f('document_id'));
      if (f('occurred_from')) list = list.filter((m) => m.occurred_at >= f('occurred_from')!);
      if (f('occurred_to')) list = list.filter((m) => m.occurred_at <= f('occurred_to')!);
      return page(list.sort(byNewest), query);
    },
  ],

  /* documents */
  [
    'GET',
    /^\/documents$/,
    (db, { query }) => {
      let list = [...db.docs];
      const f = (k: string) => query.get(k);
      if (f('kind')) list = list.filter((d) => d.kind === f('kind'));
      if (f('status')) list = list.filter((d) => d.status === f('status'));
      if (f('partner_id')) list = list.filter((d) => (d.supplier_id ?? d.customer_id) === f('partner_id'));
      if (f('item_id')) list = list.filter((d) => d.lines.some((l) => l.item_id === f('item_id')));
      if (f('occurred_from')) list = list.filter((d) => d.occurred_at >= f('occurred_from')!);
      if (f('occurred_to')) list = list.filter((d) => d.occurred_at <= f('occurred_to')!);
      return page(
        list.sort(byNewest).map((d) => db.docSummary(d)),
        query,
      );
    },
  ],
  ['POST', /^\/receipts$/, createDoc('receipt')],
  ['POST', /^\/shipments$/, createDoc('shipment')],
  ['POST', /^\/adjustments$/, createDoc('adjustment')],
  [
    'POST',
    /^\/transfers$/,
    (db, { body }) => {
      if (!db.capabilities.includes('locations')) return fail(404, 'capability.off', 'היכולת "מיקומים" כבויה');
      const bad = validateLines(db, body.lines);
      if (bad) return bad;
      const internal = new Set(db.locations.filter((l) => l.kind === 'internal').map((l) => l.id as string));
      for (const l of body.lines as { location_from_id?: string; location_to_id?: string }[]) {
        if (!internal.has(l.location_from_id ?? '') || !internal.has(l.location_to_id ?? '')) return invalid('location_from_id', 'מיקום לא תקין');
        if (l.location_from_id === l.location_to_id) return invalid('location_to_id', 'המקור והיעד זהים');
      }
      return created(db.draft('transfer', { notes: body.notes, occurred_at: body.occurred_at, lines: body.lines }));
    },
  ],
  [
    'GET',
    /^\/documents\/([^/]+)$/,
    (db, { params }) => {
      const d = doc(db, params[0]!);
      return d ? ok(d) : notFound('document');
    },
  ],
  [
    'PATCH',
    /^\/documents\/([^/]+)$/,
    (db, { params, body }) => {
      const d = doc(db, params[0]!);
      if (!d) return notFound('document');
      if (body.version !== d.version) return conflict();
      if (d.status !== 'draft' && d.status !== 'approved') return fail(409, 'document.not_editable', 'מסמך שנרשם אי אפשר לערוך');
      const bad = d.kind === 'shipment' && Array.isArray(body.lines) && !body.lines.length ? null : validateLines(db, body.lines);
      if (bad) return bad;
      d.external_ref = body.external_ref ?? null;
      d.notes = body.notes ?? null;
      if (body.occurred_at) d.occurred_at = body.occurred_at;
      if (d.kind === 'receipt' && body.partner_id) d.supplier_id = body.partner_id;
      if (d.kind === 'shipment' && body.partner_id) d.customer_id = body.partner_id;
      if (d.kind === 'adjustment' && body.reason_code) d.reason_code = body.reason_code;
      db.setLines(d, body.lines);
      d.version += 1;
      d.updated_at = new Date().toISOString();
      return ok(d);
    },
  ],
  [
    'DELETE',
    /^\/documents\/([^/]+)$/,
    (db, { params }) => {
      const d = doc(db, params[0]!);
      if (!d) return notFound('document');
      db.docs = db.docs.filter((x) => x !== d);
      return { status: 204 };
    },
  ],
  [
    'POST',
    /^\/documents\/([^/]+)\/approve$/,
    (db, { params, body }) => {
      const d = doc(db, params[0]!);
      if (!d) return notFound('document');
      if (body?.version !== d.version) return conflict();
      d.status = 'approved';
      d.version += 1;
      return ok(d);
    },
  ],
  [
    'POST',
    /^\/documents\/([^/]+)\/post$/,
    (db, { params, body }) => {
      const d = doc(db, params[0]!);
      if (!d) return notFound('document');
      if (body?.version !== d.version) return conflict();
      if (db.rules.require_approval_before_post && d.status !== 'approved') return fail(409, 'document.not_approved', 'המסמך צריך אישור לפני רישום');
      const neg = db.negativeLine(d);
      if (neg) return fail(409, 'stock.negative', 'הרישום יגרום ליתרה שלילית', { item_id: neg.item_id, resulting_on_hand: String(neg.resulting) });
      db.post(d);
      return ok(d);
    },
  ],
  [
    'POST',
    /^\/documents\/([^/]+)\/cancel$/,
    (db, { params, body }) => {
      const d = doc(db, params[0]!);
      if (!d) return notFound('document');
      if (body?.version !== d.version) return conflict();
      if (d.status !== 'draft' && d.status !== 'approved') return fail(409, 'document.not_cancellable', 'אפשר לבטל רק מסמך שלא נרשם');
      db.cancel(d);
      return ok(d);
    },
  ],
  [
    'POST',
    /^\/documents\/([^/]+)\/reverse$/,
    (db, { params }) => {
      const d = doc(db, params[0]!);
      if (!d) return notFound('document');
      if (d.status !== 'posted' || d.reversed_by_document_id) return fail(409, 'document.not_reversible', 'אי אפשר לבטל את המסמך');
      return created(db.reverse(d));
    },
  ],

  /* fleet and ramps */
  ['GET', /^\/vehicles$/, (db, { query }) => page(db.vehicles, query)],
  [
    'GET',
    /^\/docks$/,
    (db, { query }) =>
      ok(
        db.docks
          .filter((r) => r.location_id === query.get('location_id'))
          .map((r) => ({ r, d: db.docs.find((x) => x.id === r.document_id) }))
          .filter(({ d }) => d && (d.status === 'draft' || d.status === 'approved'))
          .map(({ r, d }) => ({
            ...r,
            document_date: d!.occurred_at.slice(0, 10),
            document_number: d!.display_number,
            partner_name: db.customers.find((c) => c.id === d!.customer_id)?.name ?? null,
          })),
      ),
  ],
  [
    'PUT',
    /^\/documents\/([^/]+)\/trucks\/([^/]+)\/dock$/,
    (db, { params, body }) => {
      const d = doc(db, params[0]!);
      if (!d) return notFound('document');
      if (d.status !== 'draft') return fail(409, 'document.not_editable', 'אפשר לשנות רמפה רק בטיוטה');
      const taken = (id: string) => db.docks.some((r) => r.location_id === body.location_id && r.dock_id === id && !(r.document_id === d.id && r.vehicle_id === params[1]));
      let dockId: string | null = body.dock_id ?? null;
      if (dockId && taken(dockId)) return fail(409, 'dock.taken', 'הרמפה תפוסה', { location_id: body.location_id, dock_id: dockId });
      if (!dockId) dockId = ((body.candidates ?? []) as string[]).find((c) => !taken(c)) ?? null;
      db.docks = db.docks.filter((r) => !(r.document_id === d.id && r.vehicle_id === params[1]));
      db.docks.push({ document_id: d.id, vehicle_id: params[1]!, location_id: body.location_id, dock_id: dockId });
      return ok({ document_id: d.id, vehicle_id: params[1], location_id: body.location_id, dock_id: dockId });
    },
  ],
  [
    'DELETE',
    /^\/documents\/([^/]+)\/trucks\/([^/]+)\/dock$/,
    (db, { params }) => {
      db.docks = db.docks.filter((r) => !(r.document_id === params[0] && r.vehicle_id === params[1]));
      return { status: 204 };
    },
  ],

  /* audit & admin */
  [
    'GET',
    /^\/audit$/,
    (db, { query }) => ok({ items: db.audit.filter((a) => a.entity === query.get('entity') && a.entity_id === query.get('entity_id')), next_cursor: null }),
  ],
  ['GET', /^\/admin\/ledger\/checks$/, (db) => ok({ items: db.checks, next_cursor: null })],
  [
    'POST',
    /^\/admin\/ledger\/rebuild$/,
    (db) => {
      const c = { id: db.nextId('chk'), run_at: new Date().toISOString(), drift_count: db.nextDrift.length, drift: db.nextDrift, triggered_by: 'manual' as const };
      db.checks.unshift(c);
      db.nextDrift = [];
      return ok(c);
    },
  ],
];

/**
 * One mock API per test. Routes every /api/v1 request from the page to the in-memory Db,
 * records the calls, and lets a spec queue failures (status + problem body) for the next
 * matching request.
 */
export class MockApi {
  db: Db = seed();
  calls: Call[] = [];
  unhandled: string[] = [];
  private failures: Failure[] = [];
  /** Requests the spec has paused; resolve them with `release()`. */
  private held: { match: (m: string, p: string) => boolean; waiting: (() => void)[]; open: boolean }[] = [];

  /** The next `times` (default 1) requests matching method + path get this response instead. */
  failNext(f: Failure) {
    this.failures.push({ times: 1, ...f });
  }

  /** Answers a network error (fetch rejects with TypeError) for the next matching request. */
  offlineNext(method: string, path: RegExp | string) {
    this.failNext({ method, path, status: 0 });
  }

  /** Holds matching requests until the returned function is called — for loading states. */
  hold(method: string, path: RegExp | string) {
    const h = { match: (m: string, p: string) => m === method && matches(path, p), waiting: [] as (() => void)[], open: false };
    this.held.push(h);
    return () => {
      h.open = true;
      h.waiting.splice(0).forEach((go) => go());
    };
  }

  callsTo(method: string, path: RegExp | string) {
    return this.calls.filter((c) => c.method === method && matches(path, c.path));
  }

  async install(page: Page) {
    // Only the API: Vite also serves source modules under /src/api/….
    await page.route((url) => url.pathname.startsWith('/api/'), (route) => this.handle(route));
  }

  private async handle(route: Route) {
    const req = route.request();
    const url = new URL(req.url());
    const method = req.method();
    const path = url.pathname.replace(/^\/api\/v1/, '');
    let body: unknown = undefined;
    try {
      body = req.postDataJSON();
    } catch {
      body = req.postData();
    }
    const headers = req.headers();
    this.calls.push({ method, path, query: Object.fromEntries(url.searchParams), body, headers });

    const h = this.held.find((x) => !x.open && x.match(method, path));
    if (h) await new Promise<void>((go) => h.waiting.push(go));

    const call = this.calls[this.calls.length - 1]!;
    const fi = this.failures.findIndex((f) => f.method === method && matches(f.path, path) && (!f.when || f.when(call)));
    if (fi >= 0) {
      const f = this.failures[fi]!;
      f.times = (f.times ?? 1) - 1;
      if (f.times <= 0) this.failures.splice(fi, 1);
      if (f.status === 0) return route.abort('internetdisconnected');
      return route.fulfill({ status: f.status, contentType: 'application/problem+json', body: JSON.stringify(f.body ?? problem(f.status, 'server.error', 'שגיאה בשרת')) });
    }

    for (const [m, re, handler] of routes) {
      if (m !== method) continue;
      const hit = re.exec(path);
      if (!hit) continue;
      const r = handler(this.db, { params: hit.slice(1), query: url.searchParams, body, headers });
      const isProblem = r.status >= 400;
      return route.fulfill({
        status: r.status,
        contentType: isProblem ? 'application/problem+json' : 'application/json',
        headers: { ...(r.headers ?? {}), 'Access-Control-Expose-Headers': 'X-Total-Count' },
        body: r.body === undefined ? '' : JSON.stringify(r.body),
      });
    }
    this.unhandled.push(`${method} ${path}`);
    return route.fulfill({ status: 501, contentType: 'application/problem+json', body: JSON.stringify(problem(501, 'mock.unhandled', `לא ממומש במוק: ${method} ${path}`)) });
  }
}

function matches(p: RegExp | string, path: string) {
  return typeof p === 'string' ? path === p : p.test(path);
}

/* ── warehouse map (docs/specs/warehouse-map-api.md) ─────────────────── */

type StoredLayout = { version: number; plan: Record<string, unknown>; updated_at: string };
/** Saved floor plans per mock Db (kept off the Db class so the seed stays as it was). */
const layoutsOf = new WeakMap<Db, Map<string, StoredLayout>>();
export function warehouseLayouts(db: Db) {
  let m = layoutsOf.get(db);
  if (!m) layoutsOf.set(db, (m = new Map()));
  return m;
}

/* eslint-disable @typescript-eslint/no-explicit-any */
function warehouseRoutes(): [string, RegExp, Handler][] {
  const off = (db: Db) => (db.capabilities.includes('locations') ? null : fail(404, 'capability.off', 'היכולת "מיקומים" כבויה'));
  const loc = (db: Db, id: string) => db.locations.find((l) => l.id === id) as (Db['locations'][number] & { is_active?: boolean; code?: string | null }) | undefined;
  const isWarehouse = (l: ReturnType<typeof loc>) => !!l && l.kind === 'internal' && l.parent_id === null && l.is_active !== false;
  const locOut = (l: NonNullable<ReturnType<typeof loc>>) => ({
    code: null,
    is_active: true,
    retired_at: null,
    rack_id: null,
    level: null,
    bay: null,
    ...l,
  });
  // Decimals go out as strings, as the real API sends them.
  const s = (v: unknown) => (typeof v === 'number' ? String(v) : v);
  const normPlan = (p: any) => ({
    width: s(p.width),
    depth: s(p.depth),
    slot_capacity: s(p.slot_capacity ?? 40),
    zones: (p.zones ?? []).map((z: any) => ({ ...z, x: s(z.x), z: s(z.z), w: s(z.w), d: s(z.d) })),
    racks: (p.racks ?? []).map((r: any) => ({ ...r, x: s(r.x), z: s(r.z) })),
    docks: (p.docks ?? []).map((d: any) => ({ ...d, x: s(d.x) })),
    fixtures: (p.fixtures ?? []).map((f: any) => ({ label: null, locked: false, ...f, x: s(f.x), z: s(f.z) })),
    assign: p.assign ?? {},
  });
  const layoutOut = (id: string, l: StoredLayout) => {
    const racks = (l.plan.racks ?? []) as { id: string; code: string; bays: number; levels: number }[];
    const slots = racks.flatMap((r) =>
      Array.from({ length: r.levels * r.bays }, (_, i) => {
        const level = Math.floor(i / r.bays) + 1;
        const bay = (i % r.bays) + 1;
        return { key: `${r.id}/${level}/${bay}`, location_id: `slot-${id}-${r.id}-${level}-${bay}`, rack_id: r.id, level, bay, code: `${r.code}-${level}-${String(bay).padStart(2, '0')}` };
      }),
    );
    return { location_id: id, version: l.version, plan: l.plan, slots, updated_at: l.updated_at, updated_by: 'user-seed' };
  };
  return [
    [
      'GET',
      /^\/warehouses$/,
      (db) =>
        off(db) ??
        ok({
          items: db.locations
            .filter((l) => isWarehouse(l))
            .sort((a, b) => Number(b.is_default) - Number(a.is_default))
            .map((l) => ({ location: locOut(l), layout_version: warehouseLayouts(db).get(l.id)?.version ?? null })),
          next_cursor: null,
        }),
    ],
    [
      'GET',
      /^\/warehouses\/([^/]+)\/layout$/,
      (db, { params }) => {
        const id = params[0]!;
        if (off(db)) return off(db)!;
        if (!isWarehouse(loc(db, id))) return fail(422, 'location.not_warehouse', 'המיקום אינו מחסן');
        const l = warehouseLayouts(db).get(id);
        return l ? ok(layoutOut(id, l)) : fail(404, 'not_found', 'הרשומה לא נמצאה', { detail: 'warehouse_layout' });
      },
    ],
    [
      'PUT',
      /^\/warehouses\/([^/]+)\/layout$/,
      (db, { params, body, headers }) => {
        const id = params[0]!;
        if (off(db)) return off(db)!;
        if (!headers['idempotency-key']) return fail(428, 'idempotency.required', 'חסר Idempotency-Key');
        if (!isWarehouse(loc(db, id))) return fail(422, 'location.not_warehouse', 'המיקום אינו מחסן');
        const cur = warehouseLayouts(db).get(id);
        const current = cur?.version ?? 0;
        if (body?.version !== current)
          return fail(409, 'version.conflict', 'הרשומה שונתה בינתיים', { current_version: current, changed_by: cur ? 'user-seed' : null, changed_at: cur?.updated_at ?? null });
        for (const itemId of Object.values((body.plan?.assign ?? {}) as Record<string, string>))
          if (!item(db, itemId)) return invalid('plan', 'מוצר לא קיים');
        const next = { version: current + 1, plan: normPlan(body.plan), updated_at: new Date().toISOString() };
        warehouseLayouts(db).set(id, next);
        return ok(layoutOut(id, next));
      },
    ],
    [
      'POST',
      /^\/locations$/,
      (db, { body }) => {
        if (off(db)) return off(db)!;
        if (!body?.name?.trim()) return invalid('name', 'למיקום צריך שם');
        const l = { id: db.nextId('loc'), name: body.name.trim(), kind: 'internal', is_default: false, is_system: false, parent_id: body.parent_id ?? null } as unknown as Db['locations'][number];
        db.locations.push(l);
        return created(locOut(l));
      },
    ],
    [
      'PATCH',
      /^\/locations\/([^/]+)$/,
      (db, { params, body }) => {
        if (off(db)) return off(db)!;
        const l = loc(db, params[0]!);
        if (!l) return notFound('location');
        if (body?.is_active === false && (l.is_default || l.is_system)) return fail(409, 'location.protected', 'אי אפשר להסיר את המיקום הזה');
        if (body?.name) l.name = body.name;
        if (body?.is_active === false) l.is_active = false;
        return ok(locOut(l));
      },
    ],
  ];
}

/* ── auth, users and invitations (B3/B4) ─────────────────────────────── */

type MUser = { id: string; email: string; full_name: string; role: 'owner' | 'admin'; is_active: boolean; totp_enabled: boolean; created_at: string };
type AuthState = { users: MUser[]; signedIn: boolean; pendingTotp: string | null };
/** Users and the session per mock Db (kept off the Db class so the seed stays as it was). */
const authOf = new WeakMap<Db, AuthState>();
export function authState(db: Db) {
  let s = authOf.get(db);
  if (!s) {
    const seedUser: MUser = { id: db.me.id, email: db.me.email, full_name: db.me.display_name, role: db.me.role, is_active: true, totp_enabled: false, created_at: daysAgo(90) };
    const owner: MUser = { id: 'user-owner', email: 'owner@pplus.local', full_name: 'יוסי בעלים', role: 'owner', is_active: true, totp_enabled: false, created_at: daysAgo(30) };
    authOf.set(db, (s = { users: [seedUser, owner], signedIn: true, pendingTotp: null }));
  }
  return s;
}

function authRoutes(): [string, RegExp, Handler][] {
  const expires = () => new Date(Date.now() + 24 * 3600_000).toISOString();
  // AUTH_MODE=dev answers: always the seed user, no CSRF token, no second factor pending.
  const session = (db: Db) => {
    const me = authState(db).users.find((u) => u.id === db.me.id)!;
    return {
      csrf_token: null,
      mfa_required: false,
      user: { ...db.me, totp_enabled: me.totp_enabled, tenant: { id: 'tenant-seed', slug: 'pplus', name_he: db.tenantProfile.name_he } },
    };
  };
  const signedOut = () => fail(401, 'auth.unauthenticated', 'יש להתחבר');
  const user = (db: Db, id: string) => authState(db).users.find((u) => u.id === id);
  return [
    ['GET', /^\/auth\/me$/, (db) => (authState(db).signedIn ? ok(session(db)) : signedOut())],
    [
      'POST',
      /^\/auth\/login$/,
      (db, { body }) => {
        if (!body?.email || !body?.password) return fail(401, 'auth.invalid_credentials', 'אימייל או סיסמה שגויים');
        authState(db).signedIn = true;
        return ok(session(db));
      },
    ],
    [
      'POST',
      /^\/auth\/(totp|recovery)$/,
      (db, { body }) => (body?.code ? ok(session(db)) : fail(422, 'auth.mfa_invalid', 'הקוד שגוי')),
    ],
    [
      'POST',
      /^\/auth\/logout$/,
      (db) => {
        authState(db).signedIn = false;
        return { status: 204 };
      },
    ],
    [
      'POST',
      /^\/auth\/totp\/enroll$/,
      (db) => {
        const me = user(db, db.me.id)!;
        if (me.totp_enabled) return fail(409, 'auth.totp_already_enabled', 'האימות הדו-שלבי כבר פעיל');
        const secret = 'JBSWY3DPEHPK3PXP';
        authState(db).pendingTotp = secret;
        return ok({ secret, otpauth_uri: `otpauth://totp/Pplus:${encodeURIComponent(me.email)}?secret=${secret}&issuer=Pplus` });
      },
    ],
    [
      'POST',
      /^\/auth\/totp\/confirm$/,
      (db, { body }) => {
        const st = authState(db);
        if (!st.pendingTotp) return fail(409, 'auth.totp_not_enrolled', 'לא התחלת הרשמה לאימות דו-שלבי');
        if (!/^\d{6}$/.test(body?.code ?? '')) return fail(422, 'auth.mfa_invalid', 'הקוד שגוי');
        st.pendingTotp = null;
        user(db, db.me.id)!.totp_enabled = true;
        return ok({ recovery_codes: Array.from({ length: 10 }, (_, i) => `rc${String(i).padStart(2, '0')}-mock`) });
      },
    ],
    ['POST', /^\/auth\/reset-password$/, (_db, { body }) => (body?.token && body?.password ? { status: 204 } : fail(404, 'auth.reset_invalid', 'הקישור אינו תקף'))],
    ['GET', /^\/users$/, (db) => (db.me.role === 'admin' ? ok(authState(db).users) : fail(403, 'auth.forbidden', 'אין הרשאה'))],
    [
      'PATCH',
      /^\/users\/([^/]+)$/,
      (db, { params, body }) => {
        const u = user(db, params[0]!);
        if (!u) return notFound('user');
        if (body?.role) u.role = body.role;
        if (typeof body?.is_active === 'boolean') u.is_active = body.is_active;
        return ok(u);
      },
    ],
    [
      'POST',
      /^\/users\/([^/]+)\/reset-link$/,
      (db, { params, body }) => {
        const u = user(db, params[0]!);
        if (!u) return notFound('user');
        if (body?.reset_totp) u.totp_enabled = false;
        return created({ user_id: u.id, reset_token: `tenant-seed.${db.nextId('reset')}`, expires_at: expires() });
      },
    ],
    [
      'POST',
      /^\/invitations$/,
      (db, { body }) => {
        if (authState(db).users.some((u) => u.email === body?.email)) return fail(409, 'user.email_taken', 'לאימייל הזה כבר יש משתמש');
        return created({ id: db.nextId('inv'), email: body.email, role: body.role, invite_token: `tenant-seed.${db.nextId('invite')}`, expires_at: expires() });
      },
    ],
    [
      'POST',
      /^\/invitations\/([^/]+)\/accept$/,
      (db, { body }) => {
        if (!body?.password) return fail(404, 'invitation.invalid', 'ההזמנה אינה תקפה');
        const u: MUser = { id: db.nextId('user'), email: 'new@pplus.local', full_name: body.full_name ?? 'משתמש חדש', role: 'owner', is_active: true, totp_enabled: false, created_at: new Date().toISOString() };
        authState(db).users.push(u);
        return created(u);
      },
    ],
  ];
}

/** Category and unit-of-measure CRUD (settings → קטגוריות ויחידות, use case C08). */
function catalogRefRoutes(): [string, RegExp, Handler][] {
  const dup = (field: string) =>
    fail(422, 'validation.failed', 'הנתונים לא תקינים', {
      errors: [{ code: 'duplicate', loc: ['body', field], message_he: 'הערך כבר קיים', message_en: 'duplicate' }],
    });
  return [
    [
      'POST',
      /^\/categories$/,
      (db, { body }) => {
        if (!body?.name_he?.trim()) return invalid('name_he', 'הזן שם');
        if (!/^[a-z0-9-]{1,64}$/.test(body?.slug ?? '')) return invalid('slug', 'מזהה לא תקין');
        if (db.categories.some((c) => c.slug === body.slug)) return dup('slug');
        const at = new Date().toISOString();
        const c = { id: db.nextId('cat'), slug: body.slug, name_he: body.name_he, name_en: body.name_en ?? null, sort: body.sort ?? 0, created_at: at, updated_at: at };
        db.categories.push(c as Db['categories'][number]);
        return created(c);
      },
    ],
    [
      'PATCH',
      /^\/categories\/([^/]+)$/,
      (db, { params, body }) => {
        const c = db.categories.find((x) => x.id === params[0]);
        if (!c) return notFound('category');
        if (body?.slug && db.categories.some((x) => x !== c && x.slug === body.slug)) return dup('slug');
        Object.assign(c, body, { updated_at: new Date().toISOString() });
        return ok(c);
      },
    ],
    [
      'DELETE',
      /^\/categories\/([^/]+)$/,
      (db, { params }) => {
        const c = db.categories.find((x) => x.id === params[0]);
        if (!c) return notFound('category');
        if (db.items.some((i) => i.category_id === c.id)) return fail(409, 'category.in_use', 'יש מוצרים בקטגוריה הזו');
        db.categories = db.categories.filter((x) => x !== c);
        return { status: 204 };
      },
    ],
    [
      'POST',
      /^\/uoms$/,
      (db, { body }) => {
        if (!body?.name_he?.trim()) return invalid('name_he', 'הזן שם');
        if (!/^[a-z_]{1,16}$/.test(body?.code ?? '')) return invalid('code', 'קוד לא תקין');
        if (db.uoms.some((u) => u.code === body.code)) return dup('code');
        const u = { code: body.code, name_he: body.name_he, name_en: body.name_en ?? null, precision: body.precision ?? 0, is_weight: !!body.is_weight };
        db.uoms.push(u as Db['uoms'][number]);
        return created(u);
      },
    ],
    [
      'PATCH',
      /^\/uoms\/([^/]+)$/,
      (db, { params, body }) => {
        const u = db.uoms.find((x) => x.code === params[0]);
        if (!u) return notFound('uom');
        Object.assign(u, body);
        return ok(u);
      },
    ],
    [
      'DELETE',
      /^\/uoms\/([^/]+)$/,
      (db, { params }) => {
        const u = db.uoms.find((x) => x.code === params[0]);
        if (!u) return notFound('uom');
        if (db.items.some((i) => i.base_uom_code === u.code || i.display_uom_code === u.code || i.units.some((x) => x.uom_code === u.code)))
          return fail(409, 'uom.in_use', 'יש מוצרים שמשתמשים ביחידה הזו');
        db.uoms = db.uoms.filter((x) => x !== u);
        return { status: 204 };
      },
    ],
  ];
}

export { daysAgo };
export type { Db, MDoc, MItem };
/* eslint-enable @typescript-eslint/no-explicit-any */
