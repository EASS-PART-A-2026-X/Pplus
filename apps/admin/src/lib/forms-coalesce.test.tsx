import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useAutosave } from './forms';

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
});
afterEach(() => {
  vi.useRealTimers();
});

describe('useAutosave coalesceMs', () => {
  it('holds edits made during a save for coalesceMs after it, then sends them together', async () => {
    const saved: number[] = [];
    let release: () => void = () => {};
    const save = vi.fn(async (v: number) => {
      saved.push(v);
      if (v === 1) await new Promise<void>((r) => (release = r));
    });
    const { rerender } = renderHook(({ v }) => useAutosave({ value: v, save, coalesceMs: 50 }), { initialProps: { v: 0 } });
    rerender({ v: 1 });
    await act(async () => void (await vi.advanceTimersByTimeAsync(60)));
    expect(saved).toEqual([1]);
    rerender({ v: 2 });
    rerender({ v: 3 });
    await act(async () => {
      release();
      await vi.advanceTimersByTimeAsync(10);
    });
    expect(saved).toEqual([1]);
    await act(async () => void (await vi.advanceTimersByTimeAsync(100)));
    expect(saved).toEqual([1, 3]);
  });
});
