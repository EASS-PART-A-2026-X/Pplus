import { useSyncExternalStore } from 'react';

/**
 * Per-device motion preferences. Stored in localStorage; the scene and the settings
 * switch read it through useForkliftAnimation, so a change reaches every subscriber
 * without a reload. Storage is a per-device convenience: when it refuses a write the
 * value is kept for this session only.
 */

const FORKLIFT_KEY = 'pplus.motion.forklift.v1';

const listeners = new Set<() => void>();
/** Set only when storage refused the write, so the choice still holds for this session. */
let sessionOverride: boolean | null = null;

function reducedMotion(): boolean {
  try {
    return typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  } catch {
    return false;
  }
}

function readStored(): boolean | null {
  try {
    const v = localStorage.getItem(FORKLIFT_KEY);
    return v === 'on' ? true : v === 'off' ? false : null;
  } catch {
    return null;
  }
}

/** Stored choice, else this session's fallback, else on unless the user prefers reduced motion. */
export function getForkliftAnimation(): boolean {
  return readStored() ?? sessionOverride ?? !reducedMotion();
}

export function setForkliftAnimation(on: boolean): void {
  try {
    localStorage.setItem(FORKLIFT_KEY, on ? 'on' : 'off');
    sessionOverride = null;
  } catch {
    sessionOverride = on;
  }
  listeners.forEach((l) => l());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useForkliftAnimation(): [boolean, (on: boolean) => void] {
  const on = useSyncExternalStore(subscribe, getForkliftAnimation);
  return [on, setForkliftAnimation];
}
