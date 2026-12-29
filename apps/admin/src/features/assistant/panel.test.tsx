import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const get = vi.hoisted(() => vi.fn());
const post = vi.hoisted(() => vi.fn());
const put = vi.hoisted(() => vi.fn());
const del = vi.hoisted(() => vi.fn());
vi.mock('../../api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/client')>();
  return { ...actual, api: { GET: get, POST: post, PATCH: vi.fn(), PUT: put, DELETE: del, use: vi.fn() } };
});

import { AssistantPanel } from './panel';
import { AssistantLauncher } from './launcher';
import { errorText, PROMPTS } from './copy';
import { pageContext } from './page-context';
import { resetAssistantGuards } from './hooks';

const enc = new TextEncoder();
const frames = (...f: Array<[string, unknown]>) => f.map(([ev, d]) => `event: ${ev}\ndata: ${JSON.stringify(d)}\n\n`).join('');
const sse = (...f: Array<[string, unknown]>) => new Response(frames(...f), { status: 200 });
/** A stream the test feeds by hand. */
function liveStream() {
  let ctl!: ReadableStreamDefaultController<Uint8Array>;
  const res = new Response(new ReadableStream<Uint8Array>({ start: (c) => void (ctl = c) }), { status: 200 });
  return {
    res,
    push: (...f: Array<[string, unknown]>) => ctl.enqueue(enc.encode(frames(...f))),
    close: () => ctl.close(),
  };
}

const card = (id: string, extra: Record<string, unknown> = {}) => ({
  id: `a-${id}`,
  tool_call_id: id,
  tool: 'adjust_stock',
  preview: {
    title_he: `עדכון מלאי ${id}`,
    title_en: 't',
    lines: [{ label_he: 'כמות במלאי', before: '30', after: '25' }],
    confirm_label_he: `אשר ${id}`,
  },
  invalidates: ['stock'],
  status: 'pending',
  expires_at: '2099-01-01T00:00:00Z',
  turn: 1,
  ...extra,
});

let conversations: unknown[] = [];
let detailBody: { id: string; title: null; messages: unknown[]; pending: unknown[] };
const ok = (data: unknown) => ({ data, error: undefined, response: new Response(null, { status: 200 }) });

let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
  conversations = [];
  detailBody = { id: 'c1', title: null, messages: [], pending: [] };
  get.mockReset();
  post.mockReset();
  put.mockReset();
  del.mockReset();
  get.mockImplementation((path: string) =>
    Promise.resolve(path.endsWith('/conversations') ? ok(conversations) : ok(structuredClone(detailBody))),
  );
  post.mockImplementation(() => Promise.resolve({ data: { id: 'c1', title: null, created_at: '2026-12-12T08:00:00Z' }, error: undefined, response: new Response(null, { status: 201 }) }));
  fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  vi.unstubAllGlobals();
  resetAssistantGuards();
});

function renderPanel(path = '/today', open = true, strict = false) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  const onOpenChange = vi.fn();
  const ui = (o: boolean) => (
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        <AssistantPanel open={o} onOpenChange={onOpenChange} />
      </MemoryRouter>
    </QueryClientProvider>
  );
  const r = render(ui(open), { reactStrictMode: strict });
  return { ...r, onOpenChange, rerenderOpen: (o: boolean) => r.rerender(ui(o)) };
}

const panelBox = () => screen.getByRole('complementary', { name: 'העוזר' });

describe('empty state', () => {
  it('shows the three prompts; a click fills the composer', async () => {
    renderPanel();
    for (const p of PROMPTS) expect(await screen.findByRole('button', { name: p })).toBeInTheDocument();
    expect(PROMPTS).toHaveLength(3);
    await userEvent.click(screen.getByRole('button', { name: PROMPTS[1] }));
    expect(screen.getByRole('textbox', { name: 'הודעה לעוזר' })).toHaveValue(PROMPTS[1]);
  });
});

