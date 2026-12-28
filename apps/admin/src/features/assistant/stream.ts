import { csrfHeaders, type Problem } from '../../api/client';
import type { PendingAction } from './types';

export type AssistantEvent =
  | { type: 'tool_start'; tool: string; label_he: string }
  | { type: 'tool_end'; tool: string; ok: boolean }
  | { type: 'text_delta'; text: string }
  | { type: 'queued'; position: number }
  | { type: 'approval_required'; actions: PendingAction[]; invalidates?: string[] }
  | { type: 'done'; text: string; invalidates: string[] }
  | { type: 'cancelled' }
  | { type: 'error'; code: string; message_he?: string; message_en?: string };

const EVENT_TYPES = new Set(['tool_start', 'tool_end', 'text_delta', 'queued', 'approval_required', 'done', 'cancelled', 'error']);

/** A non-2xx RFC 9457 response from a streaming endpoint. */
export class ProblemError extends Error {
  readonly code: string;
  readonly status: number;
  readonly problem: Partial<Problem> | null;
  constructor(code: string, status = 0, problem: Partial<Problem> | null = null) {
    super(problem?.message_he ?? code);
    this.code = code;
    this.status = status;
    this.problem = problem;
  }
}

function parseFrame(frame: string): AssistantEvent | null {
  let event = 'message';
  const data: string[] = [];
  for (const line of frame.split('\n')) {
    if (line === '' || line.startsWith(':')) continue;
    const i = line.indexOf(':');
    const field = i === -1 ? line : line.slice(0, i);
    let value = i === -1 ? '' : line.slice(i + 1);
    if (value.startsWith(' ')) value = value.slice(1);
    if (field === 'event') event = value;
    else if (field === 'data') data.push(value);
  }
  if (data.length === 0 || !EVENT_TYPES.has(event)) return null;
  try {
    const payload = JSON.parse(data.join('\n')) as Record<string, unknown>;
    return { ...payload, type: event } as AssistantEvent;
  } catch {
    return null;
  }
}

/** POST `body` and yield the SSE events of the response. Frames may span chunks, even mid UTF-8 character. */
export async function* postStream(
  path: string,
  body: unknown,
  idempotencyKey: string,
  signal?: AbortSignal,
): AsyncGenerator<AssistantEvent> {
  const res = await fetch(`${import.meta.env.VITE_API_ORIGIN ?? ''}${path}`, {
    method: 'POST',
    headers: {
      Accept: 'text/event-stream',
      'Content-Type': 'application/json',
      'Idempotency-Key': idempotencyKey,
      ...csrfHeaders(),
    },
    body: JSON.stringify(body),
    signal,
  });
  if (!res.ok) {
    let problem: Partial<Problem> | null = null;
    try {
      problem = (await res.json()) as Partial<Problem>;
    } catch {
      problem = null;
    }
    throw new ProblemError(problem?.code ?? 'unknown', res.status, problem);
  }
  if (!res.body) return;
  const reader = res.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';
  let finished = false;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      buffer += decoder.decode(value, { stream: !done });
      buffer = buffer.replace(/\r\n?/g, '\n');
      let sep: number;
      while ((sep = buffer.indexOf('\n\n')) !== -1) {
        const ev = parseFrame(buffer.slice(0, sep));
        buffer = buffer.slice(sep + 2);
        if (ev) yield ev;
      }
      if (done) break;
    }
    finished = true;
    const tail = parseFrame(buffer);
    if (tail) yield tail;
  } finally {
    // Left early (consumer stopped or aborted): free the connection instead of just unlocking it.
    if (!finished) await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}
