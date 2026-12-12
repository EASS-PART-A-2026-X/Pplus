import { act, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const get = vi.hoisted(() => vi.fn());
vi.mock('../../api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/client')>();
  return { ...actual, api: { GET: get, POST: vi.fn(), PATCH: vi.fn(), PUT: vi.fn(), DELETE: vi.fn(), use: vi.fn() } };
});

import { INVALIDATION, useConversation, useDecideActions, useSendMessage } from './hooks';
import { qk } from '../../api/hooks';

const enc = new TextEncoder();
const sse = (...frames: Array<[string, unknown]>) =>
  new Response(
    new ReadableStream<Uint8Array>({
      start(c) {
        for (const [ev, data] of frames) c.enqueue(enc.encode(`event: ${ev}\ndata: ${JSON.stringify(data)}\n\n`));
        c.close();
      },
    }),
    { status: 200 },
  );

function setup() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  return { client, wrapper };
}

const card = (id: string) => ({
  id: `a-${id}`,
  tool_call_id: id,
  tool: 'adjust_stock',
  preview: { title_he: 't', title_en: 't', lines: [], confirm_label_he: 'אשר' },
  invalidates: ['stock'],
  status: 'pending',
  expires_at: '2026-12-12T10:00:00Z',
});

const detail = (ids: string[]) => ({
  data: { id: 'c1', title: null, messages: [], pending: ids.map(card) },
  error: undefined,
  response: new Response(null, { status: 200 }),
});

let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
  get.mockReset();
  fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

describe('INVALIDATION', () => {
  it('maps tags to existing query keys', () => {
    expect(INVALIDATION.items).toContainEqual([...qk.items]);
    expect(INVALIDATION.stock).toContainEqual([...qk.items]);
    expect(INVALIDATION.stock).toContainEqual([...qk.moves]);
    expect(INVALIDATION.documents).toContainEqual([...qk.docs]);
    expect(INVALIDATION.partners).toContainEqual([...qk.customers]);
    expect(INVALIDATION.partners).toContainEqual([...qk.suppliers]);
  });
});

describe('useSendMessage', () => {
  it('collects steps, and done with ["stock"] invalidates the stock keys', async () => {
    fetchMock.mockResolvedValue(
      sse(
        ['tool_start', { tool: 'search_items', label_he: 'מחפש' }],
        ['tool_end', { tool: 'search_items', ok: true }],
        ['done', { text: 'הנה', invalidates: ['stock'] }],
      ),
    );
    const { client, wrapper } = setup();
    const spy = vi.spyOn(client, 'invalidateQueries');
    const { result } = renderHook(() => useSendMessage('c1'), { wrapper });
    await act(async () => {
      await result.current.send('כמה יש', { route: '/items' });
    });
    expect(result.current.steps).toEqual([{ tool: 'search_items', label_he: 'מחפש', status: 'ok' }]);
    expect(result.current.streaming).toBe(false);
    const keys = spy.mock.calls.map((c) => (c[0] as { queryKey: unknown[] }).queryKey);
    expect(keys).toContainEqual([...qk.items]);
    expect(keys).toContainEqual([...qk.moves]);
    expect(keys).toContainEqual(['assistant', 'conversation', 'c1']);
    const body = JSON.parse(fetchMock.mock.calls[0]![1].body);
    expect(body).toEqual({ text: 'כמה יש', page: { route: '/items' } });
  });

  it('exposes error code and reuses the idempotency key on retry', async () => {
    fetchMock
      .mockRejectedValueOnce(new TypeError('network'))
      .mockResolvedValueOnce(sse(['done', { text: 'ok', invalidates: [] }]));
    const { wrapper } = setup();
    const { result } = renderHook(() => useSendMessage('c1'), { wrapper });
    await act(async () => {
      await result.current.send('שלום');
    });
    expect(result.current.error).toBeTruthy();
    await act(async () => {
      await result.current.retry();
    });
    expect(result.current.error).toBeUndefined();
    const k1 = fetchMock.mock.calls[0]![1].headers['Idempotency-Key'];
    const k2 = fetchMock.mock.calls[1]![1].headers['Idempotency-Key'];
    expect(k1).toBeTruthy();
    expect(k2).toBe(k1);
    // a fresh send gets a fresh key
    fetchMock.mockResolvedValueOnce(sse(['done', { text: 'ok', invalidates: [] }]));
    await act(async () => {
      await result.current.send('עוד');
    });
    expect(fetchMock.mock.calls[2]![1].headers['Idempotency-Key']).not.toBe(k1);
  });

  it('surfaces a problem code (turn in progress)', async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ code: 'assistant.turn_in_progress' }), { status: 409 }));
    const { wrapper } = setup();
    const { result } = renderHook(() => useSendMessage('c1'), { wrapper });
    await act(async () => {
      await result.current.send('x');
    });
    expect(result.current.error).toBe('assistant.turn_in_progress');
  });

  it('surfaces a stream error event code', async () => {
    fetchMock.mockResolvedValue(sse(['error', { code: 'assistant.unavailable', message_he: 'a', message_en: 'b' }]));
    const { wrapper } = setup();
    const { result } = renderHook(() => useSendMessage('c1'), { wrapper });
    await act(async () => {
      await result.current.send('x');
    });
    expect(result.current.error).toBe('assistant.unavailable');
  });
});

