import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useDensity, useDesktop, useMedia, useWide } from './use-media';

type Listener = () => void;
let matches: Record<string, boolean>;
let listeners: Map<string, Set<Listener>>;

beforeEach(() => {
  matches = {};
  listeners = new Map();
  window.matchMedia = vi.fn((query: string) => ({
    get matches() {
      return matches[query] ?? false;
    },
    media: query,
    addEventListener: (_: string, l: Listener) => {
      if (!listeners.has(query)) listeners.set(query, new Set());
      listeners.get(query)!.add(l);
    },
    removeEventListener: (_: string, l: Listener) => listeners.get(query)?.delete(l),
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
    onchange: null,
  })) as unknown as typeof window.matchMedia;
  localStorage.clear();
  delete document.documentElement.dataset.density;
});

afterEach(() => {
  vi.restoreAllMocks();
});

function setMatch(query: string, value: boolean) {
  matches[query] = value;
  listeners.get(query)?.forEach((l) => l());
}

describe('useMedia', () => {
  it('reports whether the query matches now', () => {
    matches['(min-width: 800px)'] = true;
    const { result } = renderHook(() => useMedia('(min-width: 800px)'));
    expect(result.current).toBe(true);
  });
  it('follows changes of the query', () => {
    const { result } = renderHook(() => useMedia('(min-width: 800px)'));
    expect(result.current).toBe(false);
    act(() => setMatch('(min-width: 800px)', true));
    expect(result.current).toBe(true);
    act(() => setMatch('(min-width: 800px)', false));
    expect(result.current).toBe(false);
  });
  it('removes its listener on unmount', () => {
    const { unmount } = renderHook(() => useMedia('(q)'));
    expect(listeners.get('(q)')!.size).toBe(1);
    unmount();
    expect(listeners.get('(q)')!.size).toBe(0);
  });
});

describe('breakpoint hooks', () => {
  it('useDesktop tracks 1280px and useWide tracks 1536px', () => {
    matches['(min-width: 1280px)'] = true;
    const desktop = renderHook(() => useDesktop());
    const wide = renderHook(() => useWide());
    expect(desktop.result.current).toBe(true);
    expect(wide.result.current).toBe(false);
    act(() => setMatch('(min-width: 1536px)', true));
    expect(wide.result.current).toBe(true);
  });
});

describe('useDensity', () => {
  it('defaults to comfortable and writes data-density', () => {
    const { result } = renderHook(() => useDensity());
    expect(result.current[0]).toBe('comfortable');
    expect(document.documentElement.dataset.density).toBe('comfortable');
  });
  it('restores a saved compact choice and persists changes', () => {
    localStorage.setItem('pplus.density', 'compact');
    const { result } = renderHook(() => useDensity());
    expect(result.current[0]).toBe('compact');
    act(() => result.current[1]('comfortable'));
    expect(localStorage.getItem('pplus.density')).toBe('comfortable');
    expect(document.documentElement.dataset.density).toBe('comfortable');
  });
  it('treats unknown saved values as comfortable', () => {
    localStorage.setItem('pplus.density', 'huge');
    const { result } = renderHook(() => useDensity());
    expect(result.current[0]).toBe('comfortable');
  });
  it('still works when storage throws', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    const { result } = renderHook(() => useDensity());
    expect(result.current[0]).toBe('comfortable');
    expect(() => act(() => result.current[1]('compact'))).not.toThrow();
  });
});
