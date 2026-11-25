import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { isFocusMode, useFocusMode, useIsFocusMode } from './focus-mode';

afterEach(() => {
  delete document.body.dataset.focusMode;
});

describe('focus mode', () => {
  it('is off by default and turns on while a screen holds it', () => {
    expect(isFocusMode()).toBe(false);
    const { unmount } = renderHook(() => useFocusMode(true));
    expect(isFocusMode()).toBe(true);
    expect(document.body.dataset.focusMode).toBe('task');
    unmount();
    expect(isFocusMode()).toBe(false);
    expect(document.body.dataset.focusMode).toBeUndefined();
  });

  it('does nothing when inactive', () => {
    renderHook(() => useFocusMode(false));
    expect(isFocusMode()).toBe(false);
  });

  it('nested holders are counted: the last one out clears it', () => {
    const a = renderHook(() => useFocusMode(true));
    const b = renderHook(() => useFocusMode(true));
    a.unmount();
    expect(isFocusMode()).toBe(true);
    b.unmount();
    expect(isFocusMode()).toBe(false);
  });

  it('toggling active releases and re-takes the hold', () => {
    const { rerender } = renderHook(({ on }) => useFocusMode(on), { initialProps: { on: true } });
    expect(isFocusMode()).toBe(true);
    rerender({ on: false });
    expect(isFocusMode()).toBe(false);
    rerender({ on: true });
    expect(isFocusMode()).toBe(true);
  });

  it('the shell hook follows the mode and notifies on change', () => {
    const shell = renderHook(() => useIsFocusMode());
    expect(shell.result.current).toBe(false);
    const holder = renderHook(() => useFocusMode(true));
    expect(shell.result.current).toBe(true);
    act(() => holder.unmount());
    expect(shell.result.current).toBe(false);
  });
});
