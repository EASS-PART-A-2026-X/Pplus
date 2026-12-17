import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/*
 * openapi-fetch reads `fetch` when the client is created, so each test stubs it first and then
 * imports a fresh copy of the module.
 */
async function loadClient(fetchImpl: (req: Request) => Response | Promise<Response>) {
  // A relative base would not parse as a URL in Request; the real app uses '' and the Vite proxy.
  vi.stubEnv('VITE_API_ORIGIN', 'http://api.test');
  const calls: Request[] = [];
  vi.stubGlobal('fetch', vi.fn(async (input: Request) => {
    calls.push(input);
    return fetchImpl(input);
  }));
  vi.resetModules();
  const mod = await import('./client');
  return { ...mod, calls };
}

const json = (body: unknown, init: ResponseInit = {}) =>
  new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' }, ...init });

beforeEach(() => {
  vi.stubGlobal('fetch', undefined);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('ApiError', () => {
  it('uses the Hebrew message from the problem body', async () => {
    const { ApiError } = await loadClient(() => json({}));
    const err = new ApiError(409, { code: 'version.conflict', message_he: 'המסמך השתנה', title: 'Conflict' });
    expect(err.message).toBe('המסמך השתנה');
    expect(err.status).toBe(409);
    expect(err.code).toBe('version.conflict');
    expect(err.userMessage).toBe('המסמך השתנה');
  });

  it('falls back to the title, then to the HTTP status', async () => {
    const { ApiError } = await loadClient(() => json({}));
    expect(new ApiError(500, { title: 'Boom' }).message).toBe('Boom');
    expect(new ApiError(502, null).message).toBe('שגיאת שרת (502)');
    expect(new ApiError(502, null).code).toBe('unknown');
  });

  it('a validation failure shows the first field error in the user message', async () => {
    const { ApiError } = await loadClient(() => json({}));
    const err = new ApiError(422, {
      code: 'validation.failed',
      message_he: 'נתונים לא תקינים',
      errors: [{ message_he: 'שם חסר' }, { message_he: 'מחיר חסר' }],
    } as never);
    expect(err.userMessage).toBe('שם חסר');
  });

  it('a validation failure with no field errors shows the message', async () => {
    const { ApiError } = await loadClient(() => json({}));
    const err = new ApiError(422, { code: 'validation.failed', message_he: 'נתונים לא תקינים' });
    expect(err.userMessage).toBe('נתונים לא תקינים');
  });
});

describe('isNetworkError', () => {
  it('a fetch failure (TypeError) is a network error; other errors are not', async () => {
    const { isNetworkError } = await loadClient(() => json({}));
    expect(isNetworkError(new TypeError('Failed to fetch'))).toBe(true);
    expect(isNetworkError(new Error('x'))).toBe(false);
    expect(isNetworkError(null)).toBe(false);
  });
});

describe('the client', () => {
  it('sends a fresh Idempotency-Key on every mutating request', async () => {
    const { api, calls } = await loadClient(() => json({ ok: true }));
    await api.POST('/api/v1/items' as never, { body: {} } as never);
    await api.POST('/api/v1/items' as never, { body: {} } as never);
    const keys = calls.map((r) => r.headers.get('Idempotency-Key'));
    expect(keys[0]).toMatch(/^[0-9a-f-]{36}$/);
    expect(keys[1]).toMatch(/^[0-9a-f-]{36}$/);
    expect(keys[0]).not.toBe(keys[1]);
  });

  it('keeps a key the caller already sent', async () => {
    const { api, calls } = await loadClient(() => json({ ok: true }));
    await api.PATCH('/api/v1/items/{item_id}' as never, {
      params: { path: { item_id: 'x' } },
      headers: { 'Idempotency-Key': 'caller-key' },
      body: {},
    } as never);
    expect(calls[0]!.headers.get('Idempotency-Key')).toBe('caller-key');
  });

  it('does not add a key to reads', async () => {
    const { api, calls } = await loadClient(() => json({ items: [] }));
    await api.GET('/api/v1/uoms' as never);
    expect(calls[0]!.headers.has('Idempotency-Key')).toBe(false);
  });

  it('sends requests to the configured API origin', async () => {
    const { api, calls } = await loadClient(() => json({ items: [] }));
    await api.GET('/api/v1/uoms' as never);
    expect(calls[0]!.url).toBe('http://api.test/api/v1/uoms');
  });
});

describe('unwrap and unwrapWithTotal', () => {
  it('unwrap returns the data on success', async () => {
    const { unwrap } = await loadClient(() => json({}));
    const response = new Response(null, { status: 200 });
    await expect(unwrap(Promise.resolve({ data: { a: 1 }, response }))).resolves.toEqual({ a: 1 });
  });

  it('unwrap throws an ApiError carrying the problem body on failure', async () => {
    const { unwrap, ApiError } = await loadClient(() => json({}));
    const response = new Response(null, { status: 404 });
    const p = unwrap(Promise.resolve({ error: { code: 'item.not_found', message_he: 'לא נמצא' }, response }));
    await expect(p).rejects.toBeInstanceOf(ApiError);
    await expect(p).rejects.toMatchObject({ status: 404, code: 'item.not_found', message: 'לא נמצא' });
  });

  it('unwrap throws even without a problem body', async () => {
    const { unwrap } = await loadClient(() => json({}));
    await expect(unwrap(Promise.resolve({ response: new Response(null, { status: 500 }) }))).rejects.toMatchObject({
      status: 500,
      code: 'unknown',
    });
  });

  it('unwrapWithTotal reads X-Total-Count, or null when absent', async () => {
    const { unwrapWithTotal } = await loadClient(() => json({}));
    const withHeader = new Response(null, { status: 200, headers: { 'X-Total-Count': '230' } });
    await expect(unwrapWithTotal(Promise.resolve({ data: [1], response: withHeader }))).resolves.toEqual({ data: [1], total: 230 });
    const without = new Response(null, { status: 200 });
    await expect(unwrapWithTotal(Promise.resolve({ data: [], response: without }))).resolves.toEqual({ data: [], total: null });
  });

  it('unwrapWithTotal throws on failure', async () => {
    const { unwrapWithTotal, ApiError } = await loadClient(() => json({}));
    await expect(
      unwrapWithTotal(Promise.resolve({ error: { code: 'x' }, response: new Response(null, { status: 403 }) })),
    ).rejects.toBeInstanceOf(ApiError);
  });
});

describe('CSRF header', () => {
  const ok = () => json({});

  it('adds X-CSRF-Token to every mutating request once a token is known', async () => {
    const { api, setCsrfToken, calls } = await loadClient(ok);
    setCsrfToken('tok-123');
    const call = api as unknown as Record<string, (path: string, init: object) => Promise<unknown>>;
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      await call[method]!('/api/v1/vehicles', {});
    }
    expect(calls.map((c) => c.headers.get('X-CSRF-Token'))).toEqual(['tok-123', 'tok-123', 'tok-123', 'tok-123']);
  });

  it('leaves reads alone', async () => {
    const { api, setCsrfToken, calls } = await loadClient(ok);
    setCsrfToken('tok-123');
    await api.GET('/api/v1/vehicles' as never, {} as never);
    expect(calls[0]?.headers.has('X-CSRF-Token')).toBe(false);
  });

  it('sends none without a token (AUTH_MODE=dev)', async () => {
    const { api, calls } = await loadClient(ok);
    await api.POST('/api/v1/vehicles' as never, {} as never);
    expect(calls[0]?.headers.has('X-CSRF-Token')).toBe(false);
  });

  it('falls back to the readable pplus_csrf cookie after a reload', async () => {
    document.cookie = 'pplus_csrf=from-cookie';
    try {
      const { api, calls } = await loadClient(ok);
      await api.POST('/api/v1/vehicles' as never, {} as never);
      expect(calls[0]?.headers.get('X-CSRF-Token')).toBe('from-cookie');
    } finally {
      document.cookie = 'pplus_csrf=; max-age=0';
    }
  });

  it('keeps the idempotency key next to it', async () => {
    const { api, setCsrfToken, calls } = await loadClient(ok);
    setCsrfToken('t');
    await api.POST('/api/v1/vehicles' as never, {} as never);
    expect(calls[0]?.headers.get('Idempotency-Key')).toBeTruthy();
  });
});

describe('401 handling', () => {
  const unauthorized = () => json({ code: 'auth.unauthenticated' }, { status: 401 });

  it('calls the registered handler when a data request answers 401', async () => {
    const { api, setUnauthorizedHandler } = await loadClient(unauthorized);
    const handler = vi.fn();
    setUnauthorizedHandler(handler);
    await api.GET('/api/v1/vehicles' as never, {} as never);
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it('does not for a wrong password or the /auth/me bootstrap', async () => {
    const { api, setUnauthorizedHandler } = await loadClient(unauthorized);
    const handler = vi.fn();
    setUnauthorizedHandler(handler);
    await api.POST('/api/v1/auth/login', { body: { email: 'a@b.c', password: 'x' } });
    await api.GET('/api/v1/auth/me');
    expect(handler).not.toHaveBeenCalled();
  });

  it('ignores other failures', async () => {
    const { api, setUnauthorizedHandler } = await loadClient(() => json({}, { status: 500 }));
    const handler = vi.fn();
    setUnauthorizedHandler(handler);
    await api.GET('/api/v1/vehicles' as never, {} as never);
    expect(handler).not.toHaveBeenCalled();
  });
});
