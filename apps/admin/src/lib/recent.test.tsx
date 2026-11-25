import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { forgetRecent, pushRecent, readRecent, RECENT_KEY, useRecent, withRecent } from './recent';

beforeEach(() => {
  localStorage.clear();
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe('withRecent', () => {
  it('puts the path first, drops its older entry and keeps at most eight', () => {
    const list = [
      { path: '/a', at: 1 },
      { path: '/b', at: 2 },
    ];
    expect(withRecent(list, '/b', 9)).toEqual([
      { path: '/b', at: 9 },
      { path: '/a', at: 1 },
    ]);
    const many = Array.from({ length: 8 }, (_, i) => ({ path: `/p${i}`, at: i }));
    const out = withRecent(many, '/new', 99);
    expect(out).toHaveLength(8);
    expect(out[0]).toEqual({ path: '/new', at: 99 });
    expect(out.some((r) => r.path === '/p7')).toBe(false);
  });
});

describe('readRecent', () => {
  it('returns an empty list for missing, malformed or non-array storage', () => {
    expect(readRecent()).toEqual([]);
    localStorage.setItem(RECENT_KEY, '{not json');
    expect(readRecent()).toEqual([]);
    localStorage.setItem(RECENT_KEY, '{"a":1}');
    expect(readRecent()).toEqual([]);
  });
  it('drops entries with the wrong shape and caps the length', () => {
    const entries = [
      { path: '/ok', at: 1 },
      { path: 5, at: 1 },
      null,
      { path: '/x', at: 'nope' },
      ...Array.from({ length: 10 }, (_, i) => ({ path: `/n${i}`, at: i })),
    ];
    localStorage.setItem(RECENT_KEY, JSON.stringify(entries));
    const list = readRecent();
    expect(list[0]).toEqual({ path: '/ok', at: 1 });
    expect(list.length).toBeLessThanOrEqual(8);
    expect(list.every((r) => typeof r.path === 'string')).toBe(true);
  });
  it('returns an empty list when storage throws', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    expect(readRecent()).toEqual([]);
  });
});

describe('pushRecent and forgetRecent', () => {
  it('records a path and announces the change', () => {
    const onEvent = vi.fn();
    window.addEventListener('pplus:recent', onEvent);
    pushRecent('/items');
    expect(readRecent().map((r) => r.path)).toEqual(['/items']);
    expect(onEvent).toHaveBeenCalled();
    window.removeEventListener('pplus:recent', onEvent);
  });
  it('ignores the home path and an empty path', () => {
    pushRecent('/');
    pushRecent('');
    expect(readRecent()).toEqual([]);
  });
  it('does not record the same page twice in a row', () => {
    pushRecent('/items');
    const before = localStorage.getItem(RECENT_KEY);
    pushRecent('/items');
    expect(localStorage.getItem(RECENT_KEY)).toBe(before);
  });
  it('forgets a path only when it is present', () => {
    pushRecent('/a');
    pushRecent('/b');
    forgetRecent('/a');
    expect(readRecent().map((r) => r.path)).toEqual(['/b']);
    const spy = vi.spyOn(Storage.prototype, 'setItem');
    forgetRecent('/zzz');
    expect(spy).not.toHaveBeenCalled();
  });
  it('still works when storage cannot be written', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('quota');
    });
    expect(() => pushRecent('/a')).not.toThrow();
  });
});

describe('useRecent', () => {
  it('reflects the stored list and updates when a path is pushed', () => {
    pushRecent('/one');
    const { result } = renderHook(() => useRecent());
    expect(result.current.map((r) => r.path)).toEqual(['/one']);
    act(() => pushRecent('/two'));
    expect(result.current.map((r) => r.path)).toEqual(['/two', '/one']);
  });
  it('updates on a storage event from another tab', () => {
    const { result } = renderHook(() => useRecent());
    localStorage.setItem(RECENT_KEY, JSON.stringify([{ path: '/remote', at: 1 }]));
    act(() => {
      window.dispatchEvent(new StorageEvent('storage', { key: RECENT_KEY }));
    });
    expect(result.current.map((r) => r.path)).toEqual(['/remote']);
  });
});
