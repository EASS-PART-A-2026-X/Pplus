/* Previous / next item on the item page (ITEM-5): the ordered ids of the list the person came from.
   A list page calls `rememberItemList` when it opens an item (or passes the same shape in router
   state as `{ itemList }`); the item page reads it and hides the arrows when the item isn't in it. */

const KEY = 'pplus.items.nav.v1';

export type ItemNavList = {
  /** Item ids in the order the list showed them (after its filters and sort). */
  ids: string[];
  /** The list's URL with its filters, so "back" returns to the same view. */
  from?: string;
};

export function isItemNavList(v: unknown): v is ItemNavList {
  return (
    !!v &&
    typeof v === 'object' &&
    Array.isArray((v as ItemNavList).ids) &&
    (v as ItemNavList).ids.every((x) => typeof x === 'string') &&
    ((v as ItemNavList).from == null || typeof (v as ItemNavList).from === 'string')
  );
}

/** Saves the list for this tab (sessionStorage: per tab, survives reloads, gone with the tab). */
export function rememberItemList(ids: string[], from?: string) {
  try {
    sessionStorage.setItem(KEY, JSON.stringify({ ids, from } satisfies ItemNavList));
  } catch {
    /* navigation aid only */
  }
}

export function readItemList(): ItemNavList | null {
  try {
    const raw = sessionStorage.getItem(KEY);
    const v: unknown = raw ? JSON.parse(raw) : null;
    return isItemNavList(v) ? { ids: v.ids, from: v.from ?? undefined } : null;
  } catch {
    return null;
  }
}

export type ItemNeighbours = { prev: string | null; next: string | null; index: number; total: number };

/** Where `id` sits in the list; null when it isn't there (arrows hidden). */
export function itemNeighbours(list: ItemNavList | null, id: string): ItemNeighbours | null {
  if (!list) return null;
  const index = list.ids.indexOf(id);
  if (index < 0 || list.ids.length < 2) return null;
  return {
    prev: index > 0 ? list.ids[index - 1]! : null,
    next: index < list.ids.length - 1 ? list.ids[index + 1]! : null,
    index,
    total: list.ids.length,
  };
}
