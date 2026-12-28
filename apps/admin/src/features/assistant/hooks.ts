import { useCallback, useEffect, useReducer, useRef, useState, useSyncExternalStore } from 'react';
import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { api, unwrap } from '../../api/client';
import { qk } from '../../api/hooks';
import { ProblemError, postStream, type AssistantEvent } from './stream';
import type { ConversationDetail, ConversationSummary, Decision, DecisionsIn, FeedbackRating, PageContext, PendingAction, Step } from './types';

/** Backend invalidation tags (the `done` event) to the query keys the admin app already uses. */
export const INVALIDATION: Record<string, readonly unknown[][]> = {
  items: [[...qk.items]],
  stock: [[...qk.items], [...qk.moves], ['ledger-checks']],
  documents: [[...qk.docs], [...qk.items], [...qk.moves]],
  partners: [[...qk.customers], [...qk.suppliers]],
};

const LEASE_POLL_MS = 10_000;
const conversationsKey = ['assistant', 'conversations'] as const;
const conversationKey = (id: string) => ['assistant', 'conversation', id] as const;

export function useConversations() {
  return useQuery({
    queryKey: conversationsKey,
    queryFn: () => unwrap(api.GET('/api/v1/assistant/conversations')) as Promise<ConversationSummary[]>,
  });
}

/** True while the page is in the foreground tab (the Page Visibility API); background tabs do no polling. */
export function useDocumentVisible(): boolean {
  return useSyncExternalStore(
    (fn) => {
      document.addEventListener('visibilitychange', fn);
      return () => document.removeEventListener('visibilitychange', fn);
    },
    () => !document.hidden,
    () => true,
  );
}

/**
 * `active` = the panel is open and the page is visible. A hidden panel does no polling at all (the lease poll and the
 * lease timer both stop); coming back refetches once, so what happened meanwhile shows at once.
 */
export function useConversation(id: string | undefined, active = true) {
  const qc = useQueryClient();
  const wasActive = useRef(active);
  useEffect(() => {
    if (active && !wasActive.current && id) void qc.invalidateQueries({ queryKey: [...conversationKey(id)] });
    wasActive.current = active;
  }, [active, id, qc]);
  return useQuery({
    queryKey: conversationKey(id ?? ''),
    enabled: !!id,
    // While a decision is being executed the server settles it on its own: look again so a finished card goes away.
    refetchInterval: (q) => {
      const d = q.state.data as ConversationDetail | undefined;
      return active && d?.pending.some((a) => a.status === 'executing') ? LEASE_POLL_MS : false;
    },
    queryFn: () =>
      unwrap(
        api.GET('/api/v1/assistant/conversations/{conversation_id}', { params: { path: { conversation_id: id ?? '' } } }),
      ) as Promise<ConversationDetail>,
  });
}

/**
 * Reads the conversation again after a turn event. A fetch already in flight (the first read of a new conversation
 * often is) started before the event and would answer without its result; with no data yet, `invalidateQueries`
 * would only join that fetch. So it is cancelled first and the read starts over.
 */
async function refreshConversation(qc: QueryClient, conversationId: string) {
  const queryKey = [...conversationKey(conversationId)];
  await qc.cancelQueries({ queryKey });
  await qc.invalidateQueries({ queryKey });
}

function applyInvalidation(qc: QueryClient, tags: readonly string[]) {
  const seen = new Set<string>();
  for (const tag of tags) {
    for (const key of INVALIDATION[tag] ?? []) {
      const id = JSON.stringify(key);
      if (seen.has(id)) continue;
      seen.add(id);
      void qc.invalidateQueries({ queryKey: [...key] });
    }
  }
}

/**
 * `assistant.network` and `unknown` are client-only codes: a dropped connection or a stream that ended
 * without `done`/`error`, and a non-2xx body that was not a problem document. Others come from the server.
 */
const errorCode = (e: unknown) => (e instanceof ProblemError ? e.code : 'assistant.network');
const isAbort = (e: unknown) => e instanceof DOMException && e.name === 'AbortError';

