import { useSyncExternalStore } from 'react';

/**
 * Colour theme (G-9). The person picks light, dark or "follow the system"; the resolved theme is
 * written to `<html data-theme>` (the CSS tokens in index.css switch on it) and `color-scheme`.
 *
 * Other code reads it without React through `getTheme()` / `onThemeChange()` — e.g. the 3D
 * warehouse scene, which paints its own floor and lights — or with `useTheme()` in components.
 * A change fires the `pplus:theme` window event with `{ detail: { theme } }`.
 */
export type ThemePref = 'light' | 'dark' | 'system';
export type Theme = 'light' | 'dark';

export const THEME_KEY = 'pplus.theme.v1';
const EVENT = 'pplus:theme';

const media = () =>
  typeof window !== 'undefined' && window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;

/*
 * A choice that could not be written to storage (blocked or full) still applies to this tab:
 * it is kept here until a write succeeds. Without it the choice would silently do nothing.
 */
let unsavedPref: ThemePref | null = null;

export function readThemePref(): ThemePref {
  if (unsavedPref) return unsavedPref;
  try {
    const v = localStorage.getItem(THEME_KEY);
    return v === 'light' || v === 'dark' ? v : 'system';
  } catch {
    return 'system';
  }
}

export function resolveTheme(pref: ThemePref): Theme {
  if (pref !== 'system') return pref;
  return media()?.matches ? 'dark' : 'light';
}

/** The theme on screen now. */
export function getTheme(): Theme {
  if (typeof document === 'undefined') return 'light';
  return document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light';
}

function apply() {
  if (typeof document === 'undefined') return;
  const theme = resolveTheme(readThemePref());
  const root = document.documentElement;
  const changed = root.dataset.theme !== theme;
  root.dataset.theme = theme;
  root.style.colorScheme = theme;
  if (changed) window.dispatchEvent(new CustomEvent(EVENT, { detail: { theme } }));
}

export function setThemePref(pref: ThemePref) {
  try {
    if (pref === 'system') localStorage.removeItem(THEME_KEY);
    else localStorage.setItem(THEME_KEY, pref);
    unsavedPref = null;
  } catch {
    unsavedPref = pref;
  }
  apply();
  // Same-tab subscribers that care about the preference (not only the resolved theme).
  window.dispatchEvent(new CustomEvent(`${EVENT}-pref`));
}

/** Calls `cb` whenever the resolved theme changes. Returns the unsubscribe function. */
export function onThemeChange(cb: (theme: Theme) => void): () => void {
  const h = () => cb(getTheme());
  window.addEventListener(EVENT, h);
  return () => window.removeEventListener(EVENT, h);
}

// Applied as soon as the module loads (before the first render), and kept in sync with the OS and other tabs.
if (typeof window !== 'undefined') {
  apply();
  media()?.addEventListener?.('change', apply);
  window.addEventListener('storage', (e) => e.key === THEME_KEY && apply());
}

function subscribe(cb: () => void) {
  window.addEventListener(EVENT, cb);
  window.addEventListener(`${EVENT}-pref`, cb);
  window.addEventListener('storage', cb);
  return () => {
    window.removeEventListener(EVENT, cb);
    window.removeEventListener(`${EVENT}-pref`, cb);
    window.removeEventListener('storage', cb);
  };
}

const snapshot = () => `${readThemePref()}|${getTheme()}`;

export function useTheme() {
  const snap = useSyncExternalStore(subscribe, snapshot, () => 'system|light');
  const [pref, theme] = snap.split('|') as [ThemePref, Theme];
  return { pref, theme, setPref: setThemePref };
}
