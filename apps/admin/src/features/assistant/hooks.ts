import { useCallback, useRef, useState } from 'react';
import { useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { api, unwrap } from '../../api/client';
import { qk } from '../../api/hooks';
import { ProblemError, postStream, type AssistantEvent } from './stream';
import type { ConversationDetail, ConversationSummary, Decision, DecisionsIn, PageContext, PendingAction, Step } from './types';

/** Backend invalidation tags (the `done` event) to the query keys the admin app already uses. */
export const INVALIDATION: Record<string, readonly unknown[][]> = {
  items: [[...qk.items]],
  stock: [[...qk.items], [...qk.moves], ['ledger-checks']],
  documents: [[...qk.docs], [...qk.items], [...qk.moves]],
  partners: [[...qk.customers], [...qk.suppliers]],
};

const conversationsKey = ['assistant', 'conversations'] as const;
const conversationKey = (id: string) => ['assistant', 'conversation', id] as const;

export function useConversations() {
  return useQuery({
    queryKey: conversationsKey,
    queryFn: () => unwrap(api.GET('/api/v1/assistant/conversations')) as Promise<ConversationSummary[]>,
  });
}

export function useConversation(id: string | undefined) {
  return useQuery({
    queryKey: conversationKey(id ?? ''),
    enabled: !!id,
    queryFn: () =>
      unwrap(
        api.GET('/api/v1/assistant/conversations/{conversation_id}', { params: { path: { conversation_id: id ?? '' } } }),
      ) as Promise<ConversationDetail>,
  });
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

const errorCode = (e: unknown) => (e instanceof ProblemError ? e.code : 'assistant.network');

/** Runs a stream and folds its events into steps/error state; shared by send and decide. */
function useTurnStream(conversationId: string) {
  const qc = useQueryClient();
  const [steps, setSteps] = useState<Step[]>([]);
  const [streaming, setStreaming] = useState(false);
  const [error, setError] = useState<string | undefined>();
  const [pending, setPending] = useState<PendingAction[]>([]);

  const onEvent = useCallback(
    (e: AssistantEvent) => {
      switch (e.type) {
        case 'tool_start':
          setSteps((s) => [...s, { tool: e.tool, label_he: e.label_he, status: 'running' }]);
          break;
        case 'tool_end':
          setSteps((s) => {
            const i = s.findLastIndex((x) => x.tool === e.tool && x.status === 'running');
            return i === -1 ? s : s.map((x, j) => (j === i ? { ...x, status: e.ok ? 'ok' : 'failed' } : x));
          });
          break;
        case 'approval_required':
          setPending(e.actions);
          void qc.invalidateQueries({ queryKey: [...conversationKey(conversationId)] });
          break;
        case 'done':
          applyInvalidation(qc, e.invalidates);
          void qc.invalidateQueries({ queryKey: [...conversationKey(conversationId)] });
          void qc.invalidateQueries({ queryKey: [...conversationsKey] });
          break;
        case 'error':
          setError(e.code);
          break;
      }
    },
    [qc, conversationId],
  );

  const run = useCallback(
    async (path: string, body: unknown, key: string) => {
      setStreaming(true);
      setError(undefined);
      setSteps([]);
      setPending([]);
      try {
        for await (const e of postStream(path, body, key)) onEvent(e);
        return true;
      } catch (e) {
        setError(errorCode(e));
        return false;
      } finally {
        setStreaming(false);
      }
    },
    [onEvent],
  );

  return { steps, streaming, error, pending, run };
}

export function useSendMessage(conversationId: string) {
  const { steps, streaming, error, pending, run } = useTurnStream(conversationId);
  // One key per send; a retry of the same send reuses it so the server replays instead of duplicating.
  const last = useRef<{ body: { text: string; page?: PageContext }; key: string } | null>(null);
  const path = `/api/v1/assistant/conversations/${conversationId}/messages`;

  const send = useCallback(
    async (text: string, page?: PageContext) => {
      last.current = { body: page ? { text, page } : { text }, key: crypto.randomUUID() };
      await run(path, last.current.body, last.current.key);
    },
    [run, path],
  );
  const retry = useCallback(async () => {
    if (last.current) await run(path, last.current.body, last.current.key);
  }, [run, path]);

  return { send, retry, steps, streaming, error, pending };
}

export function useDecideActions(conversationId: string, turn: number) {
  const { data } = useConversation(conversationId);
  const cards = (data?.pending ?? []).filter((a) => a.status === 'pending');
  const { steps, streaming, error, run } = useTurnStream(conversationId);
  const [choices, setChoices] = useState<Record<string, boolean>>({});
  const [submitting, setSubmitting] = useState(false);
  const key = useRef<string | null>(null);
  const path = `/api/v1/assistant/conversations/${conversationId}/actions`;

  const send = useCallback(
    async (decisions: Decision[]) => {
      key.current ??= crypto.randomUUID();
      const body: DecisionsIn = { turn, decisions };
      setSubmitting(true);
      try {
        if (await run(path, body, key.current)) key.current = null;
      } finally {
        setSubmitting(false);
      }
    },
    [run, path, turn],
  );

  const toDecisions = (c: Record<string, boolean>): Decision[] =>
    cards.map((a) => ({ tool_call_id: a.tool_call_id, approved: c[a.tool_call_id] as boolean }));
  const allDecided = cards.length > 0 && cards.every((a) => choices[a.tool_call_id] !== undefined);

  const choose = (toolCallId: string, approved: boolean) => {
    key.current = null; // changed decisions are a new request
    if (cards.length === 1) {
      // A lone card has nothing to batch: the click is the decision.
      const next = { [toolCallId]: approved };
      setChoices(next);
      void send(toDecisions(next));
      return;
    }
    setChoices((c) => ({ ...c, [toolCallId]: approved }));
  };
  const chooseAll = (approved: boolean) => {
    key.current = null;
    setChoices(Object.fromEntries(cards.map((a) => [a.tool_call_id, approved])));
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
    canSubmit: allDecided && !submitting && !streaming,
    cardCount: cards.length,
    steps,
    error,
  };
}
