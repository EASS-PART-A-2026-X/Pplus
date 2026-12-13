import { afterEach, describe, expect, it, vi } from 'vitest';
import { ProblemError, postStream, type AssistantEvent } from './stream';

const enc = new TextEncoder();

function sseResponse(chunks: Uint8Array[], status = 200): Response {
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      for (const ch of chunks) c.enqueue(ch);
      c.close();
    },
  });
  return new Response(body, { status, headers: { 'Content-Type': 'text/event-stream' } });
}

async function collect(gen: AsyncGenerator<AssistantEvent>) {
  const out: AssistantEvent[] = [];
  for await (const e of gen) out.push(e);
  return out;
}

afterEach(() => vi.unstubAllGlobals());

describe('postStream', () => {
  it('sends a POST with Accept and Idempotency-Key and parses frames', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      sseResponse([
        enc.encode('event: tool_start\ndata: {"tool":"search_items","label_he":"מחפש"}\n\n'),
        enc.encode('event: done\ndata: {"text":"סיימתי","invalidates":["stock"]}\n\n'),
      ]),
    );
    vi.stubGlobal('fetch', fetchMock);
    const events = await collect(postStream('/api/v1/assistant/conversations/c1/messages', { text: 'hi' }, 'key-1'));
    expect(events).toEqual([
      { type: 'tool_start', tool: 'search_items', label_he: 'מחפש' },
      { type: 'done', text: 'סיימתי', invalidates: ['stock'] },
    ]);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe('/api/v1/assistant/conversations/c1/messages');
    expect(init.method).toBe('POST');
    expect(init.headers['Idempotency-Key']).toBe('key-1');
    expect(init.headers.Accept).toBe('text/event-stream');
    expect(init.body).toBe('{"text":"hi"}');
  });

  it('parses text_delta and queued events', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        sseResponse([
          enc.encode('event: queued\ndata: {"position":2}\n\n'),
          enc.encode('event: text_delta\ndata: {"text":"שלו"}\n\n'),
          enc.encode('event: text_delta\ndata: {"text":"ם"}\n\n'),
        ]),
      ),
    );
    expect(await collect(postStream('/p', {}, 'k'))).toEqual([
      { type: 'queued', position: 2 },
      { type: 'text_delta', text: 'שלו' },
      { type: 'text_delta', text: 'ם' },
    ]);
  });

  it('parses a frame split across chunks', async () => {
    const text = 'event: tool_end\ndata: {"tool":"x","ok":true}\n\n';
    const mid = 14;
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(sseResponse([enc.encode(text.slice(0, mid)), enc.encode(text.slice(mid, 30)), enc.encode(text.slice(30))])),
    );
    expect(await collect(postStream('/p', {}, 'k'))).toEqual([{ type: 'tool_end', tool: 'x', ok: true }]);
  });

  it('decodes Hebrew UTF-8 split mid-character', async () => {
    const bytes = enc.encode('event: done\ndata: {"text":"שלום עולם","invalidates":[]}\n\n');
    const cut = bytes.indexOf(0xd7) + 1; // between the two bytes of the first Hebrew letter
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(sseResponse([bytes.slice(0, cut), bytes.slice(cut)])));
    expect(await collect(postStream('/p', {}, 'k'))).toEqual([{ type: 'done', text: 'שלום עולם', invalidates: [] }]);
  });

  it('handles CRLF frames and ignores comments', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(sseResponse([enc.encode(': ping\r\n\r\nevent: tool_end\r\ndata: {"tool":"a","ok":false}\r\n\r\n')])),
    );
    expect(await collect(postStream('/p', {}, 'k'))).toEqual([{ type: 'tool_end', tool: 'a', ok: false }]);
  });

  it('throws ProblemError with the problem code on a 409', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ code: 'assistant.turn_in_progress', message_he: 'תור פעיל' }), {
          status: 409,
          headers: { 'Content-Type': 'application/problem+json' },
        }),
      ),
    );
    const err = await collect(postStream('/p', {}, 'k')).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ProblemError);
    expect((err as ProblemError).code).toBe('assistant.turn_in_progress');
    expect((err as ProblemError).status).toBe(409);
  });

  it('uses code "unknown" when a non-2xx body is not JSON', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('boom', { status: 502 })));
    const err = await collect(postStream('/p', {}, 'k')).catch((e: unknown) => e);
    expect((err as ProblemError).code).toBe('unknown');
  });

  it('yields error events with their code', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(sseResponse([enc.encode('event: error\ndata: {"code":"assistant.unavailable","message_he":"א","message_en":"b"}\n\n')])),
    );
    const [e] = await collect(postStream('/p', {}, 'k'));
    expect(e).toMatchObject({ type: 'error', code: 'assistant.unavailable' });
  });

  it('cancels the body reader when the consumer stops early', async () => {
    let cancelled = false;
    const body = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(enc.encode('event: tool_end\ndata: {"tool":"x","ok":true}\n\n'));
      },
      cancel() {
        cancelled = true;
      },
    });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(body, { status: 200 })));
    for await (const e of postStream('/p', {}, 'k')) {
      expect(e.type).toBe('tool_end');
      break;
    }
    expect(cancelled).toBe(true);
  });
});

describe('cancelled', () => {
  it('is a known terminal event', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(sseResponse([enc.encode('event: cancelled\ndata: {"type":"cancelled"}\n\n')])));
    expect(await collect(postStream('/p', {}, 'k'))).toEqual([{ type: 'cancelled' }]);
  });
});
