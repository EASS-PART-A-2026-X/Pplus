import { act, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const get = vi.hoisted(() => vi.fn());
vi.mock('../../api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/client')>();
  return { ...actual, api: { GET: get, POST: vi.fn(), PATCH: vi.fn(), PUT: vi.fn(), DELETE: vi.fn(), use: vi.fn() } };
});

import { INVALIDATION, resetAssistantGuards, useConversation, useDecideActions, useSendMessage } from './hooks';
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
afterEach(() => {
  vi.unstubAllGlobals();
  resetAssistantGuards();
});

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

describe('stream lifecycle', () => {
  /** A response whose body never ends until the test enqueues/closes; records cancellation. */
  function hangingResponse() {
    const state = { cancelled: false, fail: () => {} };
    const res = new Response(
      new ReadableStream<Uint8Array>({
        start(c) {
          c.enqueue(enc.encode('event: tool_start\ndata: {"tool":"t","label_he":"x"}\n\n'));
          state.fail = () => c.error(new DOMException('aborted', 'AbortError')); // what a real fetch body does
        },
        cancel() {
          state.cancelled = true;
        },
      }),
      { status: 200 },
    );
    return { res, state };
  }

  it('unmount mid-stream aborts the fetch and sets no error', async () => {
    const { res, state } = hangingResponse();
    let signal: AbortSignal | undefined;
    fetchMock.mockImplementation((_u: string, init: RequestInit) => {
      signal = init.signal ?? undefined;
      signal?.addEventListener('abort', () => state.fail());
      return Promise.resolve(res);
    });
    const { wrapper } = setup();
    const { result, unmount } = renderHook(() => useSendMessage('c1'), { wrapper });
    let p: Promise<void>;
    act(() => {
      p = result.current.send('x');
    });
    await waitFor(() => expect(result.current.steps).toHaveLength(1));
    unmount();
    expect(signal?.aborted).toBe(true);
    await p!;
    expect(result.current.error).toBeUndefined();
  });

  it('a stream ending without done/error is assistant.network, with no invalidation', async () => {
    fetchMock.mockResolvedValue(sse(['tool_start', { tool: 't', label_he: 'x' }]));
    const { client, wrapper } = setup();
    const spy = vi.spyOn(client, 'invalidateQueries');
    const { result } = renderHook(() => useSendMessage('c1'), { wrapper });
    await act(async () => {
      await result.current.send('x');
    });
    expect(result.current.error).toBe('assistant.network');
    expect(spy).not.toHaveBeenCalled();
  });

  it('keeps the server Hebrew message of an error event', async () => {
    fetchMock.mockResolvedValue(sse(['error', { code: 'assistant.unavailable', message_he: 'העוזר לא זמין', message_en: 'b' }]));
    const { wrapper } = setup();
    const { result } = renderHook(() => useSendMessage('c1'), { wrapper });
    await act(async () => {
      await result.current.send('x');
    });
    expect(result.current.errorMessage).toBe('העוזר לא זמין');
  });

  it('ignores a send while streaming', async () => {
    const { res } = hangingResponse();
    fetchMock.mockResolvedValue(res);
    const { wrapper } = setup();
    const { result, unmount } = renderHook(() => useSendMessage('c7'), { wrapper });
    act(() => {
      void result.current.send('a');
      void result.current.send('b');
    });
    await waitFor(() => expect(result.current.streaming).toBe(true));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    unmount();
  });

  it('double-click on a lone card sends one POST', async () => {
    get.mockResolvedValue(detail(['t1']));
    fetchMock.mockResolvedValue(sse(['done', { text: 'ok', invalidates: [] }]));
    const { wrapper } = setup();
    const { result } = renderHook(() => useDecideActions('c1', 3), { wrapper });
    await waitFor(() => expect(result.current.cardCount).toBe(1));
    await act(async () => {
      result.current.choose('t1', true);
      result.current.choose('t1', true);
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('submit called twice in one render sends one POST; a failed lone decision retries with the same key', async () => {
    get.mockResolvedValue(detail(['t1', 't2']));
    fetchMock.mockResolvedValue(sse(['done', { text: 'ok', invalidates: [] }]));
    const { wrapper } = setup();
    const { result } = renderHook(() => useDecideActions('c1', 3), { wrapper });
    await waitFor(() => expect(result.current.cardCount).toBe(2));
    act(() => result.current.chooseAll(true));
    await act(async () => {
      void result.current.submit();
      void result.current.submit();
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // lone card: failure then retry of the same decision reuses the key
    get.mockResolvedValue(detail(['u1']));
    fetchMock.mockReset();
    fetchMock
      .mockRejectedValueOnce(new TypeError('net'))
      .mockResolvedValueOnce(sse(['done', { text: 'ok', invalidates: [] }]));
    const r2 = renderHook(() => useDecideActions('c2', 5), { wrapper });
    await waitFor(() => expect(r2.result.current.cardCount).toBe(1));
    await act(async () => r2.result.current.choose('u1', true));
    await act(async () => r2.result.current.choose('u1', true));
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[1]![1].headers['Idempotency-Key']).toBe(fetchMock.mock.calls[0]![1].headers['Idempotency-Key']);
  });

  it('approval_required is a terminal event: no error, and a decide turn ending in it clears its key', async () => {
    get.mockResolvedValue(detail(['t1']));
    fetchMock.mockImplementation(() => Promise.resolve(sse(['approval_required', { actions: [card('n1')] }])));
    const { client, wrapper } = setup();
    const spy = vi.spyOn(client, 'invalidateQueries');
    const { result } = renderHook(() => useSendMessage('c9'), { wrapper });
    await act(async () => {
      await result.current.send('x');
    });
    expect(result.current.error).toBeUndefined();
    expect(result.current.pending).toHaveLength(1);
    expect(spy.mock.calls.map((c) => (c[0] as { queryKey: unknown[] }).queryKey)).toContainEqual(['assistant', 'conversation', 'c9']);

    const d = renderHook(() => useDecideActions('c9', 2), { wrapper });
    await waitFor(() => expect(d.result.current.cardCount).toBe(1));
    await act(async () => d.result.current.choose('t1', true));
    await act(async () => d.result.current.choose('t1', true));
    expect(d.result.current.error).toBeUndefined();
    const keys = fetchMock.mock.calls.slice(1).map((c) => c[1].headers['Idempotency-Key']);
    expect(keys).toHaveLength(2);
    expect(keys[1]).not.toBe(keys[0]); // key was cleared after the first succeeded
  });

  it('a send and a decision cannot stream at once for one conversation', async () => {
    get.mockResolvedValue(detail(['t1']));
    const { res } = hangingResponse();
    fetchMock.mockResolvedValue(res);
    const { wrapper } = setup();
    const s = renderHook(() => useSendMessage('c8'), { wrapper });
    const d = renderHook(() => useDecideActions('c8', 1), { wrapper });
    await waitFor(() => expect(d.result.current.cardCount).toBe(1));
    act(() => {
      void s.result.current.send('a');
    });
    await act(async () => d.result.current.choose('t1', true));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    s.unmount();
  });
});

describe('busy (shared in-flight state)', () => {
  it('is true for every hook of the conversation while a turn streams, false after', async () => {
    get.mockResolvedValue(detail(['t1']));
    fetchMock.mockImplementation(() => Promise.resolve(new Response(new ReadableStream<Uint8Array>({ start() {} }), { status: 200 })));
    const { wrapper } = setup();
    const s = renderHook(() => useSendMessage('cb1'), { wrapper });
    const d = renderHook(() => useDecideActions('cb1', 1), { wrapper });
    expect(s.result.current.busy).toBe(false);
    act(() => {
      void s.result.current.send('a');
    });
    await waitFor(() => expect(d.result.current.busy).toBe(true));
    expect(s.result.current.busy).toBe(true);
    expect(d.result.current.canSubmit).toBe(false);
    s.unmount();
    d.unmount();
  });
});