/** One in-flight flag per conversation, shared by send and decide: the backend runs one turn at a time. */
type Guard = { current: boolean; subs: Set<() => void> };
const guards = new Map<string, Guard>();
const guardFor = (id: string) => {
  let g = guards.get(id);
  if (!g) guards.set(id, (g = { current: false, subs: new Set() }));
  return g;
};
const setInFlight = (g: Guard, value: boolean) => {
  g.current = value;
  g.subs.forEach((f) => f());
};

/** Test-only: forget every conversation's in-flight state (a test that leaves a stream hanging would leak it). */
export function resetAssistantGuards() {
  guards.clear();
}

/** True while any turn (message or decision batch) of this conversation streams, from this or another panel instance. */
export function useConversationBusy(conversationId: string): boolean {
  const g = guardFor(conversationId);
  const subscribe = useCallback(
    (fn: () => void) => {
      g.subs.add(fn);
      return () => void g.subs.delete(fn);
    },
    [g],
  );
  return useSyncExternalStore(subscribe, () => g.current);
}

/**
 * `network`: the run ended without a terminal event (the `done` may have been lost). `errored`: the stream ended
 * with an `error` event (the server stores it and replays it for the same key). `failed`: a problem response before the stream.
 */
type RunResult = 'ok' | 'errored' | 'failed' | 'network' | 'ignored';

