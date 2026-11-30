import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useDesktop, useMedia, useWide } from './use-media';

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
