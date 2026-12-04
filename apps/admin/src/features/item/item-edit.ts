import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useCallback, useMemo } from 'react';
import { toast } from 'sonner';
import { api, ApiError, unwrap, type ItemFull } from '@/api/client';
import { qk } from '@/api/hooks';
import { toastUndo } from '@/lib/undo';

export type EditRequest = { tab: string; field: string; n: number };

/* ── Saving: one field at a time, applied at once, with "בטל" (ITEM-1, G-3) ── */

export type Body = Record<string, unknown>;

export function errorText(e: unknown, fallback = 'השמירה נכשלה. בדוק את החיבור ונסה שוב.') {
  return e instanceof ApiError ? e.userMessage : fallback;
}

export function useItemEdit(item: ItemFull) {
  const qc = useQueryClient();
  const latest = useCallback(() => qc.getQueryData<ItemFull>(qk.item(item.id)) ?? item, [qc, item]);

  /** PATCH /items/{id} with the version last read (the client adds the Idempotency-Key). */
  const send = useCallback(
    async (body: Body) => {
      const res = (await unwrap(
        api.PATCH('/api/v1/items/{item_id}', {
          params: { path: { item_id: item.id } },
          body: { ...body, version: latest().version } as never,
        }),
      )) as ItemFull | undefined;
      if (res && typeof res === 'object' && 'version' in res) qc.setQueryData(qk.item(item.id), res);
      void qc.invalidateQueries({ queryKey: qk.items });
      return res;
    },
    [qc, item.id, latest],
  );

  const fail = useCallback(
    (e: unknown) => {
      if (e instanceof ApiError && e.status === 409) void qc.invalidateQueries({ queryKey: qk.item(item.id) });
      toast.error(errorText(e));
    },
    [qc, item.id],
  );

  /** Saves now; the toast offers to put back `prev` (computed at undo time when a function). */
  const change = useCallback(
    async (what: string, next: Body, prev: Body | (() => Body), message = 'השינויים נשמרו') => {
      try {
        await send(next);
      } catch (e) {
        fail(e);
        return false;
      }
      toastUndo({
        message,
        description: what,
        undoneMessage: 'השינוי בוטל',
        undo: async () => {
          try {
            await send(typeof prev === 'function' ? prev() : prev);
          } catch (e) {
            if (e instanceof ApiError && e.status === 409) void qc.invalidateQueries({ queryKey: qk.item(item.id) });
            throw new Error(errorText(e, 'בדוק את החיבור ונסה שוב.'));
          }
        },
      });
      return true;
    },
    [send, fail, qc, item.id],
  );

  return useMemo(() => ({ latest, send, change, fail }), [latest, send, change, fail]);
}

export function usePublish(item: ItemFull) {
  const qc = useQueryClient();
  const call = (on: boolean) =>
    unwrap(
      on
        ? api.POST('/api/v1/items/{item_id}/publish', { params: { path: { item_id: item.id } } })
        : api.POST('/api/v1/items/{item_id}/unpublish', { params: { path: { item_id: item.id } } }),
    ).then(() => qc.invalidateQueries({ queryKey: qk.items }));
  return useMutation({
    mutationFn: call,
    onSuccess: (_d, on) =>
      toastUndo({
        message: on ? 'המוצר פורסם באתר' : 'המוצר הוסר מהאתר',
        undoneMessage: on ? 'הפרסום בוטל' : 'המוצר חזר לאתר',
        undo: () =>
          call(!on).catch((e: unknown) => {
            throw new Error(errorText(e, 'בדוק את החיבור ונסה שוב.'));
          }),
      }),
    onError: (e) => toast.error(errorText(e, 'הפעולה נכשלה.')),
  });
}
