import { useCallback, useEffect, useRef, useState } from 'react';
import { useBlocker } from 'react-router';

/* ── Autosave (G-4) ───────────────────────────────────────────────────── */

export type AutosaveStatus = 'idle' | 'saving' | 'saved' | 'error';

export type AutosaveOptions<T> = {
  /** The current form value. Compared by JSON unless `isEqual` is given. */
  value: T;
  /** Saves one value. Send `version` and a fresh Idempotency-Key per call (the API client does the key). */
  save: (value: T) => Promise<unknown>;
  /** Pause after the last change. Default 1.5 s. */
  delay?: number;
  /** Off while the form cannot be saved (posted document, missing required field). */
  enabled?: boolean;
  isEqual?: (a: T, b: T) => boolean;
  /**
   * Burst mode (the warehouse map's drafts): edits made while a save runs wait this long after it
   * finishes, then go out together in one save. Also the pause before the first save unless `delay`
   * is given. Unset: the follow-up save starts at once.
   */
  coalesceMs?: number;
};

export type Autosave<T = never> = {
  status: AutosaveStatus;
  /** When the last save succeeded. */
  savedAt: Date | null;
  error: unknown;
  /** The value differs from the last saved one (a save is due, running, or failed). */
  dirty: boolean;
  /** Saves now if dirty (Ctrl+S, before posting, before leaving). Resolves false if the save failed. */
  flush: () => Promise<boolean>;
  /** After an error: try again with the latest value. Never automatic — a retry is the person's call. */
  retry: () => Promise<boolean>;
  /** Treat `v` as saved (the server sent a fresh copy, e.g. after `409 version.conflict`). */
  reset: (v: T) => void;
};

const jsonEqual = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/**
 * Saves a draft by itself after a pause. The value on mount counts as saved. One save runs at a
 * time; edits made during it are saved right after. A failure stops autosaving until `retry()`
 * (or the next edit), and the status says so.
 *
 *   const auto = useAutosave({ value: draft, save: (d) => patchDraft(d), enabled: editable });
 *   useHotkeys({ 'mod+s': () => auto.flush() });
 *   <AutosaveStatusText auto={auto} />
 */
export function useAutosave<T>(opts: AutosaveOptions<T>): Autosave<T> {
  const { value, coalesceMs, enabled = true } = opts;
  const delay = opts.delay ?? coalesceMs ?? 1500;
  const coalesceRef = useRef(coalesceMs);
  coalesceRef.current = coalesceMs;
  const eq = opts.isEqual ?? jsonEqual;
  const saveRef = useRef(opts.save);
  saveRef.current = opts.save;
  const eqRef = useRef(eq);
  eqRef.current = eq;

  const saved = useRef<T>(value);
  const latest = useRef<T>(value);
  latest.current = value;
  const inflight = useRef<Promise<boolean> | null>(null);
  const [status, setStatus] = useState<AutosaveStatus>('idle');
  const [savedAt, setSavedAt] = useState<Date | null>(null);
  const [error, setError] = useState<unknown>(null);
  const failed = useRef(false);

  const run = useCallback(async (): Promise<boolean> => {
    if (inflight.current) {
      await inflight.current;
      // Another save already covered the latest value?
      if (eqRef.current(latest.current, saved.current)) return !failed.current;
    }
    if (eqRef.current(latest.current, saved.current)) return true;
    const v = latest.current;
    setStatus('saving');
    const p = (async () => {
      try {
        await saveRef.current(v);
        saved.current = v;
        failed.current = false;
        setError(null);
        setSavedAt(new Date());
        setStatus('saved');
        return true;
      } catch (e) {
        failed.current = true;
        setError(e);
        setStatus('error');
        return false;
      } finally {
        inflight.current = null;
      }
    })();
    inflight.current = p;
    const ok = await p;
    // Edits made while saving go next (unless this one failed).
    if (ok && !eqRef.current(latest.current, saved.current)) {
      if (coalesceRef.current === undefined) return run();
      // Burst mode: let further edits join this follow-up save.
      setTimeout(() => void run(), coalesceRef.current);
    }
    return ok;
  }, []);

  const dirty = !eq(value, saved.current);
  const sig = JSON.stringify(value);
  useEffect(() => {
    if (!enabled || !dirty) return;
    // A fresh edit after a failure tries again; the failure itself does not loop.
    const t = setTimeout(() => void run(), delay);
    return () => clearTimeout(t);
  }, [sig, enabled, dirty, delay, run]);

  return {
    status,
    savedAt,
    error,
    dirty,
    flush: run,
    retry: run,
    reset: useCallback((v: T) => {
      saved.current = v;
      latest.current = v;
      failed.current = false;
      setError(null);
      setStatus('idle');
    }, []),
  };
}

/**
 * The status line of the actions bar: "נשמר · לפני רגע" / "שומר…" / "לא נשמר — נסה שוב".
 * `pending` (dirty, not yet saving) reads as "שינויים יישמרו אוטומטית".
 */
export function autosaveText(status: AutosaveStatus, savedAt: Date | null, dirty = false, now: Date = new Date()): string {
  if (status === 'saving') return 'שומר…';
  if (status === 'error') return 'לא נשמר — נסה שוב';
  if (dirty) return 'שינויים יישמרו אוטומטית';
  if (!savedAt) return '';
  const s = Math.max(0, (now.getTime() - savedAt.getTime()) / 1000);
  if (s < 60) return 'נשמר · לפני רגע';
  if (s < 3600) {
    const m = Math.round(s / 60);
    return m === 1 ? 'נשמר · לפני דקה' : m === 2 ? 'נשמר · לפני שתי דקות' : `נשמר · לפני ${m} דקות`;
  }
  const t = new Intl.DateTimeFormat('he-IL', { timeZone: 'Asia/Jerusalem', hour: '2-digit', minute: '2-digit', hour12: false });
  return `נשמר · ${t.format(savedAt)}`;
}

