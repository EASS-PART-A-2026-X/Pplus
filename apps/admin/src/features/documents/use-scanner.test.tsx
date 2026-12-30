import { renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { usePageScanner } from './use-scanner';

/** Types a code like a scanner: every key within one tick, then Enter. */
function burst(target: EventTarget, code: string, init: KeyboardEventInit = {}) {
  return [...code, 'Enter'].map((key) => {
    const e = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init });
    target.dispatchEvent(e);
    return e;
  });
}

afterEach(() => {
  document.body.innerHTML = '';
});

describe('usePageScanner', () => {
  it('reports a fast burst ending in Enter and swallows the Enter', () => {
    const onScan = vi.fn();
    renderHook(() => usePageScanner({ enabled: true, onScan, restoreField: vi.fn() }));
    const events = burst(document.body, '7290001');
    expect(onScan).toHaveBeenCalledWith('7290001');
    expect(events.at(-1)!.defaultPrevented).toBe(true);
  });

  it('ignores a burst that is too short to be a barcode', () => {
    const onScan = vi.fn();
    renderHook(() => usePageScanner({ enabled: true, onScan, restoreField: vi.fn() }));
    burst(document.body, '123');
    expect(onScan).not.toHaveBeenCalled();
  });

  it('does nothing while disabled', () => {
    const onScan = vi.fn();
    renderHook(() => usePageScanner({ enabled: false, onScan, restoreField: vi.fn() }));
    burst(document.body, '7290001');
    expect(onScan).not.toHaveBeenCalled();
  });

  it('puts a field back as it was when the scanner typed into it', () => {
    const input = document.createElement('input');
    input.value = 'abc';
    document.body.append(input);
    input.focus();
    const onScan = vi.fn();
    const restoreField = vi.fn();
    renderHook(() => usePageScanner({ enabled: true, onScan, restoreField }));
    for (const key of [...'7290001']) {
      input.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
      input.value += key; // what the browser does for an uncancelled key
    }
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    expect(restoreField).toHaveBeenCalledWith(input, 'abc');
    expect(onScan).toHaveBeenCalledWith('7290001');
  });

  it('leaves scanner-owned inputs, shortcuts and open dialogs alone', () => {
    const own = document.createElement('input');
    own.dataset.scanner = 'own';
    document.body.append(own);
    const onScan = vi.fn();
    renderHook(() => usePageScanner({ enabled: true, onScan, restoreField: vi.fn() }));
    burst(own, '7290001');
    burst(document.body, '7290001', { ctrlKey: true });
    const dlg = document.createElement('div');
    dlg.setAttribute('role', 'dialog');
    document.body.append(dlg);
    burst(document.body, '7290001');
    expect(onScan).not.toHaveBeenCalled();
  });

  it('stops listening on unmount', () => {
    const onScan = vi.fn();
    const { unmount } = renderHook(() => usePageScanner({ enabled: true, onScan, restoreField: vi.fn() }));
    unmount();
    burst(document.body, '7290001');
    expect(onScan).not.toHaveBeenCalled();
  });
});