describe('a turn', () => {
  it('a card that arrives while the first read of the conversation is still in flight is shown', async () => {
    // The first read starts before the message and answers without its card, after the stream asked for approval.
    let answerFirstRead!: () => void;
    let detailReads = 0;
    get.mockImplementation((path: string) => {
      if (path.endsWith('/conversations')) return Promise.resolve(ok(conversations));
      detailReads += 1;
      const snapshot = structuredClone(detailBody);
      if (detailReads > 1) return Promise.resolve(ok(snapshot));
      return new Promise((resolve) => void (answerFirstRead = () => resolve(ok(snapshot))));
    });
    const live = liveStream();
    fetchMock.mockResolvedValue(live.res);
    renderPanel();
    await userEvent.type(await screen.findByRole('textbox', { name: 'הודעה לעוזר' }), 'הורד 5');
    await userEvent.click(screen.getByRole('button', { name: 'שלח' }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    await waitFor(() => expect(detailReads).toBe(1));
    detailBody = { ...detailBody, pending: [card('x1')] };
    act(() => live.push(['approval_required', { actions: [card('x1')] }]));
    act(() => live.close());
    await act(async () => answerFirstRead());
    expect(await screen.findByRole('button', { name: 'אשר x1' })).toBeInTheDocument();
    expect(detailReads).toBe(2);
  });

  it('creates the conversation, sends with the page context, and renders steps live', async () => {
    const live = liveStream();
    fetchMock.mockResolvedValue(live.res);
    renderPanel('/items/item-1');
    const box = await screen.findByRole('textbox', { name: 'הודעה לעוזר' });
    await userEvent.type(box, 'כמה יש?');
    await userEvent.click(screen.getByRole('button', { name: 'שלח' }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(post).toHaveBeenCalledWith('/api/v1/assistant/conversations');
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe('/api/v1/assistant/conversations/c1/messages');
    expect(JSON.parse(init.body)).toEqual({ text: 'כמה יש?', page: { route: '/items/item-1', entity: 'item', entity_id: 'item-1' } });
    expect(screen.getByText('כמה יש?')).toBeInTheDocument(); // the user's message is there at once
    expect(screen.getByRole('textbox', { name: 'הודעה לעוזר' })).toBeDisabled(); // busy

    act(() => live.push(['tool_start', { tool: 'get_stock', label_he: 'בודק מלאי' }]));
    expect(await screen.findByText('בודק מלאי')).toBeInTheDocument();
    act(() => live.push(['tool_end', { tool: 'get_stock', ok: true }], ['done', { text: 'יש 30', invalidates: [] }]));
    act(() => live.close());
    await waitFor(() => expect(screen.getByRole('textbox', { name: 'הודעה לעוזר' })).toBeEnabled());
  });

  it('the first message of a new conversation survives StrictMode: steps show, one request, the composer comes back', async () => {
    const live = liveStream();
    // As the browser does: an aborted request rejects.
    fetchMock.mockImplementation((_url: string, init: RequestInit) =>
      new Promise((resolve, reject) => {
        const abort = () => reject(new DOMException('aborted', 'AbortError'));
        if (init.signal?.aborted) return abort();
        init.signal?.addEventListener('abort', abort);
        setTimeout(() => resolve(live.res), 0);
      }),
    );
    renderPanel('/today', true, true);
    await userEvent.type(await screen.findByRole('textbox', { name: 'הודעה לעוזר' }), 'כמה מוצרים יש?');
    await userEvent.click(screen.getByRole('button', { name: 'שלח' }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    act(() => live.push(['tool_start', { tool: 'thinking', label_he: 'חושב' }]));
    expect(await screen.findByText('חושב')).toBeInTheDocument();
    act(() => live.push(['done', { text: 'יש 14', invalidates: [] }]));
    act(() => live.close());
    expect(await screen.findByRole('button', { name: 'שלח' })).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'הודעה לעוזר' })).toBeEnabled();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('shows the model-loading text only after 3 s without an event', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const live = liveStream();
      fetchMock.mockResolvedValue(live.res);
      conversations = [{ id: 'c1', title: null, created_at: '2026-12-12T08:00:00Z' }];
      renderPanel();
      const box = await screen.findByRole('textbox', { name: 'הודעה לעוזר' });
      await userEvent.type(box, 'היי');
      await userEvent.click(screen.getByRole('button', { name: 'שלח' }));
      await waitFor(() => expect(fetchMock).toHaveBeenCalled());
      act(() => void vi.advanceTimersByTime(2500));
      expect(screen.queryByText(/המודל נטען/)).not.toBeInTheDocument();
      act(() => void vi.advanceTimersByTime(600));
      expect(screen.getByText('המודל נטען… (בפעם הראשונה זה עשוי לקחת עד 20 שניות)')).toBeInTheDocument();
      act(() => live.push(['tool_start', { tool: 'x', label_he: 'עובד' }]));
      await waitFor(() => expect(screen.queryByText(/המודל נטען/)).not.toBeInTheDocument());
      act(() => live.close());
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('action cards', () => {
  beforeEach(() => {
    conversations = [{ id: 'c1', title: null, created_at: '2026-12-12T08:00:00Z' }];
  });
  const msgs = [
    { role: 'user', text: 'הורד 5', at: '2026-12-12T08:00:00Z' },
    { role: 'assistant', text: 'מכין', at: '2026-12-12T08:00:01Z' },
  ];

  it('a single card shows before and after, its confirm label and בטל; no batch controls', async () => {
    detailBody.messages = msgs;
    detailBody.pending = [card('x1')];
    renderPanel();
    const c = await screen.findByRole('group', { name: 'עדכון מלאי x1' });
    expect(within(c).getByText('כמות במלאי')).toBeInTheDocument();
    expect(within(c).getByText('30')).toBeInTheDocument();
    expect(within(c).getByText('25')).toBeInTheDocument();
    expect(within(c).getByRole('button', { name: 'אשר x1' })).toBeInTheDocument();
    expect(within(c).getByRole('button', { name: 'בטל' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'אשר הכול' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'שלח החלטות' })).not.toBeInTheDocument();
  });

  it('a danger card shows the warning as an alert and a danger confirm button', async () => {
    detailBody.messages = msgs;
    const base = card('d1');
    detailBody.pending = [
      {
        ...base,
        preview: {
          ...base.preview,
          danger: true,
          lines: [
            ...base.preview.lines,
            { label_he: 'אזהרה', after: 'ביטול מסמך אינו ניתן לשחזור / Cancelling cannot be undone' },
          ],
        },
      },
    ];
    renderPanel();
    const c = await screen.findByRole('group', { name: 'עדכון מלאי d1' });
    expect(within(c).getByRole('alert')).toHaveTextContent('Cancelling cannot be undone');
    expect(within(c).getByRole('button', { name: 'אשר d1' }).className).toMatch(/danger/);
    expect(c.className).toMatch(/border-danger/);
  });

  it('two cards: toggles with a selected state, אשר הכול / בטל הכול, and a primary שלח החלטות', async () => {
    detailBody.messages = msgs;
    detailBody.pending = [card('x1'), card('x2')];
    fetchMock.mockImplementation(() => Promise.resolve(sse(['done', { text: 'בוצע', invalidates: [] }])));
    renderPanel();
    const send = await screen.findByRole('button', { name: 'שלח החלטות' });
    expect(send).toBeDisabled(); // nothing chosen yet
    expect(screen.getByRole('button', { name: 'אשר הכול' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'בטל הכול' })).toBeInTheDocument();

    const first = screen.getByRole('group', { name: 'עדכון מלאי x1' });
    const yes = within(first).getByRole('button', { name: 'אשר x1' });
    expect(yes).toHaveAttribute('aria-pressed', 'false');
    await userEvent.click(yes);
    expect(yes).toHaveAttribute('aria-pressed', 'true');
    expect(send).toBeDisabled(); // the second is still open
    await userEvent.click(within(screen.getByRole('group', { name: 'עדכון מלאי x2' })).getByRole('button', { name: 'בטל' }));
    expect(send).toBeEnabled();
    expect(fetchMock).not.toHaveBeenCalled();
    await userEvent.click(send);
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(JSON.parse(fetchMock.mock.calls[0]![1].body).decisions).toEqual([
      { tool_call_id: 'x1', approved: true },
      { tool_call_id: 'x2', approved: false },
    ]);
  });

  it('אשר הכול selects every card', async () => {
    detailBody.messages = msgs;
    detailBody.pending = [card('x1'), card('x2')];
    renderPanel();
    await userEvent.click(await screen.findByRole('button', { name: 'אשר הכול' }));
    for (const id of ['x1', 'x2'])
      expect(within(screen.getByRole('group', { name: `עדכון מלאי ${id}` })).getByRole('button', { name: `אשר ${id}` })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: 'שלח החלטות' })).toBeEnabled();
  });

  it('a superseded card is labelled and has no buttons', async () => {
    detailBody.messages = msgs;
    detailBody.pending = [card('x1', { status: 'superseded' })];
    renderPanel();
    const c = await screen.findByRole('group', { name: 'עדכון מלאי x1' });
    expect(within(c).getByText('בוטל — נשלחה הודעה חדשה')).toBeInTheDocument();
    expect(within(c).queryByRole('button')).not.toBeInTheDocument();
  });

  it('card buttons and the composer are disabled while a turn of the conversation streams', async () => {
    detailBody.messages = msgs;
    detailBody.pending = [card('x1'), card('x2')];
    const live = liveStream();
    fetchMock.mockResolvedValue(live.res);
    renderPanel();
    await screen.findByRole('button', { name: 'שלח החלטות' });
    await userEvent.click(screen.getByRole('button', { name: 'אשר הכול' }));
    await userEvent.click(screen.getByRole('button', { name: 'שלח החלטות' }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    for (const name of ['אשר x1', 'אשר x2', 'אשר הכול', 'בטל הכול', 'שלח החלטות']) {
      await waitFor(() => expect(screen.getByRole('button', { name })).toBeDisabled());
    }
    expect(screen.getByRole('textbox', { name: 'הודעה לעוזר' })).toBeDisabled();
    act(() => live.push(['done', { text: 'ok', invalidates: [] }]));
    act(() => live.close());
  });
});

describe('errors', () => {
  it('each code maps to its copy; an unknown code falls back to the server message', () => {
    expect(errorText('assistant.unavailable')).toBe('העוזר אינו זמין כרגע. שאר המערכת פועלת כרגיל.');
    expect(errorText('assistant.model_unavailable')).toBe('המודל המקומי אינו פועל. הפעילו את Ollama ונסו שוב.');
    expect(errorText('assistant.action_expired')).toBe('פג תוקף הפעולה. בקשו שוב.');
    expect(errorText('assistant.daily_limit')).toBe('הגעתם למכסת השיחות היומית.');
    expect(errorText('assistant.turn_in_progress')).toBe('העוזר עדיין עובד על הבקשה הקודמת. נסו שוב בעוד רגע.');
    expect(errorText('assistant.network')).toBe('החיבור לעוזר נקטע. נסו שוב.');
    expect(errorText('something.new', 'הודעת שרת')).toBe('הודעת שרת');
  });

  it('a problem response shows its copy with a retry that reuses the same key', async () => {
    conversations = [{ id: 'c1', title: null, created_at: '2026-12-12T08:00:00Z' }];
    fetchMock
      .mockResolvedValueOnce(new Response(JSON.stringify({ code: 'assistant.model_unavailable' }), { status: 503 }))
      .mockResolvedValueOnce(sse(['done', { text: 'יש', invalidates: [] }]));
    renderPanel();
    await userEvent.type(await screen.findByRole('textbox', { name: 'הודעה לעוזר' }), 'שלום');
    await userEvent.click(screen.getByRole('button', { name: 'שלח' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('המודל המקומי אינו פועל. הפעילו את Ollama ונסו שוב.');
    await userEvent.click(screen.getByRole('button', { name: 'נסו שוב' }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(fetchMock.mock.calls[1]![1].headers['Idempotency-Key']).toBe(fetchMock.mock.calls[0]![1].headers['Idempotency-Key']);
    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
  });
});

describe('panel chrome', () => {
  it('stays mounted (hidden) when closed after being opened, and closes with Escape and the close button', async () => {
    const { rerenderOpen, onOpenChange } = renderPanel();
    const box = await screen.findByRole('textbox', { name: 'הודעה לעוזר' });
    await userEvent.type(box, 'טיוטה');
    await userEvent.keyboard('{Escape}');
    expect(onOpenChange).toHaveBeenCalledWith(false);
    rerenderOpen(false);
    expect(screen.queryByRole('complementary', { name: 'העוזר' })).not.toBeInTheDocument(); // hidden from the a11y tree
    rerenderOpen(true);
    expect(screen.getByRole('textbox', { name: 'הודעה לעוזר' })).toHaveValue('טיוטה'); // state survived
    await userEvent.click(within(panelBox()).getByRole('button', { name: 'סגור' }));
    expect(onOpenChange).toHaveBeenCalledTimes(2);
  });

  it('renders nothing before the first open', () => {
    renderPanel('/today', false);
    expect(get).not.toHaveBeenCalled();
  });

  it('on a phone it is a modal dialog', async () => {
    const mm = window.matchMedia;
    window.matchMedia = ((q: string) => ({ ...mm(q), matches: q.includes('max-width: 767px'), media: q }) as MediaQueryList) as typeof window.matchMedia;
    try {
      renderPanel();
      const d = await screen.findByRole('dialog', { name: 'העוזר' });
      expect(d).toHaveAttribute('aria-modal', 'true');
    } finally {
      window.matchMedia = mm;
    }
  });
});

describe('launcher', () => {
  it('names the shortcut and calls back', async () => {
    const onClick = vi.fn();
    render(<AssistantLauncher variant="bar" onClick={onClick} />);
    await userEvent.click(screen.getByRole('button', { name: /העוזר/ }));
    expect(onClick).toHaveBeenCalled();
  });
});

describe('pageContext', () => {
  it('maps entity routes', () => {
    expect(pageContext('/items/i1')).toEqual({ route: '/items/i1', entity: 'item', entity_id: 'i1' });
    expect(pageContext('/documents/d1')).toEqual({ route: '/documents/d1', entity: 'document', entity_id: 'd1' });
    expect(pageContext('/customers/c1')).toEqual({ route: '/customers/c1', entity: 'customer', entity_id: 'c1' });
    expect(pageContext('/suppliers/s1')).toEqual({ route: '/suppliers/s1', entity: 'supplier', entity_id: 's1' });
    expect(pageContext('/items')).toEqual({ route: '/items' });
    expect(pageContext('/items/new')).toEqual({ route: '/items/new' });
  });
});

describe('fix round 1', () => {
  const conv = { id: 'c1', title: null, created_at: '2026-12-12T08:00:00Z' };

  it('the decision carries the turn of the card (R36), not the message count', async () => {
    conversations = [conv];
    detailBody.messages = [{ role: 'user', text: 'x', at: '2026-12-12T08:00:00Z' }];
    detailBody.pending = [card('x1', { turn: 7 })];
    fetchMock.mockImplementation(() => Promise.resolve(sse(['done', { text: 'ok', invalidates: [] }])));
    renderPanel();
    await userEvent.click(await screen.findByRole('button', { name: 'אשר x1' }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(JSON.parse(fetchMock.mock.calls[0]![1].body).turn).toBe(7);
  });

  it('a finished turn does not pull focus from a page field', async () => {
    conversations = [conv];
    const live = liveStream();
    fetchMock.mockResolvedValue(live.res);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <input aria-label="שדה בעמוד" />
          <AssistantPanel open onOpenChange={() => {}} />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    await userEvent.type(await screen.findByRole('textbox', { name: 'הודעה לעוזר' }), 'שלום');
    await userEvent.click(screen.getByRole('button', { name: 'שלח' }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    screen.getByRole('textbox', { name: 'שדה בעמוד' }).focus();
    act(() => live.push(['done', { text: 'ok', invalidates: [] }]));
    act(() => live.close());
    await waitFor(() => expect(screen.getByRole('textbox', { name: 'הודעה לעוזר' })).toBeEnabled());
    expect(screen.getByRole('textbox', { name: 'שדה בעמוד' })).toHaveFocus();
  });

  it('a failed create keeps the draft and offers a retry', async () => {
    post.mockResolvedValueOnce({
      data: undefined,
      error: { code: 'assistant.unavailable' },
      response: new Response(null, { status: 503 }),
    });
    fetchMock.mockResolvedValue(sse(['done', { text: 'ok', invalidates: [] }]));
    renderPanel();
    const box = await screen.findByRole('textbox', { name: 'הודעה לעוזר' });
    await userEvent.type(box, 'שלום');
    await userEvent.click(screen.getByRole('button', { name: 'שלח' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('העוזר אינו זמין כרגע');
    expect(screen.getByRole('textbox', { name: 'הודעה לעוזר' })).toHaveValue('שלום');
    await userEvent.click(screen.getByRole('button', { name: 'נסו שוב' }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(JSON.parse(fetchMock.mock.calls[0]![1].body).text).toBe('שלום');
  });

  it('announces step labels and the final reply in one polite live region', async () => {
    conversations = [conv];
    const live = liveStream();
    fetchMock.mockResolvedValue(live.res);
    renderPanel();
    await userEvent.type(await screen.findByRole('textbox', { name: 'הודעה לעוזר' }), 'שלום');
    await userEvent.click(screen.getByRole('button', { name: 'שלח' }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    act(() => live.push(['tool_start', { tool: 'a', label_he: 'בודק מלאי' }]));
    const region = panelBox().querySelector('[role="status"][aria-live="polite"]')!;
    await waitFor(() => expect(region).toHaveTextContent('בודק מלאי'));
    detailBody = { ...detailBody, messages: [
      { role: 'user', text: 'שלום', at: '2026-12-12T08:00:00Z' },
      { role: 'assistant', text: 'יש 30 קרטונים', at: '2026-12-12T08:00:02Z' },
    ] };
    act(() => live.push(['done', { text: 'יש 30 קרטונים', invalidates: [] }]));
    act(() => live.close());
    await waitFor(() => expect(region).toHaveTextContent('יש 30 קרטונים'));
  });
});

describe('executing cards (R31)', () => {
  const conv = { id: 'c1', title: null, created_at: '2026-12-12T08:00:00Z' };
  const iso = (ms: number) => new Date(Date.now() + ms).toISOString();

  it('a leased card is disabled with "מבצע…" and a note', async () => {
    conversations = [conv];
    detailBody.pending = [card('x1', { status: 'executing', decision: 'approve', executing_until: iso(60_000) })];
    renderPanel();
    const c = await screen.findByRole('group', { name: 'עדכון מלאי x1' });
    expect(within(c).getByRole('button', { name: 'מבצע…' })).toBeDisabled();
    expect(within(c).getByText('הפעולה בביצוע')).toBeInTheDocument();
    expect(within(c).queryByRole('button', { name: 'בטל' })).not.toBeInTheDocument();
    expect(within(c).queryByRole('button', { name: 'אשר x1' })).not.toBeInTheDocument();
  });

  it('a lapsed card says so and resends the stored decision with a fresh key', async () => {
    conversations = [conv];
    detailBody.pending = [card('x1', { status: 'executing', decision: 'approve', executing_until: iso(-1000), turn: 4 })];
    fetchMock.mockImplementation(() => Promise.resolve(sse(['done', { text: 'ok', invalidates: [] }])));
    renderPanel();
    const c = await screen.findByRole('group', { name: 'עדכון מלאי x1' });
    expect(within(c).getByText('הפעולה לא הושלמה. אפשר לאשר שוב.')).toBeInTheDocument();
    expect(within(c).queryByRole('button', { name: 'בטל' })).not.toBeInTheDocument(); // a changed decision would be rejected
    await userEvent.click(within(c).getByRole('button', { name: 'אשר x1' }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    const [, init] = fetchMock.mock.calls[0]!;
    expect(JSON.parse(init.body)).toEqual({ turn: 4, decisions: [{ tool_call_id: 'x1', approved: true }] });
    expect(init.headers['Idempotency-Key']).toBeTruthy();
  });

  it('R38: a lapsed approved card past its expiry says the outcome is unknown and cannot be resent', async () => {
    conversations = [conv];
    detailBody.pending = [
      card('x1', { status: 'executing', decision: 'approve', executing_until: iso(-1000), expires_at: iso(-500) }),
    ];
    renderPanel();
    const c = await screen.findByRole('group', { name: 'עדכון מלאי x1' });
    expect(c).toHaveAttribute('data-state', 'unknown');
    expect(within(c).getByText('לא ידוע אם בוצע')).toBeInTheDocument();
    expect(within(c).getByText(/ייתכן שהיא בוצעה/)).toBeInTheDocument();
    expect(within(c).queryByRole('button')).not.toBeInTheDocument();
  });

  it('shows a test-mode badge only when the backend reports AI_MODE=test', async () => {
    conversations = [conv];
    (detailBody as Record<string, unknown>).mode = 'test';
    const first = renderPanel();
    expect(await screen.findByTestId('assistant-test-mode')).toHaveTextContent('מצב בדיקה');
    first.unmount();
    (detailBody as Record<string, unknown>).mode = 'real';
    renderPanel();
    await screen.findByRole('textbox');
    expect(screen.queryByTestId('assistant-test-mode')).not.toBeInTheDocument();
  });

  it('a card becomes decidable again when its lease lapses', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      conversations = [conv];
      detailBody.pending = [card('x1', { status: 'executing', decision: 'approve', executing_until: iso(4000) })];
      renderPanel();
      const c = await screen.findByRole('group', { name: 'עדכון מלאי x1' });
      expect(within(c).getByText('הפעולה בביצוע')).toBeInTheDocument();
      await act(async () => void vi.advanceTimersByTime(4200));
      await waitFor(() => expect(within(c).getByText('הפעולה לא הושלמה. אפשר לאשר שוב.')).toBeInTheDocument());
      expect(within(c).getByRole('button', { name: 'אשר x1' })).toBeEnabled();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('review follow-ups', () => {
  it('a 409 action_not_pending on resend refetches and leaves no banner once the card is gone', async () => {
    conversations = [{ id: 'c1', title: null, created_at: '2026-12-12T08:00:00Z' }];
    detailBody.pending = [card('x1', { status: 'executing', decision: 'approve', executing_until: new Date(Date.now() - 1000).toISOString() })];
    fetchMock.mockImplementation(() => {
      detailBody = { ...detailBody, pending: [] }; // the server had finished it
      return Promise.resolve(new Response(JSON.stringify({ code: 'assistant.action_not_pending' }), { status: 409 }));
    });
    renderPanel();
    await userEvent.click(await screen.findByRole('button', { name: 'אשר x1' }));
    await waitFor(() => expect(screen.queryByRole('group', { name: 'עדכון מלאי x1' })).not.toBeInTheDocument());
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('the Starter retry resends the failed text even if the draft was cleared', async () => {
    post.mockResolvedValueOnce({ data: undefined, error: { code: 'assistant.unavailable' }, response: new Response(null, { status: 503 }) });
    renderPanel();
    const box = await screen.findByRole('textbox', { name: 'הודעה לעוזר' });
    await userEvent.type(box, 'שלום');
    await userEvent.click(screen.getByRole('button', { name: 'שלח' }));
    await screen.findByRole('alert');
    await userEvent.clear(screen.getByRole('textbox', { name: 'הודעה לעוזר' }));
    const calls = post.mock.calls.length;
    await userEvent.click(screen.getByRole('button', { name: 'נסו שוב' }));
    await waitFor(() => expect(post.mock.calls.length).toBe(calls + 1));
  });

  it('a repeated step label is announced again', async () => {
    const live = liveStream();
    fetchMock.mockResolvedValue(live.res);
    renderPanel('/today');
    await userEvent.type(await screen.findByRole('textbox', { name: 'הודעה לעוזר' }), 'שלום');
    await userEvent.click(screen.getByRole('button', { name: 'שלח' }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    const region = panelBox().querySelector('[role="status"][aria-live="polite"]')!;
    act(() => live.push(['tool_start', { tool: 'a', label_he: 'בודק מלאי' }]));
    await waitFor(() => expect(region.textContent).toContain('בודק מלאי'));
    const first = region.textContent;
    act(() => live.push(['tool_end', { tool: 'a', ok: true }], ['tool_start', { tool: 'a', label_he: 'בודק מלאי' }]));
    await waitFor(() => expect(region.textContent).not.toBe(first));
    expect(region.textContent).toContain('בודק מלאי');
    act(() => live.close());
  });

  it('closing with body as the opener (iOS tap) focuses the launcher', async () => {
    const onOpenChange = vi.fn();
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
    const ui = (o: boolean) => (
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={['/today']}>
          <AssistantLauncher variant="bar" onClick={() => {}} open={o} />
          <AssistantPanel open={o} onOpenChange={onOpenChange} />
        </MemoryRouter>
      </QueryClientProvider>
    );
    (document.activeElement as HTMLElement | null)?.blur();
    const r = render(ui(false));
    r.rerender(ui(true)); // opened without the launcher having focus
    r.rerender(ui(false));
    await waitFor(() => expect(document.querySelector('[data-assistant-launcher="bar"]')).toHaveFocus());
  });
});

describe('live answer text and queue status', () => {
  const conv = { id: 'c1', title: null, created_at: '2026-12-12T08:00:00Z' };
  async function startTurn(live: ReturnType<typeof liveStream>) {
    conversations = [conv];
    fetchMock.mockResolvedValue(live.res);
    renderPanel();
    await userEvent.type(await screen.findByRole('textbox', { name: 'הודעה לעוזר' }), 'שלום');
    await userEvent.click(screen.getByRole('button', { name: 'שלח' }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
  }
  const liveBubble = () => panelBox().querySelector('[data-live="true"]');

  it('shows the accumulating answer in one bubble, announced once at the end, and hands over to the stored message', async () => {
    const live = liveStream();
    await startTurn(live);
    const region = panelBox().querySelector('[role="status"][aria-live="polite"]')!;
    expect(liveBubble()).toBeNull(); // nothing until the first fragment: no empty bubble
    act(() => live.push(['text_delta', { text: 'יש ' }]));
    await waitFor(() => expect(liveBubble()).toHaveTextContent('יש'));
    act(() => live.push(['text_delta', { text: '30 קרטונים' }]));
    await waitFor(() => expect(liveBubble()).toHaveTextContent('יש 30 קרטונים'));
    expect(liveBubble()).toHaveAttribute('aria-busy', 'true');
    expect(region).not.toHaveTextContent('קרטונים'); // fragments are not announced

    act(() => live.push(['done', { text: 'יש 30 קרטונים', invalidates: [] }]));
    act(() => live.close());
    await waitFor(() => expect(screen.getByRole('textbox', { name: 'הודעה לעוזר' })).toBeEnabled());
    // The turn ended but the stored message has not arrived: the answer stays, finished.
    expect(liveBubble()).toHaveTextContent('יש 30 קרטונים');
    expect(liveBubble()).toHaveAttribute('aria-busy', 'false');
    expect(screen.getAllByText(/יש 30 קרטונים/)).toHaveLength(1);
  });

  it('hands over to the stored message without a second bubble', async () => {
    const live = liveStream();
    await startTurn(live);
    const region = panelBox().querySelector('[role="status"][aria-live="polite"]')!;
    act(() => live.push(['text_delta', { text: 'יש 30 קרטונים' }]));
    await waitFor(() => expect(liveBubble()).toHaveTextContent('יש 30 קרטונים'));
    detailBody = { ...detailBody, messages: [
      { role: 'user', text: 'שלום', at: '2026-12-12T08:00:00Z' },
      { role: 'assistant', text: 'יש 30 קרטונים', at: '2026-12-12T08:00:02Z' },
    ] };
    act(() => live.push(['done', { text: 'יש 30 קרטונים', invalidates: [] }]));
    act(() => live.close());
    await waitFor(() => expect(liveBubble()).toBeNull()); // replaced by the stored message
    await waitFor(() => expect(region).toHaveTextContent('יש 30 קרטונים')); // announced once, on completion
    expect(screen.getAllByText(/יש 30 קרטונים/).filter((n) => !n.closest('[role="status"]'))).toHaveLength(1);
  });

  it('done.text wins over what streamed, and text before a tool call is dropped', async () => {
    const live = liveStream();
    await startTurn(live);
    act(() => live.push(['text_delta', { text: 'בודק' }]));
    await waitFor(() => expect(liveBubble()).toHaveTextContent('בודק'));
    act(() => live.push(['tool_start', { tool: 'a', label_he: 'בודק מלאי' }]));
    await waitFor(() => expect(liveBubble()).toBeNull());
    act(() => live.push(['tool_end', { tool: 'a', ok: true }], ['text_delta', { text: 'התשובה' }]));
    await waitFor(() => expect(liveBubble()).toHaveTextContent('התשובה'));
    act(() => live.push(['done', { text: 'התשובה הסופית', invalidates: [] }]));
    act(() => live.close());
    await waitFor(() => expect(liveBubble()).toHaveTextContent('התשובה הסופית'));
  });

  it('an error removes the partial answer', async () => {
    const live = liveStream();
    await startTurn(live);
    act(() => live.push(['text_delta', { text: 'חלקי' }]));
    await waitFor(() => expect(liveBubble()).toHaveTextContent('חלקי'));
    act(() => live.push(['error', { code: 'assistant.unavailable', message_he: 'x', message_en: 'x' }]));
    act(() => live.close());
    await waitFor(() => expect(liveBubble()).toBeNull());
    expect(await screen.findByRole('alert')).toBeInTheDocument();
  });

  it('queued shows the position in Hebrew and disappears on the next event', async () => {
    const live = liveStream();
    await startTurn(live);
    act(() => live.push(['queued', { position: 2 }]));
    expect(await screen.findByTestId('assistant-queued')).toHaveTextContent('ממתין בתור (מקום 2)');
    act(() => live.push(['queued', { position: 1 }]));
    await waitFor(() => expect(screen.getByTestId('assistant-queued')).toHaveTextContent('ממתין בתור (מקום 1)'));
    act(() => live.push(['text_delta', { text: 'שלום' }]));
    await waitFor(() => expect(screen.queryByTestId('assistant-queued')).toBeNull());
    act(() => live.push(['done', { text: 'שלום', invalidates: [] }]));
    act(() => live.close());
  });
});

describe('WS3: recovery, stop, feedback, privacy, polling', () => {
  const conv = { id: 'c1', title: null, created_at: '2026-12-12T08:00:00Z' };
  const answer = { id: 'm-ans', role: 'assistant', text: 'יש 12 יחידות', at: '2026-12-12T08:00:01Z', feedback: null };
  const prompt = { id: 'm-q', role: 'user', text: 'כמה יש?', at: '2026-12-12T08:00:00Z' };
  const detailCalls = () => get.mock.calls.filter(([p]) => String(p).endsWith('/{conversation_id}')).length;

  async function startTurn(live: ReturnType<typeof liveStream>) {
    conversations = [conv];
    fetchMock.mockResolvedValue(live.res);
    renderPanel();
    await userEvent.type(await screen.findByRole('textbox', { name: 'הודעה לעוזר' }), 'שלום');
    await userEvent.click(screen.getByRole('button', { name: 'שלח' }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
  }

  it('does not show the loading hint once text or a queue position has arrived (fake timers)', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const live = liveStream();
      await startTurn(live);
      act(() => live.push(['queued', { position: 1 }]));
      await screen.findByTestId('assistant-queued');
      act(() => void vi.advanceTimersByTime(3500));
      expect(screen.queryByText(/המודל נטען/)).not.toBeInTheDocument();
      act(() => live.push(['text_delta', { text: 'שלום' }]));
      await waitFor(() => expect(panelBox().querySelector('[data-live="true"]')).not.toBeNull());
      act(() => void vi.advanceTimersByTime(5000));
      expect(screen.queryByText(/המודל נטען/)).not.toBeInTheDocument();
      act(() => live.close());
    } finally {
      vi.useRealTimers();
    }
  });

  it('announces the queue once, when the turn enters it', async () => {
    const live = liveStream();
    await startTurn(live);
    const region = panelBox().querySelector('[role="status"][aria-live="polite"]')!;
    act(() => live.push(['queued', { position: 3 }]));
    await waitFor(() => expect(region).toHaveTextContent('ממתין בתור (מקום 3)'));
    act(() => live.push(['queued', { position: 2 }]));
    await waitFor(() => expect(screen.getByTestId('assistant-queued')).toHaveTextContent('מקום 2'));
    expect(region).toHaveTextContent('ממתין בתור (מקום 3)'); // still the first announcement
    act(() => live.close());
  });

  it('a connection lost mid-answer drops the partial text, shows the network error and frees the composer', async () => {
    const live = liveStream();
    await startTurn(live);
    act(() => live.push(['text_delta', { text: 'חלק מהתשובה' }]));
    await waitFor(() => expect(panelBox().querySelector('[data-live="true"]')).toHaveTextContent('חלק מהתשובה'));
    act(() => live.close()); // no terminal event
    expect(await screen.findByRole('alert')).toHaveTextContent(errorText('assistant.network'));
    expect(panelBox().querySelector('[data-live="true"]')).toBeNull();
    await waitFor(() => expect(screen.getByRole('textbox', { name: 'הודעה לעוזר' })).toBeEnabled());
  });

  it('batches fragments per frame and still shows all of them', async () => {
    const live = liveStream();
    await startTurn(live);
    act(() => live.push(['text_delta', { text: 'א' }], ['text_delta', { text: 'ב' }], ['text_delta', { text: 'ג' }]));
    await waitFor(() => expect(panelBox().querySelector('[data-live="true"]')).toHaveTextContent('אבג'));
    act(() => live.close());
  });

  it('cards cannot be decided while a message streams', async () => {
    detailBody.messages = [prompt, answer];
    detailBody.pending = [card('x1')];
    const live = liveStream();
    await startTurn(live);
    expect(screen.getByRole('button', { name: 'אשר x1' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'בטל' })).toBeDisabled();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    act(() => live.close());
  });

  it('stop: the button replaces שלח while a message streams, calls cancel and the stream ends with cancelled', async () => {
    const live = liveStream();
    await startTurn(live);
    post.mockImplementation(() => Promise.resolve({ data: { status: 'cancelling' }, error: undefined, response: new Response(null, { status: 200 }) }));
    const stop = await screen.findByRole('button', { name: 'עצור את התשובה' });
    expect(screen.queryByRole('button', { name: 'שלח' })).not.toBeInTheDocument();
    await waitFor(() => expect(stop).toHaveFocus()); // keyboard users land on it
    const before = detailCalls();
    await userEvent.keyboard('{Enter}');
    await waitFor(() =>
      expect(post).toHaveBeenCalledWith('/api/v1/assistant/conversations/{conversation_id}/cancel', { params: { path: { conversation_id: 'c1' } } }),
    );
    act(() => live.push(['cancelled', {}]));
    act(() => live.close());
    await waitFor(() => expect(screen.getByRole('textbox', { name: 'הודעה לעוזר' })).toBeEnabled());
    expect(screen.queryByRole('alert')).not.toBeInTheDocument(); // stopping is not an error
    await waitFor(() => expect(detailCalls()).toBeGreaterThan(before)); // the stored seal is fetched
    expect(screen.getByRole('button', { name: 'שלח' })).toBeInTheDocument();
  });

  it('a decision run that ends in an error refetches the conversation and the card shows as failed', async () => {
    conversations = [conv];
    detailBody.messages = [prompt, answer];
    detailBody.pending = [card('x1')];
    fetchMock.mockImplementation(() => {
      // What the server settled before it sent the error: the card failed, with its reason.
      detailBody.pending = [
        card('x1', { status: 'failed', error_code: 'assistant.model_unavailable', error_message_he: 'מודל השפה אינו זמין כרגע', unknown: false }),
      ];
      return Promise.resolve(sse(['error', { code: 'assistant.model_unavailable', message_he: 'x', message_en: 'x' }]));
    });
    renderPanel();
    const before = detailCalls();
    await userEvent.click(await screen.findByRole('button', { name: 'אשר x1' }));
    await waitFor(() => expect(detailCalls()).toBeGreaterThan(before + 0));
    const failed = await screen.findByRole('group', { name: 'עדכון מלאי x1' });
    await waitFor(() => expect(failed).toHaveAttribute('data-state', 'failed'));
    expect(within(failed).getByText('הפעולה לא בוצעה')).toBeInTheDocument();
    expect(within(failed).getByText('מודל השפה אינו זמין כרגע')).toBeInTheDocument();
    expect(within(failed).queryByRole('button')).toBeNull();
  });

  it('a failed card with an unknown outcome shows the unknown text', async () => {
    conversations = [conv];
    detailBody.messages = [prompt, answer];
    detailBody.pending = [card('x1', { status: 'failed', unknown: true })];
    renderPanel();
    const c = await screen.findByRole('group', { name: 'עדכון מלאי x1' });
    expect(c).toHaveAttribute('data-state', 'unknown');
    expect(within(c).getByText('לא ידוע אם בוצע')).toBeInTheDocument();
  });

  it('thumbs: rating saves at once, the pressed thumb can be pressed again to take it back, and a comment can be added', async () => {
    conversations = [conv];
    detailBody.messages = [prompt, answer];
    put.mockImplementation((_p: string, init: { body: { rating: string; comment: string | null } }) => {
      detailBody.messages = [prompt, { ...answer, feedback: init.body }];
      return Promise.resolve(ok(init.body));
    });
    del.mockImplementation(() => Promise.resolve({ data: undefined, error: undefined, response: new Response(null, { status: 204 }) }));
    renderPanel();
    const group = await screen.findByRole('group', { name: 'דירוג התשובה' });
    const up = within(group).getByRole('button', { name: 'תשובה מועילה' });
    expect(up).toHaveAttribute('aria-pressed', 'false');
    await userEvent.click(up);
    await waitFor(() =>
      expect(put).toHaveBeenCalledWith('/api/v1/assistant/conversations/{conversation_id}/messages/{message_id}/feedback', {
        params: { path: { conversation_id: 'c1', message_id: 'm-ans' } },
        body: { rating: 'up', comment: null },
      }),
    );
    await waitFor(() => expect(within(group).getByRole('button', { name: 'תשובה מועילה' })).toHaveAttribute('aria-pressed', 'true'));
    await userEvent.click(within(group).getByRole('button', { name: 'הוסיפו הערה' }));
    await userEvent.type(screen.getByRole('textbox', { name: 'הערה על התשובה' }), 'מדויק');
    await userEvent.click(screen.getByRole('button', { name: 'שמור הערה' }));
    await waitFor(() =>
      expect(put).toHaveBeenLastCalledWith(expect.any(String), expect.objectContaining({ body: { rating: 'up', comment: 'מדויק' } })),
    );
    await userEvent.click(within(group).getByRole('button', { name: 'תשובה מועילה' }));
    await waitFor(() => expect(del).toHaveBeenCalled());
    expect(del.mock.calls[0]![1]).toEqual({ params: { path: { conversation_id: 'c1', message_id: 'm-ans' } } });
  });

  it('a stopped or failed seal has no thumbs (no id)', async () => {
    conversations = [conv];
    detailBody.messages = [prompt, { ...answer, id: null, text: 'המשתמש עצר את התשובה.' }];
    renderPanel();
    await screen.findByText('המשתמש עצר את התשובה.');
    expect(screen.queryByRole('group', { name: 'דירוג התשובה' })).toBeNull();
  });

  it('deleting a conversation asks first, then deletes and returns to the starter', async () => {
    conversations = [conv];
    detailBody.messages = [prompt, answer];
    del.mockImplementation(() => Promise.resolve({ data: undefined, error: undefined, response: new Response(null, { status: 204 }) }));
    renderPanel();
    await screen.findByText('יש 12 יחידות');
    await userEvent.click(screen.getByRole('button', { name: 'מחק שיחה' }));
    expect(del).not.toHaveBeenCalled();
    expect(screen.getByText(/למחוק את השיחה/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'ביטול' }));
    expect(screen.queryByText(/למחוק את השיחה/)).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'מחק שיחה' }));
    conversations = [];
    await userEvent.click(screen.getByRole('button', { name: 'מחק לצמיתות' }));
    await waitFor(() =>
      expect(del).toHaveBeenCalledWith('/api/v1/assistant/conversations/{conversation_id}', { params: { path: { conversation_id: 'c1' } } }),
    );
    await waitFor(() => expect(screen.queryByText('יש 12 יחידות')).toBeNull());
    expect(await screen.findByRole('button', { name: PROMPTS[0] })).toBeInTheDocument();
  });

  it('while a write executes the panel polls every 10 s, and stops polling when hidden', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      conversations = [conv];
      detailBody.messages = [prompt, answer];
      const future = new Date(Date.now() + 100_000).toISOString();
      detailBody.pending = [card('x1', { status: 'executing', decision: 'approve', executing_until: future })];
      const r = renderPanel();
      await screen.findByText('הפעולה בביצוע');
      const base = detailCalls();
      await act(async () => void vi.advanceTimersByTime(10_500));
      expect(detailCalls()).toBeGreaterThan(base); // polling while open
      r.rerenderOpen(false);
      const closed = detailCalls();
      await act(async () => void vi.advanceTimersByTime(35_000));
      expect(detailCalls()).toBe(closed); // closed: no polling at all
      r.rerenderOpen(true);
      await waitFor(() => expect(detailCalls()).toBeGreaterThan(closed)); // shown again: one look at once

      // A background tab does not poll either.
      const seen = detailCalls();
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
      act(() => void document.dispatchEvent(new Event('visibilitychange')));
      await act(async () => void vi.advanceTimersByTime(35_000));
      expect(detailCalls()).toBe(seen);
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
      act(() => void document.dispatchEvent(new Event('visibilitychange')));
      await waitFor(() => expect(detailCalls()).toBeGreaterThan(seen));
    } finally {
      vi.useRealTimers();
    }
  });

  it('M1: a stream cut in the same instant as the last fragment leaves no partial bubble behind', async () => {
    const live = liveStream();
    await startTurn(live);
    act(() => {
      live.push(['text_delta', { text: 'אחרון' }]);
      live.close(); // no terminal event
    });
    expect(await screen.findByRole('alert')).toHaveTextContent(errorText('assistant.network'));
    await new Promise((r) => setTimeout(r, 60)); // longer than a frame
    expect(panelBox().querySelector('[data-live="true"]')).toBeNull();
  });

  it('M5: stop keeps keyboard focus while it works, and says so when it fails', async () => {
    const live = liveStream();
    await startTurn(live);
    post.mockImplementation(() => Promise.reject(new TypeError('offline')));
    const stop = await screen.findByRole('button', { name: 'עצור את התשובה' });
    await waitFor(() => expect(stop).toHaveFocus());
    await userEvent.keyboard('{Enter}');
    expect(await screen.findByText('לא ניתן היה לעצור את התשובה. היא תסתיים בעצמה.')).toBeInTheDocument();
    expect(stop).not.toBeDisabled();
    expect(stop).toHaveFocus();
    act(() => live.close());
  });

  it('M5: a saved rating is announced and the pressed thumb keeps focus', async () => {
    conversations = [conv];
    detailBody.messages = [prompt, answer];
    put.mockImplementation((_p: string, init: { body: { rating: string; comment: string | null } }) => {
      detailBody.messages = [prompt, { ...answer, feedback: init.body }];
      return Promise.resolve(ok(init.body));
    });
    renderPanel();
    const up = await screen.findByRole('button', { name: 'תשובה מועילה' });
    up.focus();
    await userEvent.keyboard('{Enter}');
    await waitFor(() => expect(screen.getByText('הדירוג נשמר')).toBeInTheDocument());
    expect(screen.getByRole('button', { name: 'תשובה מועילה' })).toHaveFocus();
  });

  it('M9: the delete prompt takes focus, Escape closes only it and focus returns to the trash button', async () => {
    conversations = [conv];
    detailBody.messages = [prompt, answer];
    const { onOpenChange } = renderPanel();
    await screen.findByText('יש 12 יחידות');
    const trash = screen.getByRole('button', { name: 'מחק שיחה' });
    await userEvent.click(trash);
    await waitFor(() => expect(screen.getByRole('button', { name: 'מחק לצמיתות' })).toHaveFocus());
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByText(/למחוק את השיחה/)).toBeNull();
    expect(onOpenChange).not.toHaveBeenCalled(); // the panel stays open
    expect(screen.getByRole('button', { name: 'מחק שיחה' })).toHaveFocus();
  });
});