/** Runs a stream and folds its events into steps/error state; shared by send and decide. */
function useTurnStream(conversationId: string) {
  const qc = useQueryClient();
  const [steps, setSteps] = useState<Step[]>([]);
  const [streaming, setStreaming] = useState(false);
  const [error, setError] = useState<string | undefined>();
  const [errorMessage, setErrorMessage] = useState<string | undefined>();
  const [pending, setPending] = useState<PendingAction[]>([]);
  // The answer so far (`text_delta`); after `done` it holds `done.text` until the stored message replaces it.
  const [liveText, setLiveText] = useState('');
  const [queued, setQueued] = useState<number | null>(null);

  const terminal = useRef(false);
  const errored = useRef(false);
  const inFlight = guardFor(conversationId); // shared by send and decide of this conversation
  const controller = useRef<AbortController | null>(null);
  // Closing the panel stops reading; the server keeps processing the turn by design.
  useEffect(() => () => controller.current?.abort(), []);

  // Text fragments arrive per token: they are gathered and shown once per animation frame, so a long answer does
  // not re-render (and re-scroll) the panel hundreds of times. Every other event shows what is gathered first.
  const gathered = useRef('');
  const frame = useRef<number | null>(null);
  const flushText = useCallback(() => {
    if (frame.current !== null) {
      cancelAnimationFrame(frame.current);
      frame.current = null;
    }
    const t = gathered.current;
    gathered.current = '';
    if (t) setLiveText((x) => x + t);
  }, []);
  /** Forgets fragments not shown yet (and the frame that would show them), when the live text is cleared for good. */
  const dropText = useCallback(() => {
    if (frame.current !== null) {
      cancelAnimationFrame(frame.current);
      frame.current = null;
    }
    gathered.current = '';
  }, []);
  useEffect(() => dropText, [dropText]);

  const onEvent = useCallback(
    (e: AssistantEvent) => {
      if (e.type !== 'queued') setQueued(null); // any other event means the turn left the queue
      if (e.type !== 'text_delta') flushText();
      switch (e.type) {
        case 'queued':
          setQueued(e.position);
          break;
        case 'text_delta':
          gathered.current += e.text;
          frame.current ??= requestAnimationFrame(() => {
            frame.current = null;
            const t = gathered.current;
            gathered.current = '';
            if (t) setLiveText((x) => x + t);
          });
          break;
        case 'tool_start':
          setLiveText(''); // text before a tool call is not the answer: `done.text` is only what follows the last one
          setSteps((s) => [...s, { tool: e.tool, label_he: e.label_he, status: 'running' }]);
          break;
        case 'tool_end':
          setSteps((s) => {
            const i = s.findLastIndex((x) => x.tool === e.tool && x.status === 'running');
            return i === -1 ? s : s.map((x, j) => (j === i ? { ...x, status: e.ok ? 'ok' : 'failed' } : x));
          });
          break;
        case 'approval_required':
          terminal.current = true; // a stream ends with exactly one of done / approval_required / error
          setLiveText('');
          applyInvalidation(qc, e.invalidates ?? []); // writes a decision run executed before it asked again
          setPending(e.actions);
          void refreshConversation(qc, conversationId);
          break;
        case 'cancelled':
          terminal.current = true; // the user stopped the turn: the stored prompt and its seal replace the live state
          setLiveText('');
          void refreshConversation(qc, conversationId);
          void qc.invalidateQueries({ queryKey: [...conversationsKey] });
          break;
        case 'done':
          terminal.current = true;
          setLiveText(e.text); // exactly what is stored, so the hand-over to the stored message does not jump
          applyInvalidation(qc, e.invalidates);
          void refreshConversation(qc, conversationId);
          void qc.invalidateQueries({ queryKey: [...conversationsKey] });
          break;
        case 'error':
          terminal.current = true;
          errored.current = true;
          setLiveText('');
          setError(e.code);
          setErrorMessage(e.message_he);
          // The server settled what it knew (a failed card, a released turn): show it now, not on the next poll.
          void refreshConversation(qc, conversationId);
          break;
      }
    },
    [qc, conversationId, flushText],
  );

  const run = useCallback(
    async (path: string, body: unknown, key: string): Promise<RunResult> => {
      if (inFlight.current) return 'ignored';
      setInFlight(inFlight, true);
      controller.current?.abort();
      const ctl = new AbortController();
      controller.current = ctl;
      terminal.current = false;
      errored.current = false;
      setStreaming(true);
      setError(undefined);
      setErrorMessage(undefined);
      setSteps([]);
      setPending([]);
      gathered.current = '';
      setLiveText('');
      setQueued(null);
      try {
        for await (const e of postStream(path, body, key, ctl.signal)) onEvent(e);
        if (ctl.signal.aborted) return 'network';
        if (!terminal.current) {
          dropText();
          setLiveText('');
          setError('assistant.network');
          return 'network';
        }
        return errored.current ? 'errored' : 'ok';
      } catch (e) {
        setQueued(null);
        if (!isAbort(e) && !ctl.signal.aborted) {
          setError(errorCode(e));
          dropText();
          setLiveText('');
        }
        return e instanceof ProblemError ? 'failed' : 'network';
      } finally {
        setInFlight(inFlight, false);
        if (controller.current === ctl) controller.current = null;
        if (!ctl.signal.aborted) setStreaming(false);
      }
    },
    [onEvent, dropText],
  );

  const busy = useConversationBusy(conversationId);
  return { steps, streaming, error, errorMessage, pending, liveText, queued, run, inFlight, busy };
}

export function useSendMessage(conversationId: string) {
  const { steps, streaming, error, errorMessage, pending, liveText, queued, run, inFlight, busy } = useTurnStream(conversationId);
  const [stopping, setStopping] = useState(false);
  const [stopFailed, setStopFailed] = useState(false);
  // One key per send; a retry of the same send reuses it so the server replays instead of duplicating.
  const last = useRef<{ body: { text: string; page?: PageContext }; key: string } | null>(null);
  const path = `/api/v1/assistant/conversations/${conversationId}/messages`;
  // The server stores a failed turn's final `error` event and replays it for the same key, so a retry after an
  // `error` event needs a new key. It keeps the key after a lost stream (no terminal event) and a problem response.
  const attempt = useCallback(
    async (cur: { body: { text: string; page?: PageContext }; key: string }) => {
      const r = await run(path, cur.body, cur.key);
      if (r === 'errored' && last.current === cur) cur.key = crypto.randomUUID();
    },
    [run, path],
  );

  const send = useCallback(
    async (text: string, page?: PageContext) => {
      if (inFlight.current) return;
      last.current = { body: page ? { text, page } : { text }, key: crypto.randomUUID() };
      await attempt(last.current);
    },
    [attempt],
  );
  const retry = useCallback(async () => {
    if (last.current) await attempt(last.current);
  }, [attempt]);

  /** Asks the server to stop the running answer; the stream then ends with `cancelled` (a decision batch is refused). */
  const stop = useCallback(async () => {
    setStopping(true);
    setStopFailed(false);
    try {
      await unwrap(api.POST('/api/v1/assistant/conversations/{conversation_id}/cancel', { params: { path: { conversation_id: conversationId } } }));
    } catch {
      // The turn goes on and the stream still ends by itself; the button comes back, and says so.
      setStopFailed(true);
    } finally {
      setStopping(false);
    }
  }, [conversationId]);

  return { send, retry, stop, stopping, stopFailed, steps, streaming, busy, error, errorMessage, pending, liveText, queued };
}

