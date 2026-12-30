import { vi } from 'vitest';
import type { Item } from '@/api/client';
import { facetsOf, filterAndSort, pageOf, toSearchParams, type ItemCtx } from './item-query';

/*
 * An in-memory stand-in for the typed API client (`api` from src/api/client.ts). It answers the
 * documented paths from a fixture store and returns openapi-fetch-shaped results, so the real
 * hooks, `unwrap` helpers and pages run unchanged. Tests reset and seed it with `setFixtures`.
 *
 * Mutations are recorded in `calls` (method, path, body) and answered with the fixture named
 * by `responses`, so a test can assert what was sent.
 */

export type Fixtures = Record<string, unknown>;

export const fake = {
  fixtures: {} as Fixtures,
  calls: [] as { method: string; path: string; body?: unknown; params?: unknown }[],
  /** Forced failures: `${METHOD} ${path}` → status and problem body, consumed once. */
  failures: new Map<string, { status: number; body: unknown }>(),
};

export function setFixtures(f: Fixtures) {
  fake.fixtures = f;
  fake.calls = [];
  fake.failures.clear();
}

function respond(method: string, path: string, opts: { params?: { path?: Record<string, string>; query?: Record<string, unknown> }; body?: unknown } = {}) {
  fake.calls.push({ method, path, body: opts.body, params: opts.params });
  const key = `${method} ${path}`;
  const failure = fake.failures.get(key);
  if (failure) {
    fake.failures.delete(key);
    return { data: undefined, error: failure.body, response: new Response(null, { status: failure.status }) };
  }
  const route = routes[`${method} ${path}`];
  const payload = route ? route(opts) : undefined;
  if (payload === undefined) {
    return { data: undefined, error: { code: 'not_found', message_he: 'לא נמצא', title: 'Not found' }, response: new Response(null, { status: 404 }) };
  }
  const { data, total, status = 200 } = payload as { data: unknown; total?: number; status?: number };
  const headers: Record<string, string> = total !== undefined ? { 'X-Total-Count': String(total) } : {};
  return { data, error: undefined, response: new Response(null, { status, headers }) };
}

// Fixtures are loosely typed on purpose: each test seeds only the shapes it needs.
const f = (k: string): any => fake.fixtures[k];
const fixtureCtx = (): ItemCtx => {
  const cats = (f('categories') as { id: string; slug: string; name_he: string }[]) ?? [];
  return { slugOf: (id) => cats.find((c) => c.id === id)?.slug, categoryName: (id) => cats.find((c) => c.id === id)?.name_he };
};
const page = (items: unknown[], next: string | null = null) => ({ data: { items, next_cursor: next }, total: items.length });

/** A document as the API would answer after a transition: the stored copy, with the new status and one posted move per line. */
function transition(id: string, patch: Record<string, unknown>) {
  const base = (f('documentDetails')?.[id] ?? ((f('documents') as { id: string }[]) ?? []).find((d) => d.id === id) ?? { id, lines: [] }) as Record<string, unknown> & { lines: { moves?: unknown[] }[]; version?: number };
  const posted = patch.status === 'posted';
  return {
    ...base,
    ...patch,
    version: (base.version ?? 1) + 1,
    lines: base.lines.map((l) => ({ ...l, moves: posted ? [{}] : (l.moves ?? []) })),
  };
}

/** A draft as the API returns it right after creation: complete timestamps and the body's lines. */
function newDraft(kind: string, id: string, body: unknown) {
  const b = (body ?? {}) as { lines?: { item_id: string; qty: string; uom_code: string; note?: string | null }[]; supplier_id?: string; customer_id?: string; reason_code?: string; external_ref?: string | null; notes?: string | null; occurred_at?: string };
  const now = new Date().toISOString();
  return {
    id,
    kind,
    status: 'draft',
    number: null,
    display_number: null,
    external_ref: b.external_ref ?? null,
    occurred_at: b.occurred_at ?? now,
    posted_at: null,
    posted_by: null,
    notes: b.notes ?? null,
    source: 'manual',
    ref_document_id: null,
    reversed_by_document_id: null,
    cancelled_at: null,
    version: 1,
    created_at: now,
    updated_at: now,
    supplier_id: b.supplier_id,
    customer_id: b.customer_id,
    reason_code: b.reason_code,
    lines: (b.lines ?? []).map((l, i) => ({ id: `${id}-${i}`, item_id: l.item_id, qty: l.qty, uom_code: l.uom_code, qty_base: l.qty, note: l.note ?? null, moves: [] })),
  };
}

