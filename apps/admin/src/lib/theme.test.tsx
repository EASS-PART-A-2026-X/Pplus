import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/*
 * theme.ts applies the theme as a side effect on import, so every test imports a fresh module
 * after setting up matchMedia and localStorage.
 */

type Listener = (e: { matches: boolean }) => void;

function installMatchMedia(initialDark: boolean) {
  const listeners = new Set<Listener>();
  const state = { dark: initialDark };
  const mm = vi.fn((query: string) => ({
    get matches() {
      return query.includes('dark') ? state.dark : false;
    },
    media: query,
    addEventListener: (_: string, l: Listener) => listeners.add(l),
    removeEventListener: (_: string, l: Listener) => listeners.delete(l),
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
    onchange: null,
  }));
  vi.stubGlobal('matchMedia', mm);
  window.matchMedia = mm as unknown as typeof window.matchMedia;
  return {
    setDark(v: boolean) {
      state.dark = v;
      listeners.forEach((l) => l({ matches: v }));
    },
  };
}

async function load(initialDark = false) {
  vi.resetModules();
  const media = installMatchMedia(initialDark);
  const mod = await import('./theme');
  return { ...mod, media };
}

beforeEach(() => {
  localStorage.clear();
  delete document.documentElement.dataset.theme;
  document.documentElement.style.colorScheme = '';
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('readThemePref', () => {
  it('reads light or dark and treats anything else (or no storage) as system', async () => {
    const { readThemePref } = await load();
    expect(readThemePref()).toBe('system');
    localStorage.setItem('pplus.theme.v1', 'light');
    expect(readThemePref()).toBe('light');
    localStorage.setItem('pplus.theme.v1', 'dark');
    expect(readThemePref()).toBe('dark');
    localStorage.setItem('pplus.theme.v1', 'purple');
    expect(readThemePref()).toBe('system');
  });
  it('falls back to system when storage throws', async () => {
    const { readThemePref } = await load();
    const spy = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    expect(readThemePref()).toBe('system');
    spy.mockRestore();
  });
});

describe('resolveTheme', () => {
  it('a fixed preference wins; system follows the OS', async () => {
    const { resolveTheme } = await load(true);
    expect(resolveTheme('light')).toBe('light');
    expect(resolveTheme('dark')).toBe('dark');
    expect(resolveTheme('system')).toBe('dark');
  });
  it('system resolves to light when matchMedia is missing', async () => {
    const { resolveTheme } = await load(false);
    const original = window.matchMedia;
    // @ts-expect-error simulating an environment without matchMedia
    window.matchMedia = undefined;
    expect(resolveTheme('system')).toBe('light');
    window.matchMedia = original;
  });
});

describe('apply on import', () => {
  it('writes the resolved theme to <html> and color-scheme', async () => {
    await load(true);
    expect(document.documentElement.dataset.theme).toBe('dark');
    expect(document.documentElement.style.colorScheme).toBe('dark');
  });
  it('follows the OS when the system preference changes', async () => {
    const { media } = await load(false);
    expect(document.documentElement.dataset.theme).toBe('light');
    act(() => media.setDark(true));
    expect(document.documentElement.dataset.theme).toBe('dark');
  });
  it('reacts to a storage event from another tab', async () => {
    await load(false);
    localStorage.setItem('pplus.theme.v1', 'dark');
    window.dispatchEvent(new StorageEvent('storage', { key: 'pplus.theme.v1' }));
    expect(document.documentElement.dataset.theme).toBe('dark');
  });
  it('ignores storage events for other keys', async () => {
    await load(false);
    document.documentElement.dataset.theme = 'light';
    localStorage.setItem('pplus.theme.v1', 'dark');
    window.dispatchEvent(new StorageEvent('storage', { key: 'other' }));
    expect(document.documentElement.dataset.theme).toBe('light');
  });
});

describe('setThemePref and getTheme', () => {
  it('stores a fixed choice, applies it and announces the change', async () => {
    const mod = await load(false);
    const onChange = vi.fn();
    const off = mod.onThemeChange(onChange);
    mod.setThemePref('dark');
    expect(localStorage.getItem('pplus.theme.v1')).toBe('dark');
    expect(mod.getTheme()).toBe('dark');
    expect(onChange).toHaveBeenCalledWith('dark');
    off();
    mod.setThemePref('light');
    expect(onChange).toHaveBeenCalledTimes(1);
  });
  it('choosing system removes the stored value', async () => {
    const mod = await load(true);
    mod.setThemePref('light');
    mod.setThemePref('system');
    expect(localStorage.getItem('pplus.theme.v1')).toBeNull();
    expect(mod.getTheme()).toBe('dark');
  });
  it('does not announce a theme change when the resolved theme stays the same', async () => {
    const mod = await load(false);
    const onChange = vi.fn();
    const off = mod.onThemeChange(onChange);
    mod.setThemePref('light');
    expect(onChange).not.toHaveBeenCalled();
    off();
  });
  it('still applies when storage is blocked', async () => {
    const mod = await load(false);
    const set = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('quota');
    });
    const remove = vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    expect(() => mod.setThemePref('dark')).not.toThrow();
    expect(mod.getTheme()).toBe('dark');
    expect(() => mod.setThemePref('system')).not.toThrow();
    set.mockRestore();
    remove.mockRestore();
  });
  it('announces a preference change to same-tab subscribers', async () => {
    const mod = await load(false);
    const { result } = renderHook(() => mod.useTheme());
    expect(result.current.pref).toBe('system');
    act(() => mod.setThemePref('dark'));
    expect(result.current.pref).toBe('dark');
    expect(result.current.theme).toBe('dark');
  });
});

describe('getTheme without a document', () => {
  it('reads the data-theme attribute only', async () => {
    const mod = await load(false);
    document.documentElement.dataset.theme = 'dark';
    expect(mod.getTheme()).toBe('dark');
    document.documentElement.dataset.theme = 'anything';
    expect(mod.getTheme()).toBe('light');
  });
});

describe('useTheme', () => {
  it('returns the stored preference, the resolved theme and a setter', async () => {
    const mod = await load(false);
    localStorage.setItem('pplus.theme.v1', 'light');
    const { result } = renderHook(() => mod.useTheme());
    expect(result.current).toMatchObject({ pref: 'light', theme: 'light' });
    act(() => result.current.setPref('dark'));
    expect(result.current.theme).toBe('dark');
  });
});