/**
 * An `executing` card is leased while the lease runs, and also until the data was fetched after the lease end:
 * the server may have finished it (or the client clock may be off), so only a fresh read can call it lapsed.
 */
const leased = (a: PendingAction, now: number, fetchedAt: number) => {
  if (a.status !== 'executing' || !a.executing_until) return false;
  const until = Date.parse(a.executing_until);
  return until > now || fetchedAt < until;
};

/** When the next lease ends, look at the server again and re-render with what it says. */
function useLeaseClock(conversationId: string, cards: PendingAction[], active: boolean) {
  const qc = useQueryClient();
  const [, bump] = useReducer((n: number) => n + 1, 0);
  const next = cards.reduce<number>((m, a) => {
    const t = a.executing_until ? Date.parse(a.executing_until) : NaN;
    return a.status === 'executing' && t > Date.now() ? Math.min(m, t) : m;
  }, Infinity);
  useEffect(() => {
    if (next === Infinity || !active) return;
    const t = setTimeout(() => {
      bump();
      void qc.refetchQueries({ queryKey: [...conversationKey(conversationId)] });
    }, Math.max(0, next - Date.now()) + 20);
    return () => clearTimeout(t);
  }, [next, qc, conversationId, active]);
}

export function useDecideActions(conversationId: string, active = true) {
  const { data, dataUpdatedAt } = useConversation(conversationId, active);
  const cards = (data?.pending ?? []).filter((a) => a.status === 'pending' || a.status === 'executing');
  useLeaseClock(conversationId, cards, active);
  const now = Date.now();
  const isLeased = (a: PendingAction) => leased(a, now, dataUpdatedAt);
  /**
   * R38: an approved card whose lease ran out and whose time is up. The write may have run, and the server
   * refuses it as expired, so it is not offered again; the next message settles it as "unknown".
   */
  const isUnknown = (a: PendingAction) => a.status === 'executing' && !isLeased(a) && a.decision !== 'deny' && Date.parse(a.expires_at) <= now;
  /** An executing card whose lease ran out and the server still lists it: it can be resent as it was. */
  const isLapsed = (a: PendingAction) => a.status === 'executing' && !isLeased(a) && !isUnknown(a);
  const decidable = cards.filter((a) => !isLeased(a) && !isUnknown(a));
  const turn = decidable[0]?.turn ?? 0;
  const { steps, streaming, error, errorMessage, liveText, queued, run, inFlight, busy } = useTurnStream(conversationId);
  const [picked, setPicked] = useState<Record<string, boolean>>({});
  // A lapsed card starts with its stored decision: the server rejects a different set for the same batch.
  const choices: Record<string, boolean> = {};
  for (const a of decidable) {
    const c = picked[a.tool_call_id] ?? (isLapsed(a) && a.decision ? a.decision === 'approve' : undefined);
    if (c !== undefined) choices[a.tool_call_id] = c;
  }
  const [submitting, setSubmitting] = useState(false);
  // R37: the server replays the stored outcome for a repeated key and rejects another decision set under it.
  // So the key is reused only when the run ended without a terminal event (a lost `done` is recovered by the
  // replay); after an `error` event or a problem response, the next send gets a new one.
  const keyed = useRef<{ sig: string; key: string } | null>(null);
  const path = `/api/v1/assistant/conversations/${conversationId}/actions`;

  const send = useCallback(
    async (decisions: Decision[]) => {
      if (inFlight.current) return;
      const sig = JSON.stringify([turn, decisions]);
      if (keyed.current?.sig !== sig) keyed.current = { sig, key: crypto.randomUUID() };
      const body: DecisionsIn = { turn, decisions };
      setSubmitting(true);
      try {
        const r = await run(path, body, keyed.current.key);
        if (r !== 'network') keyed.current = null;
      } finally {
        setSubmitting(false);
      }
    },
    [run, path, turn, inFlight],
  );

  const toDecisions = (c: Record<string, boolean>): Decision[] =>
    decidable.map((a) => ({ tool_call_id: a.tool_call_id, approved: c[a.tool_call_id] as boolean }));
  const allDecided = decidable.length > 0 && decidable.every((a) => choices[a.tool_call_id] !== undefined);
  const anyLapsed = decidable.some(isLapsed);
  // The batch just lapsed: a key from an earlier try would replay an outcome of the old lease, so start a new one (once).
  useEffect(() => {
    if (anyLapsed) keyed.current = null;
  }, [anyLapsed]);

  const choose = (toolCallId: string, approved: boolean) => {
    if (decidable.length === 1) {
      // A lone card has nothing to batch: the click is the decision.
      const next = { [toolCallId]: approved };
      setPicked(next);
      void send(toDecisions(next));
      return;
    }
    setPicked((c) => ({ ...c, [toolCallId]: approved }));
  };
  const chooseAll = (approved: boolean) => {
    setPicked(Object.fromEntries(decidable.map((a) => [a.tool_call_id, approved])));
  };
  const submit = async () => {
    if (!allDecided || submitting) return;
    await send(toDecisions(choices));
  };

  return {
    choose,
    chooseAll,
    choices,
    submit,
    submitting: submitting || streaming,
    canSubmit: allDecided && !submitting && !streaming && !busy,
    busy,
    cards,
    cardCount: decidable.length,
    isLeased,
    isLapsed,
    isUnknown,
    anyLapsed,
    steps,
    liveText,
    queued,
    error,
    errorMessage,
  };
}

