import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect } from 'react';
import { toast } from 'sonner';
import { api, ApiError, unwrap } from '@/api/client';

/**
 * Free-text notes on a customer or supplier (PRT-5), stored by the API since phase B1
 * (`/customers|suppliers/{id}/notes`, backlog D2). Notes this browser kept before that, under
 * localStorage `pplus.partner-notes.v1`, are sent to the API once, oldest first, and removed here.
 */
export const NOTES_KEY = 'pplus.partner-notes.v1';

export type PartnerNote = { id: string; text: string; at: string; author: string | null };
type Kind = 'customer' | 'supplier';
type NoteOut = { id: string; body: string; author_name: string | null; created_at: string };

const qkNotes = (kind: Kind, id: string) => ['partner-notes', kind, id] as const;

const toNote = (n: NoteOut): PartnerNote => ({ id: n.id, text: n.body, at: n.created_at, author: n.author_name });

async function listNotes(kind: Kind, id: string): Promise<PartnerNote[]> {
  const page =
    kind === 'customer'
      ? await unwrap(api.GET('/api/v1/customers/{customer_id}/notes', { params: { path: { customer_id: id }, query: { limit: 200 } } }))
      : await unwrap(api.GET('/api/v1/suppliers/{supplier_id}/notes', { params: { path: { supplier_id: id }, query: { limit: 200 } } }));
  return (page.items as NoteOut[]).map(toNote);
}

async function createNote(kind: Kind, id: string, body: string): Promise<PartnerNote> {
  const out =
    kind === 'customer'
      ? await unwrap(api.POST('/api/v1/customers/{customer_id}/notes', { params: { path: { customer_id: id } }, body: { body } }))
      : await unwrap(api.POST('/api/v1/suppliers/{supplier_id}/notes', { params: { path: { supplier_id: id } }, body: { body } }));
  return toNote(out as NoteOut);
}

async function deleteNote(kind: Kind, id: string, noteId: string): Promise<void> {
  if (kind === 'customer')
    await unwrap(api.DELETE('/api/v1/customers/{customer_id}/notes/{note_id}', { params: { path: { customer_id: id, note_id: noteId } } }));
  else await unwrap(api.DELETE('/api/v1/suppliers/{supplier_id}/notes/{note_id}', { params: { path: { supplier_id: id, note_id: noteId } } }));
}

/* ── one-time import of the notes this browser kept locally ─────────────── */

type LocalNote = { id: string; text: string; at: string };

function readLocal(): Record<string, LocalNote[]> {
  try {
    const v = JSON.parse(localStorage.getItem(NOTES_KEY) ?? '{}') as unknown;
    return v && typeof v === 'object' ? (v as Record<string, LocalNote[]>) : {};
  } catch {
    return {};
  }
}

function writeLocal(s: Record<string, LocalNote[]>) {
  try {
    if (Object.keys(s).length) localStorage.setItem(NOTES_KEY, JSON.stringify(s));
    else localStorage.removeItem(NOTES_KEY);
  } catch {
    /* blocked storage: the import is tried again next time */
  }
}

const importing = new Set<string>();

/** Sends this partner's local notes to the API (oldest first); each one leaves the browser once saved. */
async function importLocal(kind: Kind, id: string): Promise<number> {
  const key = `${kind}:${id}`;
  if (importing.has(key)) return 0;
  const local = readLocal()[key];
  if (!local?.length) return 0;
  importing.add(key);
  let sent = 0;
  try {
    for (const n of [...local].sort((a, b) => a.at.localeCompare(b.at))) {
      if (n.text?.trim()) {
        await createNote(kind, id, n.text.trim());
        sent += 1;
      }
      const s = readLocal();
      s[key] = (s[key] ?? []).filter((x) => x.id !== n.id);
      if (!s[key]!.length) delete s[key];
      writeLocal(s);
    }
  } finally {
    importing.delete(key);
  }
  return sent;
}

/** The notes of one partner, newest first. */
export function usePartnerNotes(kind: Kind, id: string | undefined) {
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: qkNotes(kind, id ?? ''),
    enabled: Boolean(id),
    queryFn: () => listNotes(kind, id!),
  });
  const refresh = useCallback(async () => {
    if (!id) return;
    // Invalidating does not restart a first load that is still running, and its answer may be from before
    // the write: drop it first, so the list is always read again.
    await qc.cancelQueries({ queryKey: qkNotes(kind, id) });
    await qc.invalidateQueries({ queryKey: qkNotes(kind, id) });
  }, [qc, kind, id]);

  useEffect(() => {
    if (!id) return;
    importLocal(kind, id)
      .then((n) => {
        if (!n) return;
        void refresh();
        toast.success(n === 1 ? 'הערה אחת שנשמרה בדפדפן הועברה לשרת' : `${n} הערות שנשמרו בדפדפן הועברו לשרת`);
      })
      .catch(() => {
        /* offline or refused: the local notes stay and the import is tried on the next visit */
      });
  }, [kind, id, refresh]);

  const addM = useMutation({ mutationFn: (text: string) => createNote(kind, id!, text) });
  const add = useCallback(
    async (text: string): Promise<PartnerNote | null> => {
      const t = text.trim();
      if (!id || !t) return null;
      try {
        const note = await addM.mutateAsync(t);
        await refresh();
        return note;
      } catch (e) {
        toast.error(e instanceof ApiError ? e.userMessage : 'ההערה לא נשמרה. בדוק את החיבור ונסה שוב.');
        return null;
      }
    },
    [id, addM, refresh],
  );
  const remove = useCallback(
    async (noteId: string): Promise<boolean> => {
      if (!id) return false;
      try {
        await deleteNote(kind, id, noteId);
        return true;
      } catch (e) {
        toast.error(e instanceof ApiError ? e.userMessage : 'מחיקת ההערה נכשלה.');
        return false;
      } finally {
        await refresh();
      }
    },
    [kind, id, refresh],
  );
  /** Undo of a delete: the note is written again (a new id; its time becomes now). */
  const restore = useCallback(
    async (note: PartnerNote) => {
      if (!id) return;
      await createNote(kind, id, note.text);
      await refresh();
    },
    [kind, id, refresh],
  );
  return { notes: q.data ?? [], loading: q.isLoading, error: q.error, add, remove, restore, adding: addM.isPending };
}
