import { useSyncExternalStore } from 'react';
import { ALL_FLAGS, type FlagId } from './registry';

/*
 * Demo flag state, per browser. A module store (no provider), so any component, and any test that
 * renders a screen on its own, can read a flag: unset means OFF, which is the original app.
 */
export const FLAGS_KEY = 'pplus.demo-flags.v1';
const EVENT = 'pplus:demo-flags';

type State = Readonly<Record<string, boolean>>;

let memory: State | null = null;

function load(): State {
  if (memory) return memory;
  try {
    const raw = JSON.parse(localStorage.getItem(FLAGS_KEY) ?? '{}') as unknown;
    memory = raw && typeof raw === 'object' ? (raw as State) : {};
  } catch {
    memory = {};
  }
  return memory;
}

function save(next: State) {
  memory = next;
  try {
    if (Object.keys(next).length) localStorage.setItem(FLAGS_KEY, JSON.stringify(next));
    else localStorage.removeItem(FLAGS_KEY);
  } catch {
    /* private window: the switch still works for this visit */
  }
  window.dispatchEvent(new Event(EVENT));
}

export function getFlag(id: FlagId): boolean {
  return load()[id] === true;
}

export function setFlag(id: FlagId, on: boolean) {
  const { [id]: _drop, ...rest } = load();
  save(on ? { ...rest, [id]: true } : rest);
}

/** Every flag back to OFF: the app exactly as it was before the audit. */
export function resetFlags() {
  save({});
}

/** The selection as a JSON document (every known flag, on or off). */
export function exportConfig(): string {
  const state = load();
  const flags = Object.fromEntries(ALL_FLAGS.map((f) => [f.id, state[f.id] === true]));
  const shipping = ALL_FLAGS.filter((f) => state[f.id]).map((f) => ({ id: f.id, screen: f.screen, type: f.type, title: f.title }));
  return JSON.stringify({ version: 1, exportedAt: new Date().toISOString(), on: shipping, flags }, null, 2);
}

function subscribe(cb: () => void) {
  const onStorage = (e: StorageEvent) => {
    if (e.key !== FLAGS_KEY) return;
    memory = null;
    cb();
  };
  window.addEventListener(EVENT, cb);
  window.addEventListener('storage', onStorage);
  return () => {
    window.removeEventListener(EVENT, cb);
    window.removeEventListener('storage', onStorage);
  };
}

const EMPTY: State = {};

/** The whole state, for the drawer. */
export function useFlagState(): State {
  return useSyncExternalStore(subscribe, load, () => EMPTY);
}

/** One flag. OFF (false) is the original app. */
export function useFlag(id: FlagId): boolean {
  return useSyncExternalStore(subscribe, () => load()[id] === true, () => false);
}

/** Test helper: forget the cached state (after a test touches localStorage directly). */
export function __resetFlagCache() {
  memory = null;
}
