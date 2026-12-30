import createClient, { type Middleware } from 'openapi-fetch';
import type { components, paths } from './schema';

export type Schemas = components['schemas'];
export type Item = Schemas['ItemSummaryOut'];
export type ItemFull = Schemas['ItemOut'];
export type ItemFacets = Schemas['ItemFacetsOut'];
export type FacetOption = Schemas['FacetOption'];
export type ItemStat = Schemas['ItemStatOut'];
export type UnitNode = Schemas['UnitNodeOut'];
export type Move = Schemas['app__modules__ledger__schemas__StockMoveOut'];
export type DocSummary = Schemas['DocumentSummaryOut'];
export type DocKind = DocSummary['kind'];
export type DocStatus = DocSummary['status'];
export type DocLine = Schemas['LineOut'];
export type Customer = Schemas['CustomerOut'];
export type Supplier = Schemas['SupplierOut'];
export type Category = Schemas['CategoryOut'];
export type Uom = Schemas['UomOut'];
export type Reason = Schemas['AdjustmentReasonOut'];
export type Location = Schemas['LocationOut'];
export type Shape = Schemas['TenantShapeOut'];
export type Rules = Schemas['Rules'];
export type Capability = Schemas['Capability'];
export type Explain = Schemas['ExplainNumber'];
export type Audit = Schemas['AuditOut'];
export type BalanceCheck = Schemas['BalanceCheckOut'];
export type Problem = Schemas['ProblemOut'];
export type Vehicle = Schemas['VehicleOut'];
export type VehicleIn = Schemas['VehicleIn'];
export type VehiclePatch = Schemas['VehiclePatch'];
export type DockRow = Schemas['DockRow'];
export type DockAssignment = Schemas['DockAssignmentOut'];
export type AuthSession = Schemas['AuthOut'];
export type UserRow = Schemas['UserOut'];
export type UserRole = UserRow['role'];

/** A document as the API returns it: receipt / shipment / adjustment share one anatomy. */
export type Doc = {
  id: string;
  kind: DocKind;
  number: number | null;
  display_number: string | null;
  status: DocStatus;
  external_ref: string | null;
  occurred_at: string;
  notes: string | null;
  source: string;
  ref_document_id: string | null;
  reversed_by_document_id: string | null;
  posted_at: string | null;
  posted_by: string | null;
  cancelled_at: string | null;
  version: number;
  created_at: string;
  updated_at: string;
  lines: DocLine[];
  supplier_id?: string;
  customer_id?: string;
  reason_code?: string;
};

/** RFC 9457 problem+json, with the backend's Hebrew message (00 §8: say what happened and what to do). */
export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly problem: Partial<Problem> | null;
  constructor(status: number, problem: Partial<Problem> | null) {
    super(problem?.message_he ?? problem?.title ?? `שגיאת שרת (${status})`);
    this.status = status;
    this.code = problem?.code ?? 'unknown';
    this.problem = problem;
  }
  /** One line for a toast: the Hebrew message plus the first field error, if any. */
  get userMessage(): string {
    const first = this.problem?.errors?.[0];
    if (first && this.code === 'validation.failed') return `${first.message_he}`;
    return this.message;
  }
}

export const isNetworkError = (e: unknown) => e instanceof TypeError;

const MUTATING = new Set(['POST', 'PATCH', 'PUT', 'DELETE']);

/** Every mutating request carries a fresh Idempotency-Key (CLAUDE.md non-negotiables). */
const idempotency: Middleware = {
  onRequest({ request }) {
    if (MUTATING.has(request.method) && !request.headers.has('Idempotency-Key')) {
      request.headers.set('Idempotency-Key', crypto.randomUUID());
    }
    return request;
  },
};

/** The session's CSRF token (from POST /auth/login or GET /auth/me); null in AUTH_MODE=dev, which has none. */
let csrfToken: string | null = null;
export const setCsrfToken = (token: string | null) => {
  csrfToken = token;
};

/** The readable `pplus_csrf` cookie: after a reload the token is there before /auth/me answers. */
function csrfFromCookie(): string | null {
  if (typeof document === 'undefined') return null;
  const hit = document.cookie.split('; ').find((c) => c.startsWith('pplus_csrf='));
  return hit ? decodeURIComponent(hit.slice('pplus_csrf='.length)) : null;
}

/** The CSRF header of the current session, for mutating calls that use `fetch` directly; empty without one. */
export function csrfHeaders(): Record<string, string> {
  const token = csrfToken ?? csrfFromCookie();
  return token ? { 'X-CSRF-Token': token } : {};
}

/** Double-submit CSRF (design §9): every mutating request carries the session's token when there is one. */
const csrf: Middleware = {
  onRequest({ request }) {
    if (MUTATING.has(request.method) && !request.headers.has('X-CSRF-Token')) {
      const token = csrfToken ?? csrfFromCookie();
      if (token) request.headers.set('X-CSRF-Token', token);
    }
    return request;
  },
};

let onUnauthorized: (() => void) | null = null;
/** Registers what happens when the session is gone (the app sends the person to /login). */
export const setUnauthorizedHandler = (fn: (() => void) | null) => {
  onUnauthorized = fn;
};

/** A 401 anywhere but the sign-in itself (wrong password) and the bootstrap check means the session ended. */
const unauthorized: Middleware = {
  onResponse({ request, response }) {
    const path = new URL(request.url).pathname;
    if (response.status === 401 && !path.endsWith('/auth/login') && !path.endsWith('/auth/me')) onUnauthorized?.();
    return response;
  },
};

export const api = createClient<paths>({
  baseUrl: import.meta.env.VITE_API_ORIGIN ?? '',
});
api.use(idempotency);
api.use(csrf);
api.use(unauthorized);

/** Unwraps an openapi-fetch result: returns data, throws ApiError with the problem body. */
export async function unwrap<T>(
  p: Promise<{ data?: T; error?: unknown; response: Response }>,
): Promise<T> {
  const { data, error, response } = await p;
  if (!response.ok) {
    throw new ApiError(response.status, (error as Partial<Problem>) ?? null);
  }
  return data as T;
}

/** Same, but also returns X-Total-Count where the list endpoint provides it. */
export async function unwrapWithTotal<T>(
  p: Promise<{ data?: T; error?: unknown; response: Response }>,
): Promise<{ data: T; total: number | null }> {
  const { data, error, response } = await p;
  if (!response.ok) throw new ApiError(response.status, (error as Partial<Problem>) ?? null);
  const raw = response.headers.get('X-Total-Count');
  return { data: data as T, total: raw === null ? null : Number(raw) };
}