/** Thumbs up/down (with an optional short comment) on an answer; rating the same way again takes it back. */
export function useFeedback(conversationId: string) {
  const qc = useQueryClient();
  const refresh = () => qc.invalidateQueries({ queryKey: [...conversationKey(conversationId)] });
  const path = { conversation_id: conversationId };
  const rate = useMutation({
    mutationFn: ({ messageId, rating, comment }: { messageId: string; rating: FeedbackRating; comment?: string | null }) =>
      unwrap(
        api.PUT('/api/v1/assistant/conversations/{conversation_id}/messages/{message_id}/feedback', {
          params: { path: { ...path, message_id: messageId } },
          body: { rating, comment: comment ?? null },
        }),
      ),
    onSettled: refresh,
  });
  const clear = useMutation({
    mutationFn: (messageId: string) =>
      unwrap(
        api.DELETE('/api/v1/assistant/conversations/{conversation_id}/messages/{message_id}/feedback', {
          params: { path: { ...path, message_id: messageId } },
        }),
      ),
    onSettled: refresh,
  });
  return { rate, clear };
}

/** Hard-deletes a conversation of the user (the server audits it); 409 while a turn or a write is running. */
export function useDeleteConversation() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) =>
      unwrap(api.DELETE('/api/v1/assistant/conversations/{conversation_id}', { params: { path: { conversation_id: id } } })),
    onSuccess: (_d, id) => {
      qc.removeQueries({ queryKey: [...conversationKey(id)] });
      void qc.invalidateQueries({ queryKey: [...conversationsKey] });
    },
  });
}