describe('useConversation', () => {
  it('fetches the conversation detail', async () => {
    get.mockResolvedValue(detail(['t1']));
    const { wrapper } = setup();
    const { result } = renderHook(() => useConversation('c1'), { wrapper });
    await waitFor(() => expect(result.current.data?.pending).toHaveLength(1));
  });
});

describe('useDecideActions', () => {
  const doneStream = () => sse(['done', { text: 'בוצע', invalidates: ['stock'] }]);

  it('submits at once when there is a single card', async () => {
    get.mockResolvedValue(detail(['t1']));
    fetchMock.mockResolvedValue(doneStream());
    const { wrapper } = setup();
    const { result } = renderHook(() => useDecideActions('c1', 3), { wrapper });
    await waitFor(() => expect(result.current.cardCount).toBe(1));
    await act(async () => {
      result.current.choose('t1', true);
    });
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe('/api/v1/assistant/conversations/c1/actions');
    expect(JSON.parse(init.body)).toEqual({ turn: 3, decisions: [{ tool_call_id: 't1', approved: true }] });
    expect(init.headers['Idempotency-Key']).toBeTruthy();
  });

  it('with two cards waits for submit, allows changing, and sends the current choices', async () => {
    get.mockResolvedValue(detail(['t1', 't2']));
    fetchMock.mockResolvedValue(doneStream());
    const { wrapper } = setup();
    const { result } = renderHook(() => useDecideActions('c1', 4), { wrapper });
    await waitFor(() => expect(result.current.cardCount).toBe(2));
    expect(result.current.canSubmit).toBe(false);

    act(() => result.current.choose('t1', true));
    expect(result.current.canSubmit).toBe(false); // t2 undecided
    await act(async () => {
      await result.current.submit(); // refused while undecided
    });
    expect(fetchMock).not.toHaveBeenCalled();

    act(() => result.current.choose('t2', true));
    act(() => result.current.choose('t1', false)); // change of mind
    expect(result.current.choices).toEqual({ t1: false, t2: true });
    expect(result.current.canSubmit).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();

    await act(async () => {
      await result.current.submit();
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(JSON.parse(fetchMock.mock.calls[0]![1].body)).toEqual({
      turn: 4,
      decisions: [
        { tool_call_id: 't1', approved: false },
        { tool_call_id: 't2', approved: true },
      ],
    });
  });

  it('chooseAll only fills the choices', async () => {
    get.mockResolvedValue(detail(['t1', 't2']));
    const { wrapper } = setup();
    const { result } = renderHook(() => useDecideActions('c1', 4), { wrapper });
    await waitFor(() => expect(result.current.cardCount).toBe(2));
    act(() => result.current.chooseAll(false));
    expect(result.current.choices).toEqual({ t1: false, t2: false });
    expect(result.current.canSubmit).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('applies done invalidations after submit', async () => {
    get.mockResolvedValue(detail(['t1']));
    fetchMock.mockResolvedValue(doneStream());
    const { client, wrapper } = setup();
    const spy = vi.spyOn(client, 'invalidateQueries');
    const { result } = renderHook(() => useDecideActions('c1', 1), { wrapper });
    await waitFor(() => expect(result.current.cardCount).toBe(1));
    await act(async () => {
      result.current.choose('t1', true);
    });
    await waitFor(() =>
      expect(spy.mock.calls.map((c) => (c[0] as { queryKey: unknown[] }).queryKey)).toContainEqual([...qk.moves]),
    );
  });
});