type FakeNote = { id: string; body: string; author_name: string | null; created_at: string };
const notesOf = (key: string): FakeNote[] => {
  const all = (fake.fixtures.notes ??= {}) as Record<string, FakeNote[]>;
  return (all[key] ??= []);
};
let noteSeq = 0;
/** Newest first, like the API. */
const notesPage = (key: string) => page([...notesOf(key)].sort((a, b) => b.created_at.localeCompare(a.created_at)));
function addNote(key: string, body: unknown) {
  noteSeq += 1;
  const note: FakeNote = { id: `note-${noteSeq}`, body: (body as { body: string }).body, author_name: 'מנהל', created_at: new Date(Date.UTC(2026, 0, 1, 0, 0, noteSeq)).toISOString() };
  notesOf(key).push(note);
  return { data: note, status: 201 };
}
function dropNote(key: string, id: string | undefined) {
  const list = notesOf(key);
  const i = list.findIndex((n) => n.id === id);
  if (i < 0) return undefined;
  list.splice(i, 1);
  return { data: undefined, status: 204 };
}

/** Route table: method + path template → handler reading the fixture store. */
const routes: Record<string, (o: { params?: { path?: Record<string, string>; query?: Record<string, unknown> }; body?: unknown }) => unknown> = {
  'GET /api/v1/tenant/shape': () => ({ data: f('shape') }),
  'GET /api/v1/tenant/capabilities': () => ({ data: f('capabilities') ?? {} }),
  'PATCH /api/v1/tenant/capabilities': () => ({ data: f('capabilities') ?? {} }),
  'PATCH /api/v1/tenant/rules': () => ({ data: f('rules') ?? {} }),
  'GET /api/v1/uoms': () => ({ data: { items: f('uoms') ?? [] } }),
  'POST /api/v1/uoms': (o) => ({ data: o.body, status: 201 }),
  'PATCH /api/v1/uoms/{code}': (o) => ({ data: { ...(o.body as object), code: o.params?.path?.code } }),
  'DELETE /api/v1/uoms/{code}': () => ({ data: undefined, status: 204 }),
  'GET /api/v1/vehicles': () => ({ data: { items: f('vehicles') ?? [], next_cursor: null } }),
  'POST /api/v1/vehicles': (o) => ({ data: { id: 'v-new', is_active: true, pallet_spots: 4, driver_name: null, ...(o.body as object) }, status: 201 }),
  'PATCH /api/v1/vehicles/{vehicle_id}': (o) => ({ data: { id: o.params?.path?.vehicle_id, name: 'משאית', plate: '12-345-67', kind: 'medium', payload_kg: '1000', cargo_length_m: '6', cargo_width_m: '2.4', cargo_height_m: '2.5', driver_name: null, is_active: true, pallet_spots: 6, ...(o.body as object) } }),
  'DELETE /api/v1/vehicles/{vehicle_id}': () => ({ data: undefined, status: 204 }),
  'GET /api/v1/health': () => ({ data: { status: 'ok', version: '1.2.3' } }),
  'POST /api/v1/admin/ledger/rebuild': () => ({ data: { drift_count: 0 }, status: 200 }),
  'POST /api/v1/adjustment-reasons': (o) => ({ data: o.body, status: 201 }),
  'PATCH /api/v1/adjustment-reasons/{code}': (o) => ({ data: { ...(o.body as object), code: o.params?.path?.code } }),
  'GET /api/v1/categories': () => ({ data: { items: f('categories') ?? [] } }),
  'POST /api/v1/categories': (o) => ({ data: { id: 'new-cat', ...(o.body as object) }, status: 201 }),
  'GET /api/v1/locations': () => ({ data: { items: f('locations') ?? [] } }),
  'POST /api/v1/locations': (o) => ({ data: { id: 'new-loc', ...(o.body as object) }, status: 201 }),
  'GET /api/v1/warehouses': () => ({ data: { items: f('warehouses') ?? [] } }),
  'PUT /api/v1/warehouses/{location_id}/layout': (o) => ({ data: { version: Number((o.body as { version: number }).version) + 1 } }),
  'GET /api/v1/adjustment-reasons': () => ({ data: { items: f('reasons') ?? [] } }),
  'GET /api/v1/customers': () => ({ data: { items: f('customers') ?? [], next_cursor: null } }),
  'POST /api/v1/customers': (o) => ({ data: { id: 'new-c', ...(o.body as object) }, status: 201 }),
  'GET /api/v1/suppliers': () => ({ data: { items: f('suppliers') ?? [], next_cursor: null } }),
  'POST /api/v1/suppliers': (o) => ({ data: { id: 'new-s', ...(o.body as object) }, status: 201 }),
  'GET /api/v1/items': (o) => {
    const items = (f('items') as { is_active?: boolean; below_reorder_point?: boolean }[]) ?? [];
    const q = String(o.params?.query?.q ?? '').trim().toLowerCase();
    const barcode = o.params?.query?.barcode;
    const byCode = barcode ? items.filter((i) => (i as { barcode?: string | null }).barcode === barcode) : items;
    const searched = q ? byCode.filter((i) => JSON.stringify([(i as { name_he?: string }).name_he, (i as { sku?: string }).sku]).toLowerCase().includes(q)) : byCode;
    const cut = o.params?.query?.below_reorder_point ? searched.filter((i) => (i as { low?: boolean }).low) : searched;
    // Facets, sort and `page` as the backend applies them (IF1–IF5); without `page`, the whole list as before.
    const query = toSearchParams(o.params?.query);
    const rows = filterAndSort(cut as Item[], query, fixtureCtx());
    return { data: query.has('page') ? pageOf(rows, query) : { items: rows }, total: rows.length };
  },
  'GET /api/v1/items/facets': (o) => {
    const items = (f('items') as Item[]) ?? [];
    const q = String(o.params?.query?.q ?? '').trim().toLowerCase();
    const searched = q ? items.filter((i) => JSON.stringify([i.name_he, i.sku]).toLowerCase().includes(q)) : items;
    return { data: facetsOf(searched, toSearchParams(o.params?.query), fixtureCtx()) };
  },
  'POST /api/v1/items': (o) => ({ data: { id: 'new-item', ...(o.body as object) }, status: 201 }),
  'GET /api/v1/items/{item_id}': (o) => {
    const it = ((f('items') as { id: string }[]) ?? []).find((x) => x.id === o.params?.path?.item_id);
    return it ? { data: f('itemDetails')?.[it.id] ?? it } : undefined;
  },
  'PATCH /api/v1/items/{item_id}': (o) => ({ data: { ...(o.body as object), id: o.params?.path?.item_id } }),
  'GET /api/v1/items/{item_id}/units': (o) => ({ data: f('units')?.[o.params?.path?.item_id ?? ''] ?? [] }),
  'PUT /api/v1/items/{item_id}/units': (o) => ({ data: o.body }),
  'GET /api/v1/items/{item_id}/explain': () => ({ data: f('explain') ?? { arithmetic: [], reservations: [] } }),
  'POST /api/v1/items/{item_id}/publish': () => ({ data: {} }),
  'POST /api/v1/items/{item_id}/unpublish': () => ({ data: {} }),
  'GET /api/v1/moves': () => page((f('moves') as unknown[]) ?? []),
  'GET /api/v1/documents': (o) => {
    const kind = o.params?.query?.kind;
    const status = o.params?.query?.status;
    let docs = (f('documents') as { kind: string; status: string; partner_id?: string }[]) ?? [];
    if (kind) docs = docs.filter((d) => d.kind === kind);
    if (status) docs = docs.filter((d) => d.status === status);
    return page(docs);
  },
  'GET /api/v1/documents/{document_id}': (o) => {
    const d = ((f('documents') as { id: string }[]) ?? []).find((x) => x.id === o.params?.path?.document_id);
    return d ? { data: f('documentDetails')?.[d.id] ?? d } : undefined;
  },
  'POST /api/v1/receipts': (o) => ({ data: newDraft('receipt', 'new-r', o.body), status: 201 }),
  'POST /api/v1/shipments': (o) => ({ data: newDraft('shipment', 'new-sh', o.body), status: 201 }),
  'POST /api/v1/adjustments': (o) => ({ data: newDraft('adjustment', 'new-adj', o.body), status: 201 }),
  'PATCH /api/v1/documents/{document_id}': (o) => ({ data: { ...(o.body as object), id: o.params?.path?.document_id } }),
  'POST /api/v1/documents/{document_id}/post': (o) => ({ data: transition(o.params?.path?.document_id ?? '', { status: 'posted', posted_at: new Date().toISOString(), display_number: f('nextNumber') ?? 'RCT-000002' }) }),
  'POST /api/v1/documents/{document_id}/approve': (o) => ({ data: transition(o.params?.path?.document_id ?? '', { status: 'approved' }) }),
  'POST /api/v1/documents/{document_id}/reverse': (o) => ({ data: { ...transition(o.params?.path?.document_id ?? '', {}), id: 'rev-1', source: 'reversal', status: 'posted', display_number: 'RCT-000009', ref_document_id: o.params?.path?.document_id } }),
  'DELETE /api/v1/documents/{document_id}': () => ({ data: undefined, status: 204 }),
  'GET /api/v1/tenant/profile': () => ({ data: f('profile') ?? { name_he: 'העסק', name_en: null, tax_id: null, address: null } }),
  'PATCH /api/v1/tenant/profile': (o) => {
    fake.fixtures.profile = { ...(f('profile') ?? { name_he: 'העסק', name_en: null, tax_id: null, address: null }), ...(o.body as object) };
    return { data: fake.fixtures.profile };
  },
  // Partner notes (phase B1): an in-memory list per partner in `fixtures.notes`, keyed `customer:<id>` / `supplier:<id>`.
  'GET /api/v1/customers/{customer_id}/notes': (o) => notesPage(`customer:${o.params?.path?.customer_id}`),
  'GET /api/v1/suppliers/{supplier_id}/notes': (o) => notesPage(`supplier:${o.params?.path?.supplier_id}`),
  'POST /api/v1/customers/{customer_id}/notes': (o) => addNote(`customer:${o.params?.path?.customer_id}`, o.body),
  'POST /api/v1/suppliers/{supplier_id}/notes': (o) => addNote(`supplier:${o.params?.path?.supplier_id}`, o.body),
  'DELETE /api/v1/customers/{customer_id}/notes/{note_id}': (o) => dropNote(`customer:${o.params?.path?.customer_id}`, o.params?.path?.note_id),
  'DELETE /api/v1/suppliers/{supplier_id}/notes/{note_id}': (o) => dropNote(`supplier:${o.params?.path?.supplier_id}`, o.params?.path?.note_id),
  'GET /api/v1/audit': () => page((f('audit') as unknown[]) ?? []),
  // Users and sign-in (B3, B4): `fixtures.users` is the list, `fixtures.auth` the /auth/me answer.
  'GET /api/v1/auth/me': () => ({ data: f('auth') ?? { user: { id: 'u-me', totp_enabled: false }, csrf_token: null, mfa_required: false } }),
  'GET /api/v1/users': () => (f('usersForbidden') ? undefined : { data: f('users') ?? [] }),
  'PATCH /api/v1/users/{user_id}': (o) => {
    const row = ((f('users') as { id: string }[]) ?? []).find((u) => u.id === o.params?.path?.user_id);
    return row ? { data: { ...row, ...(o.body as object) } } : undefined;
  },
  'POST /api/v1/invitations': (o) => ({ data: { id: 'inv-1', expires_at: '2026-12-02T08:00:00Z', ...(o.body as object), invite_token: 'tenant-1.invite-secret' }, status: 201 }),
  'POST /api/v1/users/{user_id}/reset-link': (o) => ({ data: { user_id: o.params?.path?.user_id, expires_at: '2026-12-02T08:00:00Z', reset_token: 'tenant-1.reset-secret' }, status: 201 }),
  'POST /api/v1/invitations/{token}/accept': () => ({ data: {}, status: 201 }),
  'POST /api/v1/auth/reset-password': () => ({ data: undefined, status: 204 }),
  'POST /api/v1/auth/totp/enroll': () => ({ data: { secret: 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP', otpauth_uri: 'otpauth://totp/Pplus:a%40b.co?secret=JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP&issuer=Pplus' } }),
  'POST /api/v1/auth/totp/confirm': () => ({ data: { recovery_codes: Array.from({ length: 10 }, (_, i) => `ABCDE-FGH2${i}`) } }),
  'GET /api/v1/admin/ledger/checks': () => ({ data: { items: f('checks') ?? [] } }),
};

/** The `api` object the app imports. Every method is a spy so tests can read `fake.calls` too. */
export const fakeApiClient = {
  GET: vi.fn((path: string, opts?: never) => respond('GET', path, opts)),
  POST: vi.fn((path: string, opts?: never) => respond('POST', path, opts)),
  PATCH: vi.fn((path: string, opts?: never) => respond('PATCH', path, opts)),
  PUT: vi.fn((path: string, opts?: never) => respond('PUT', path, opts)),
  DELETE: vi.fn((path: string, opts?: never) => respond('DELETE', path, opts)),
  use: vi.fn(),
};
