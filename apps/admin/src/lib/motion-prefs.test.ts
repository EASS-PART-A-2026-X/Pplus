import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getForkliftAnimation, setForkliftAnimation, useForkliftAnimation } from './motion-prefs';

const KEY = 'pplus.motion.forklift.v1';

function setReducedMotion(reduce: boolean) {
  window.matchMedia = vi.fn((query: string) => ({
    matches: reduce && query === '(prefers-reduced-motion: reduce)',
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
    onchange: null,
  })) as unknown as typeof window.matchMedia;
}

beforeEach(() => {
  localStorage.clear();
  setReducedMotion(false);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('forklift animation preference', () => {
  it('is on by default', () => {
    expect(getForkliftAnimation()).toBe(true);
  });

  it('is off by default when the user prefers reduced motion', () => {
    setReducedMotion(true);
    expect(getForkliftAnimation()).toBe(false);
  });

  it('a stored choice wins over the reduced-motion default', () => {
    setReducedMotion(true);
    setForkliftAnimation(true);
    expect(getForkliftAnimation()).toBe(true);
  });

  it('stores the choice per device under the versioned key', () => {
    setForkliftAnimation(false);
    expect(localStorage.getItem(KEY)).toBe('off');
    expect(getForkliftAnimation()).toBe(false);
  });

  it('falls back to the default when storage throws on read', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    expect(getForkliftAnimation()).toBe(true);
  });

  it('a second hook instance updates when another one sets the value', () => {
    const first = renderHook(() => useForkliftAnimation());
    const second = renderHook(() => useForkliftAnimation());
    expect(first.result.current[0]).toBe(true);

    act(() => second.result.current[1](false));

    expect(first.result.current[0]).toBe(false);
    expect(second.result.current[0]).toBe(false);
    expect(getForkliftAnimation()).toBe(false);
  });

  it('the setter from the hook persists the value', () => {
    const { result } = renderHook(() => useForkliftAnimation());
    act(() => result.current[1](false));
    expect(localStorage.getItem(KEY)).toBe('off');
  });

  it('still updates subscribers when storage refuses the write', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('quota');
    });
    const { result } = renderHook(() => useForkliftAnimation());
    act(() => result.current[1](false));
    expect(result.current[0]).toBe(false);
  });
});