/* ── Hotkeys (G-4, G-6) ───────────────────────────────────────────────── */

export type KeyEventLike = Pick<KeyboardEvent, 'key' | 'code' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'>;

/**
 * Does the event match a combo like `mod+s`, `mod+enter`, `shift+mod+z`, `escape`, `?`, `n`?
 * `mod` is Ctrl, or ⌘ on a Mac. Letters match by physical key too, so Ctrl+S works on a Hebrew
 * layout (where the key reports "ד").
 */
export function matchHotkey(combo: string, e: KeyEventLike): boolean {
  const parts = combo.toLowerCase().split('+').map((p) => p.trim());
  const key = parts.pop() ?? '';
  const want = { mod: false, ctrl: false, meta: false, alt: false, shift: false };
  for (const p of parts) if (p in want) want[p as keyof typeof want] = true;
  const mod = e.ctrlKey || e.metaKey;
  if (want.mod ? !mod : !want.ctrl && !want.meta && mod) return false;
  if (want.ctrl && !e.ctrlKey) return false;
  if (want.meta && !e.metaKey) return false;
  if (want.alt !== e.altKey) return false;
  // Shift is implied by symbols like "?"; only enforce it for letters, digits and named keys.
  const named: Record<string, string[]> = {
    enter: ['Enter'],
    escape: ['Escape'],
    esc: ['Escape'],
    space: [' '],
    delete: ['Delete'],
    backspace: ['Backspace'],
    up: ['ArrowUp'],
    down: ['ArrowDown'],
    left: ['ArrowLeft'],
    right: ['ArrowRight'],
  };
  if (named[key]) return named[key]!.includes(e.key) && want.shift === e.shiftKey;
  if (/^[a-z]$/.test(key)) return (e.key.toLowerCase() === key || e.code === `Key${key.toUpperCase()}`) && want.shift === e.shiftKey;
  if (/^[0-9]$/.test(key)) return (e.key === key || e.code === `Digit${key}`) && want.shift === e.shiftKey;
  return e.key.toLowerCase() === key;
}

/** True when keys typed here are text (inputs, textareas, selects, contenteditable). */
export function isTypingTarget(t: EventTarget | null): boolean {
  const el = t as HTMLElement | null;
  if (!el || typeof el.closest !== 'function') return false;
  return Boolean(
    el.closest('input:not([type=checkbox]):not([type=radio]):not([type=button]):not([type=submit]), textarea, select, [contenteditable=""], [contenteditable="true"]'),
  );
}

export type HotkeyMap = Record<string, (e: KeyboardEvent) => void>;

/**
 * Window-level shortcuts. Combos with Ctrl/⌘ and Escape also fire inside inputs (Ctrl+S while
 * typing is the point); plain keys do not. Ignored while an IME is composing and when someone
 * else already handled the event. A matched key's default is prevented (no browser "Save page").
 *
 *   useHotkeys({ 'mod+s': save, 'mod+enter': post, escape: close }, { enabled: editable });
 */
export function useHotkeys(map: HotkeyMap, opts: { enabled?: boolean; inInputs?: boolean } = {}) {
  const { enabled = true, inInputs } = opts;
  const ref = useRef(map);
  ref.current = map;
  useEffect(() => {
    if (!enabled) return;
    const on = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229 || e.defaultPrevented) return;
      for (const [combo, fn] of Object.entries(ref.current)) {
        if (!matchHotkey(combo, e)) continue;
        const strong = /(^|\+)(mod|ctrl|meta)\+/.test(combo.toLowerCase()) || /^(escape|esc)$/i.test(combo);
        if (isTypingTarget(e.target) && !(inInputs ?? strong)) continue;
        e.preventDefault();
        fn(e);
        return;
      }
    };
    window.addEventListener('keydown', on);
    return () => window.removeEventListener('keydown', on);
  }, [enabled, inInputs]);
}

/* ── Leaving with unsaved changes (G-4) ──────────────────────────────── */

export type UnsavedGuard = {
  /** A navigation inside the app is waiting for an answer. */
  blocked: boolean;
  /** Leave anyway. */
  proceed: () => void;
  /** Stay on the page. */
  stay: () => void;
};

/**
 * Stops leaving a page with unsaved changes: in-app navigation to another path waits for
 * `proceed()` / `stay()` (render `<UnsavedChangesDialog guard={g} />`), and closing or reloading
 * the tab gets the browser's own prompt. Search-param changes on the same page pass freely.
 * One guard per screen — React Router allows a single blocker at a time.
 *
 *   const g = useUnsavedGuard(auto.dirty);
 */
export function useUnsavedGuard(when: boolean): UnsavedGuard {
  const blocker = useBlocker(
    useCallback(
      ({ currentLocation, nextLocation }: { currentLocation: { pathname: string }; nextLocation: { pathname: string } }) =>
        when && currentLocation.pathname !== nextLocation.pathname,
      [when],
    ),
  );

  useEffect(() => {
    if (!when) return;
    const h = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', h);
    return () => window.removeEventListener('beforeunload', h);
  }, [when]);

  // Changes saved while the question was open: let the navigation through.
  useEffect(() => {
    if (blocker.state === 'blocked' && !when) blocker.proceed();
  }, [blocker, when]);

  return {
    blocked: blocker.state === 'blocked',
    proceed: () => blocker.state === 'blocked' && blocker.proceed(),
    stay: () => blocker.state === 'blocked' && blocker.reset(),
  };
}
