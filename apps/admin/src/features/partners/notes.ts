import { useCallback, useEffect, useState } from 'react';

/**
 * Free-text notes on a customer or supplier (PRT-5). The API has no notes field on partners yet
 * (CustomerOut / SupplierOut in backend/openapi.snapshot.json), so notes live in this browser only,
 * under localStorage `pplus.partner-notes.v1`, and the UI says so. Move them to the API once it
 * has a place for them (docs/specs/backlog.md).
 */
export const NOTES_KEY = 'pplus.partner-notes.v1';
const EVENT = 'pplus:partner-notes';

export type PartnerNote = { id: string; text: string; at: string };
type Store = Record<string, PartnerNote[]>;

const keyOf = (kind: string, id: string) => `${kind}:${id}`;

function readStore(): Store {
  try {
    const v = JSON.parse(localStorage.getItem(NOTES_KEY) ?? '{}') as unknown;
    return v && typeof v === 'object' ? (v as Store) : {};
  } catch {
    return {};
  }
}

function writeStore(s: Store) {
  try {
    localStorage.setItem(NOTES_KEY, JSON.stringify(s));
  } catch {
    /* storage full or blocked: the note stays on screen until reload */
  }
  window.dispatchEvent(new Event(EVENT));
}

export const readNotes = (kind: string, id: string): PartnerNote[] => readStore()[keyOf(kind, id)] ?? [];

function update(kind: string, id: string, fn: (notes: PartnerNote[]) => PartnerNote[]) {
  const s = readStore();
  const next = fn(s[keyOf(kind, id)] ?? []);
  if (next.length) s[keyOf(kind, id)] = next;
  else delete s[keyOf(kind, id)];
  writeStore(s);
}

const newId = () =>
  typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `n-${Date.now()}-${Math.random().toString(36).slice(2)}`;

/** The notes of one partner, newest first, kept in sync across tabs. */
export function usePartnerNotes(kind: string, id: string | undefined) {
  const [notes, setNotes] = useState<PartnerNote[]>(() => (id ? readNotes(kind, id) : []));
  useEffect(() => {
    if (!id) return;
    const sync = () => setNotes(readNotes(kind, id));
    sync();
    const onStorage = (e: StorageEvent) => e.key === NOTES_KEY && sync();
    window.addEventListener(EVENT, sync);
    window.addEventListener('storage', onStorage);
    return () => {
      window.removeEventListener(EVENT, sync);
      window.removeEventListener('storage', onStorage);
    };
  }, [kind, id]);

  const add = useCallback(
    (text: string): PartnerNote | null => {
      const t = text.trim();
      if (!id || !t) return null;
      const note = { id: newId(), text: t, at: new Date().toISOString() };
      update(kind, id, (n) => [note, ...n]);
      return note;
    },
    [kind, id],
  );
  const remove = useCallback((noteId: string) => id && update(kind, id, (n) => n.filter((x) => x.id !== noteId)), [kind, id]);
  const restore = useCallback(
    (note: PartnerNote) =>
      id && update(kind, id, (n) => [...n.filter((x) => x.id !== note.id), note].sort((a, b) => b.at.localeCompare(a.at))),
    [kind, id],
  );
  return { notes, add, remove, restore };
}
