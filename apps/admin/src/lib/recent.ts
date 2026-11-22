import { useSyncExternalStore } from 'react';

/** The last pages a person opened on this device (PAL-2, NF-1). Paths only; labels are resolved when shown. */
export type Recent = { path: string; at: number };

export const RECENT_KEY = 'pplus.recent.v1';
const MAX = 8;
const EVENT = 'pplus:recent';

function parse(raw: string | null): Recent[] {
  try {
    const v: unknown = JSON.parse(raw ?? '[]');
    return Array.isArray(v)
      ? v.filter((r): r is Recent => !!r && typeof r.path === 'string' && typeof r.at === 'number').slice(0, MAX)
      : [];
  } catch {
    return [];
  }
}

export function readRecent(): Recent[] {
  try {
    return parse(localStorage.getItem(RECENT_KEY));
  } catch {
    return [];
  }
}

function write(list: Recent[]) {
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify(list.slice(0, MAX)));
  } catch {
    /* per-device convenience only */
  }
  window.dispatchEvent(new Event(EVENT));
}

/** Pure: put `path` first, drop its older entry, keep at most MAX. */
export function withRecent(list: Recent[], path: string, at: number): Recent[] {
  return [{ path, at }, ...list.filter((r) => r.path !== path)].slice(0, MAX);
}

export function pushRecent(path: string) {
  if (!path || path === '/') return;
  const list = readRecent();
  if (list[0]?.path === path) return;
  write(withRecent(list, path, Date.now()));
}

export function forgetRecent(path: string) {
  const list = readRecent();
  if (list.some((r) => r.path === path)) write(list.filter((r) => r.path !== path));
}

let cache: { raw: string | null; list: Recent[] } = { raw: null, list: [] };
function snapshot(): Recent[] {
  let raw: string | null = null;
  try {
    raw = localStorage.getItem(RECENT_KEY);
  } catch {
    /* ignore */
  }
  if (raw !== cache.raw) cache = { raw, list: parse(raw) };
  return cache.list;
}
function subscribe(cb: () => void) {
  window.addEventListener(EVENT, cb);
  window.addEventListener('storage', cb);
  return () => {
    window.removeEventListener(EVENT, cb);
    window.removeEventListener('storage', cb);
  };
}

export function useRecent(): Recent[] {
  return useSyncExternalStore(subscribe, snapshot, () => cache.list);
}
