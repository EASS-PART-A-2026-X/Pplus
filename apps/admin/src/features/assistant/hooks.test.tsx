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

const card = (id: string, turn = 3, extra: Record<string, unknown> = {}) => ({
  id: `a-${id}`,
  tool_call_id: id,
  tool: 'adjust_stock',
  preview: { title_he: 't', title_en: 't', lines: [], confirm_label_he: 'אשר' },
  invalidates: ['stock'],
  status: 'pending',
  expires_at: '2099-01-01T00:00:00Z',
  turn,
  ...extra,
});

const detail = (ids: string[], turn = 3) => ({
  data: { id: 'c1', title: null, messages: [], pending: ids.map((id) => card(id, turn)) },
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

  it('R-fix: a retry after an SSE error event gets a new key; after a lost stream or a problem it keeps it', async () => {
    const { wrapper } = setup();
    const { result } = renderHook(() => useSendMessage('c1'), { wrapper });
    const keyOf = (i: number) => fetchMock.mock.calls[i]![1].headers['Idempotency-Key'];
    // The server stores the final `error` event and replays it for the same key: rotate.
    fetchMock
      .mockResolvedValueOnce(sse(['error', { code: 'assistant.unavailable', message_he: 'x', message_en: 'x' }]))
      .mockResolvedValueOnce(sse(['done', { text: 'ok', invalidates: [] }]));
    await act(async () => {
      await result.current.send('שלום');
    });
    expect(result.current.error).toBe('assistant.unavailable');
    await act(async () => {
      await result.current.retry();
    });
    expect(keyOf(1)).not.toBe(keyOf(0));
    expect(result.current.error).toBeUndefined();
    // A problem response before the stream started: the same key (nothing was stored).
    fetchMock
      .mockResolvedValueOnce(new Response(JSON.stringify({ code: 'assistant.turn_in_progress' }), { status: 409 }))
      .mockResolvedValueOnce(sse(['done', { text: 'ok', invalidates: [] }]));
    await act(async () => {
      await result.current.send('עוד');
    });
    await act(async () => {
      await result.current.retry();
    });
    expect(keyOf(3)).toBe(keyOf(2));
  });

  it('R39: approval_required carries the tags of the writes the run executed; they refresh those screens', async () => {
    fetchMock.mockResolvedValueOnce(sse(['approval_required', { actions: [card('n1')], invalidates: ['items'] }]));
    const { client, wrapper } = setup();
    const spy = vi.spyOn(client, 'invalidateQueries');
    const { result } = renderHook(() => useSendMessage('c1'), { wrapper });
    await act(async () => {
      await result.current.send('x');
    });
    const keys = spy.mock.calls.map((c) => (c[0] as { queryKey: unknown[] }).queryKey);
    expect(keys).toContainEqual([...qk.items]);
    expect(keys).toContainEqual(['assistant', 'conversation', 'c1']);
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
    get.mockResolvedValue(detail(['t1'], 3));
    fetchMock.mockResolvedValue(doneStream());
    const { wrapper } = setup();
    const { result } = renderHook(() => useDecideActions('c1'), { wrapper });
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
    get.mockResolvedValue(detail(['t1', 't2'], 4));
    fetchMock.mockResolvedValue(doneStream());
    const { wrapper } = setup();
    const { result } = renderHook(() => useDecideActions('c1'), { wrapper });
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
    get.mockResolvedValue(detail(['t1', 't2'], 4));
    const { wrapper } = setup();
    const { result } = renderHook(() => useDecideActions('c1'), { wrapper });
    await waitFor(() => expect(result.current.cardCount).toBe(2));
    act(() => result.current.chooseAll(false));
    expect(result.current.choices).toEqual({ t1: false, t2: false });
    expect(result.current.canSubmit).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('applies done invalidations after submit', async () => {
    get.mockResolvedValue(detail(['t1'], 1));
    fetchMock.mockResolvedValue(doneStream());
    const { client, wrapper } = setup();
    const spy = vi.spyOn(client, 'invalidateQueries');
    const { result } = renderHook(() => useDecideActions('c1'), { wrapper });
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
    get.mockResolvedValue(detail(['t1'], 3));
    fetchMock.mockResolvedValue(sse(['done', { text: 'ok', invalidates: [] }]));
    const { wrapper } = setup();
    const { result } = renderHook(() => useDecideActions('c1'), { wrapper });
    await waitFor(() => expect(result.current.cardCount).toBe(1));
    await act(async () => {
      result.current.choose('t1', true);
      result.current.choose('t1', true);
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('submit called twice in one render sends one POST; a failed lone decision retries with the same key', async () => {
    get.mockResolvedValue(detail(['t1', 't2'], 3));
    fetchMock.mockResolvedValue(sse(['done', { text: 'ok', invalidates: [] }]));
    const { wrapper } = setup();
    const { result } = renderHook(() => useDecideActions('c1'), { wrapper });
    await waitFor(() => expect(result.current.cardCount).toBe(2));
    act(() => result.current.chooseAll(true));
    await act(async () => {
      void result.current.submit();
      void result.current.submit();
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // lone card: failure then retry of the same decision reuses the key
    get.mockResolvedValue(detail(['u1'], 5));
    fetchMock.mockReset();
    fetchMock
      .mockRejectedValueOnce(new TypeError('net'))
      .mockResolvedValueOnce(sse(['done', { text: 'ok', invalidates: [] }]));
    const r2 = renderHook(() => useDecideActions('c2'), { wrapper });
    await waitFor(() => expect(r2.result.current.cardCount).toBe(1));
    await act(async () => r2.result.current.choose('u1', true));
    await act(async () => r2.result.current.choose('u1', true));
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[1]![1].headers['Idempotency-Key']).toBe(fetchMock.mock.calls[0]![1].headers['Idempotency-Key']);
  });

  it('approval_required is a terminal event: no error, and a decide turn ending in it clears its key', async () => {
    get.mockResolvedValue(detail(['t1'], 2));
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

    const d = renderHook(() => useDecideActions('c9'), { wrapper });
    await waitFor(() => expect(d.result.current.cardCount).toBe(1));
    await act(async () => d.result.current.choose('t1', true));
    await act(async () => d.result.current.choose('t1', true));
    expect(d.result.current.error).toBeUndefined();
    const keys = fetchMock.mock.calls.slice(1).map((c) => c[1].headers['Idempotency-Key']);
    expect(keys).toHaveLength(2);
    expect(keys[1]).not.toBe(keys[0]); // key was cleared after the first succeeded
  });

  it('a send and a decision cannot stream at once for one conversation', async () => {
    get.mockResolvedValue(detail(['t1'], 1));
    const { res } = hangingResponse();
    fetchMock.mockResolvedValue(res);
    const { wrapper } = setup();
    const s = renderHook(() => useSendMessage('c8'), { wrapper });
    const d = renderHook(() => useDecideActions('c8'), { wrapper });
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
    get.mockResolvedValue(detail(['t1'], 1));
    fetchMock.mockImplementation(() => Promise.resolve(new Response(new ReadableStream<Uint8Array>({ start() {} }), { status: 200 })));
    const { wrapper } = setup();
    const s = renderHook(() => useSendMessage('cb1'), { wrapper });
    const d = renderHook(() => useDecideActions('cb1'), { wrapper });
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

describe('decision key contract (R37)', () => {
  const keyOf = (i: number) => fetchMock.mock.calls[i]![1].headers['Idempotency-Key'] as string;
  const decideOnce = async (r: { current: ReturnType<typeof useDecideActions> }) => act(async () => r.current.choose('t1', true));

  it('reuses the key after a run without a terminal event (the lost done is recovered by replay)', async () => {
    get.mockResolvedValue(detail(['t1']));
    fetchMock
      .mockResolvedValueOnce(sse(['tool_start', { tool: 'x', label_he: 'a' }])) // stream ends, no terminal event
      .mockResolvedValueOnce(sse(['done', { text: 'ok', invalidates: [] }]));
    const { wrapper } = setup();
    const { result } = renderHook(() => useDecideActions('c1'), { wrapper });
    await waitFor(() => expect(result.current.cardCount).toBe(1));
    await decideOnce(result);
    expect(result.current.error).toBe('assistant.network');
    await decideOnce(result);
    expect(keyOf(1)).toBe(keyOf(0));
  });

  it('rotates the key after a server error event', async () => {
    get.mockResolvedValue(detail(['t1']));
    fetchMock
      .mockResolvedValueOnce(sse(['error', { code: 'assistant.unavailable', message_he: 'x' }]))
      .mockResolvedValueOnce(sse(['done', { text: 'ok', invalidates: [] }]));
    const { wrapper } = setup();
    const { result } = renderHook(() => useDecideActions('c1'), { wrapper });
    await waitFor(() => expect(result.current.cardCount).toBe(1));
    await decideOnce(result);
    expect(result.current.error).toBe('assistant.unavailable');
    await decideOnce(result);
    expect(keyOf(1)).not.toBe(keyOf(0));
  });

  it('rotates the key after a problem response', async () => {
    get.mockResolvedValue(detail(['t1']));
    fetchMock
      .mockResolvedValueOnce(new Response(JSON.stringify({ code: 'idempotency.mismatch' }), { status: 422 }))
      .mockResolvedValueOnce(sse(['done', { text: 'ok', invalidates: [] }]));
    const { wrapper } = setup();
    const { result } = renderHook(() => useDecideActions('c1'), { wrapper });
    await waitFor(() => expect(result.current.cardCount).toBe(1));
    await decideOnce(result);
    expect(result.current.error).toBe('idempotency.mismatch');
    await decideOnce(result);
    expect(keyOf(1)).not.toBe(keyOf(0));
  });

  it('a replay that comes back as an error rotates too', async () => {
    get.mockResolvedValue(detail(['t1']));
    fetchMock
      .mockRejectedValueOnce(new TypeError('net'))
      .mockResolvedValueOnce(sse(['error', { code: 'assistant.action_expired', message_he: 'x' }])) // replayed outcome
      .mockResolvedValueOnce(sse(['done', { text: 'ok', invalidates: [] }]));
    const { wrapper } = setup();
    const { result } = renderHook(() => useDecideActions('c1'), { wrapper });
    await waitFor(() => expect(result.current.cardCount).toBe(1));
    await decideOnce(result);
    await decideOnce(result);
    await decideOnce(result);
    expect(keyOf(1)).toBe(keyOf(0));
    expect(keyOf(2)).not.toBe(keyOf(1));
  });
});

describe('executing cards', () => {
  const soon = () => new Date(Date.now() + 60_000).toISOString();
  const past = () => new Date(Date.now() - 1000).toISOString();
  const detailWith = (cards: unknown[]) => ({
    data: { id: 'c1', title: null, messages: [], pending: cards },
    error: undefined,
    response: new Response(null, { status: 200 }),
  });

  it('a leased card is not decidable; a lapsed one is, pre-filled with its stored decision', async () => {
    get.mockResolvedValue(
      detailWith([
        card('l1', 6, { status: 'executing', decision: 'approve', executing_until: soon() }),
        card('p1', 6, { status: 'executing', decision: 'deny', executing_until: past() }),
      ]),
    );
    const { wrapper } = setup();
    const { result } = renderHook(() => useDecideActions('c1'), { wrapper });
    await waitFor(() => expect(result.current.cards).toHaveLength(2));
    expect(result.current.isLeased(result.current.cards[0]!)).toBe(true);
    expect(result.current.isLapsed(result.current.cards[1]!)).toBe(true);
    expect(result.current.cardCount).toBe(1);
    expect(result.current.choices).toEqual({ p1: false });
  });

  it('resending a lapsed card sends the same decisions; a failed try is retried with the same key', async () => {
    get.mockResolvedValue(
      detailWith([
        card('a', 6, { status: 'executing', decision: 'approve', executing_until: past() }),
        card('b', 6, { status: 'executing', decision: 'deny', executing_until: past() }),
      ]),
    );
    fetchMock.mockRejectedValueOnce(new TypeError('net')).mockResolvedValueOnce(sse(['done', { text: 'ok', invalidates: [] }]));
    const { wrapper } = setup();
    const { result } = renderHook(() => useDecideActions('c1'), { wrapper });
    await waitFor(() => expect(result.current.canSubmit).toBe(true));
    await act(async () => result.current.submit());
    await act(async () => result.current.submit());
    const bodies = fetchMock.mock.calls.map((c) => JSON.parse(c[1].body));
    const want = { turn: 6, decisions: [{ tool_call_id: 'a', approved: true }, { tool_call_id: 'b', approved: false }] };
    expect(bodies).toEqual([want, want]);
    expect(fetchMock.mock.calls[1]![1].headers['Idempotency-Key']).toBe(fetchMock.mock.calls[0]![1].headers['Idempotency-Key']);
  });

  it('a key used before the batch lapsed is dropped once when it lapses', async () => {
    get.mockResolvedValue(detail(['a'], 6));
    fetchMock.mockRejectedValueOnce(new TypeError('net')).mockResolvedValueOnce(sse(['done', { text: 'ok', invalidates: [] }]));
    const { client, wrapper } = setup();
    const { result } = renderHook(() => useDecideActions('c1'), { wrapper });
    await waitFor(() => expect(result.current.cardCount).toBe(1));
    await act(async () => result.current.choose('a', true)); // network failure keeps the key
    get.mockResolvedValue(detailWith([card('a', 6, { status: 'executing', decision: 'approve', executing_until: past() })]));
    await act(async () => void (await client.refetchQueries({ queryKey: ['assistant', 'conversation', 'c1'] })));
    await waitFor(() => expect(result.current.cards[0]!.status).toBe('executing'));
    await act(async () => result.current.choose('a', true));
    expect(fetchMock.mock.calls[1]![1].headers['Idempotency-Key']).not.toBe(fetchMock.mock.calls[0]![1].headers['Idempotency-Key']);
  });

  it('a card the server settled during the lease disappears instead of showing as lapsed', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      get.mockResolvedValueOnce(detailWith([card('a', 2, { status: 'executing', decision: 'approve', executing_until: new Date(Date.now() + 5000).toISOString() })]));
      get.mockResolvedValue(detailWith([]));
      const { wrapper } = setup();
      const { result } = renderHook(() => useDecideActions('c1'), { wrapper });
      await waitFor(() => expect(result.current.cards).toHaveLength(1));
      expect(result.current.isLeased(result.current.cards[0]!)).toBe(true);
      await act(async () => void vi.advanceTimersByTime(5100));
      await waitFor(() => expect(result.current.cards).toHaveLength(0));
      expect(result.current.anyLapsed).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('polls while a card is leased', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      get.mockResolvedValue(detailWith([card('a', 2, { status: 'executing', decision: 'approve', executing_until: new Date(Date.now() + 60_000).toISOString() })]));
      const { wrapper } = setup();
      renderHook(() => useDecideActions('c1'), { wrapper });
      await waitFor(() => expect(get).toHaveBeenCalledTimes(1));
      await act(async () => void vi.advanceTimersByTime(10_100));
      await waitFor(() => expect(get.mock.calls.length).toBeGreaterThanOrEqual(2));
    } finally {
      vi.useRealTimers();
    }
  });

  it('re-renders when the lease lapses', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      get.mockResolvedValue(detailWith([card('a', 2, { status: 'executing', decision: 'approve', executing_until: new Date(Date.now() + 5000).toISOString() })]));
      const { wrapper } = setup();
      const { result } = renderHook(() => useDecideActions('c1'), { wrapper });
      await waitFor(() => expect(result.current.cards).toHaveLength(1));
      expect(result.current.cardCount).toBe(0);
      const before = get.mock.calls.length;
      await act(async () => void vi.advanceTimersByTime(5100));
      await waitFor(() => expect(get.mock.calls.length).toBeGreaterThan(before)); // the lapse looks at the server again
      expect(result.current.cardCount).toBe(1);
      expect(result.current.isLapsed(result.current.cards[0]!)).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
});
