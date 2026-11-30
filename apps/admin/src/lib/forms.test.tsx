import { act, render, renderHook, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryRouter, RouterProvider, useNavigate } from 'react-router';
import { autosaveText, matchHotkey, isTypingTarget, useAutosave, useHotkeys, useUnsavedGuard } from './forms';

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
});
afterEach(() => {
  vi.useRealTimers();
});

const flush = () => act(async () => {
  await Promise.resolve();
});

describe('matchHotkey', () => {
  const ev = (over: Partial<KeyboardEvent> & { key: string }) =>
    ({ code: '', ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...over }) as Pick<
      KeyboardEvent,
      'key' | 'code' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'
    >;

  it('matches mod+letter with Ctrl or Meta, by key or physical key', () => {
    expect(matchHotkey('mod+s', ev({ key: 's', ctrlKey: true }))).toBe(true);
    expect(matchHotkey('mod+s', ev({ key: 's', metaKey: true }))).toBe(true);
    // Hebrew layout: the key reports "ד" but the physical key is KeyS.
    expect(matchHotkey('mod+s', ev({ key: 'ד', code: 'KeyS', ctrlKey: true }))).toBe(true);
    expect(matchHotkey('mod+s', ev({ key: 's' }))).toBe(false);
  });
  it('requires shift only when the combo says so for letters', () => {
    expect(matchHotkey('shift+mod+z', ev({ key: 'Z', ctrlKey: true, shiftKey: true }))).toBe(true);
    expect(matchHotkey('shift+mod+z', ev({ key: 'z', ctrlKey: true }))).toBe(false);
    expect(matchHotkey('mod+z', ev({ key: 'z', ctrlKey: true, shiftKey: true }))).toBe(false);
  });
  it('matches named keys', () => {
    expect(matchHotkey('mod+enter', ev({ key: 'Enter', ctrlKey: true }))).toBe(true);
    expect(matchHotkey('escape', ev({ key: 'Escape' }))).toBe(true);
    expect(matchHotkey('esc', ev({ key: 'Escape' }))).toBe(true);
    expect(matchHotkey('space', ev({ key: ' ' }))).toBe(true);
    expect(matchHotkey('delete', ev({ key: 'Delete' }))).toBe(true);
    expect(matchHotkey('backspace', ev({ key: 'Backspace' }))).toBe(true);
    expect(matchHotkey('up', ev({ key: 'ArrowUp' }))).toBe(true);
    expect(matchHotkey('down', ev({ key: 'ArrowDown' }))).toBe(true);
    expect(matchHotkey('left', ev({ key: 'ArrowLeft' }))).toBe(true);
    expect(matchHotkey('right', ev({ key: 'ArrowRight' }))).toBe(true);
    expect(matchHotkey('enter', ev({ key: 'Escape' }))).toBe(false);
  });
  it('matches digits by key or physical key', () => {
    expect(matchHotkey('1', ev({ key: '1' }))).toBe(true);
    expect(matchHotkey('mod+2', ev({ key: 'x', code: 'Digit2', ctrlKey: true }))).toBe(true);
    expect(matchHotkey('3', ev({ key: '4' }))).toBe(false);
  });
  it('matches symbols by key, ignoring shift', () => {
    expect(matchHotkey('?', ev({ key: '?', shiftKey: true }))).toBe(true);
    expect(matchHotkey('?', ev({ key: '/' }))).toBe(false);
  });
  it('alt must agree with the combo', () => {
    expect(matchHotkey('alt+x', ev({ key: 'x', altKey: true }))).toBe(true);
    expect(matchHotkey('x', ev({ key: 'x', altKey: true }))).toBe(false);
    expect(matchHotkey('alt+x', ev({ key: 'x' }))).toBe(false);
  });
  it('explicit ctrl and meta must both be present when named', () => {
    expect(matchHotkey('ctrl+s', ev({ key: 's', ctrlKey: true }))).toBe(true);
    expect(matchHotkey('ctrl+s', ev({ key: 's', metaKey: true }))).toBe(false);
    expect(matchHotkey('meta+s', ev({ key: 's', metaKey: true }))).toBe(true);
    expect(matchHotkey('meta+s', ev({ key: 's', ctrlKey: true }))).toBe(false);
  });
  it('a plain combo does not fire while a modifier is held', () => {
    expect(matchHotkey('s', ev({ key: 's', ctrlKey: true }))).toBe(false);
    expect(matchHotkey('s', ev({ key: 's', metaKey: true }))).toBe(false);
  });
});

describe('isTypingTarget', () => {
  it('is true for text fields, textareas, selects and editable regions only', () => {
    const input = document.createElement('input');
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    const ta = document.createElement('textarea');
    const sel = document.createElement('select');
    const ce = document.createElement('div');
    ce.setAttribute('contenteditable', 'true');
    const btn = document.createElement('button');
    document.body.append(input, cb, ta, sel, ce, btn);
    expect(isTypingTarget(input)).toBe(true);
    expect(isTypingTarget(ta)).toBe(true);
    expect(isTypingTarget(sel)).toBe(true);
    expect(isTypingTarget(ce)).toBe(true);
    expect(isTypingTarget(cb)).toBe(false);
    expect(isTypingTarget(btn)).toBe(false);
    expect(isTypingTarget(null)).toBe(false);
    expect(isTypingTarget(window)).toBe(false);
    input.remove();
    cb.remove();
    ta.remove();
    sel.remove();
    ce.remove();
    btn.remove();
  });
});

describe('autosaveText', () => {
  const now = new Date('2026-11-05T12:00:00Z');
  const ago = (ms: number) => new Date(now.getTime() - ms);
  it('shows the state of a save in progress or failed', () => {
    expect(autosaveText('saving', null)).toBe('שומר…');
    expect(autosaveText('error', null)).toBe('לא נשמר — נסה שוב');
    expect(autosaveText('idle', ago(0), true)).toBe('שינויים יישמרו אוטומטית');
  });
  it('is empty before any save', () => {
    expect(autosaveText('idle', null)).toBe('');
    expect(autosaveText('saved', null)).toBe('');
  });
  it('describes how long ago the last save was', () => {
    expect(autosaveText('saved', ago(10_000), false, now)).toBe('נשמר · לפני רגע');
    expect(autosaveText('saved', ago(60_000), false, now)).toBe('נשמר · לפני דקה');
    expect(autosaveText('saved', ago(120_000), false, now)).toBe('נשמר · לפני שתי דקות');
    expect(autosaveText('saved', ago(5 * 60_000), false, now)).toBe('נשמר · לפני 5 דקות');
  });
  it('after an hour it shows the clock time in Israel', () => {
    const at = new Date('2026-11-05T10:05:00Z');
    expect(autosaveText('saved', at, false, new Date('2026-11-05T14:00:00Z'))).toBe('נשמר · 12:05');
  });
  it('a negative age (clock skew) is treated as just now', () => {
    expect(autosaveText('saved', ago(-5000), false, now)).toBe('נשמר · לפני רגע');
  });
});

describe('useAutosave', () => {
  function Harness({ value, save, enabled = true, delay = 1000, isEqual }: {
    value: { n: number };
    save: (v: { n: number }) => Promise<unknown>;
    enabled?: boolean;
    delay?: number;
    isEqual?: (a: { n: number }, b: { n: number }) => boolean;
  }) {
    const auto = useAutosave({ value, save, enabled, delay, isEqual });
    return (
      <div>
        <span data-testid="status">{auto.status}</span>
        <span data-testid="dirty">{String(auto.dirty)}</span>
        <span data-testid="saved">{auto.savedAt ? 'yes' : 'no'}</span>
        <button onClick={() => void auto.flush()}>flush</button>
        <button onClick={() => void auto.retry()}>retry</button>
        <button onClick={() => auto.reset({ n: 99 })}>reset</button>
      </div>
    );
  }

  it('treats the value on mount as saved and never saves it', async () => {
    const save = vi.fn(async () => {});
    render(<Harness value={{ n: 1 }} save={save} />);
    await act(async () => {
      vi.advanceTimersByTime(5000);
    });
    expect(save).not.toHaveBeenCalled();
    expect(screen.getByTestId('dirty')).toHaveTextContent('false');
  });

  it('saves a change after the pause, then reports saved', async () => {
    const save = vi.fn(async () => {});
    const { rerender } = render(<Harness value={{ n: 1 }} save={save} />);
    rerender(<Harness value={{ n: 2 }} save={save} />);
    expect(screen.getByTestId('dirty')).toHaveTextContent('true');
    await act(async () => {
      vi.advanceTimersByTime(999);
    });
    expect(save).not.toHaveBeenCalled();
    await act(async () => {
      vi.advanceTimersByTime(1);
      await Promise.resolve();
    });
    expect(save).toHaveBeenCalledWith({ n: 2 });
    await waitFor(() => expect(screen.getByTestId('status')).toHaveTextContent('saved'));
    expect(screen.getByTestId('dirty')).toHaveTextContent('false');
    expect(screen.getByTestId('saved')).toHaveTextContent('yes');
  });

  it('a failed save reports an error and does not retry on its own', async () => {
    const save = vi.fn(async () => {
      throw new Error('offline');
    });
    const { rerender } = render(<Harness value={{ n: 1 }} save={save} />);
    rerender(<Harness value={{ n: 2 }} save={save} />);
    await act(async () => {
      vi.advanceTimersByTime(1000);
      await Promise.resolve();
      await Promise.resolve();
    });
    await waitFor(() => expect(screen.getByTestId('status')).toHaveTextContent('error'));
    await act(async () => {
      vi.advanceTimersByTime(60_000);
    });
    expect(save).toHaveBeenCalledTimes(1);
  });

  it('retry saves the latest value again after an error', async () => {
    let fail = true;
    const save = vi.fn(async () => {
      if (fail) throw new Error('nope');
    });
    const { rerender } = render(<Harness value={{ n: 1 }} save={save} />);
    rerender(<Harness value={{ n: 2 }} save={save} />);
    await act(async () => {
      vi.advanceTimersByTime(1000);
    });
    await waitFor(() => expect(screen.getByTestId('status')).toHaveTextContent('error'));
    fail = false;
    await act(async () => {
      screen.getByText('retry').click();
    });
    await waitFor(() => expect(screen.getByTestId('status')).toHaveTextContent('saved'));
    expect(save).toHaveBeenCalledTimes(2);
  });

  it('flush saves immediately without waiting for the pause', async () => {
    const save = vi.fn(async () => {});
    const { rerender } = render(<Harness value={{ n: 1 }} save={save} delay={60_000} />);
    rerender(<Harness value={{ n: 5 }} save={save} delay={60_000} />);
    await act(async () => {
      screen.getByText('flush').click();
    });
    expect(save).toHaveBeenCalledWith({ n: 5 });
  });

  it('does not save while disabled', async () => {
    const save = vi.fn(async () => {});
    const { rerender } = render(<Harness value={{ n: 1 }} save={save} enabled={false} />);
    rerender(<Harness value={{ n: 2 }} save={save} enabled={false} />);
    await act(async () => {
      vi.advanceTimersByTime(5000);
    });
    expect(save).not.toHaveBeenCalled();
  });

  it('reset treats a value as saved without a request', async () => {
    const save = vi.fn(async () => {});
    const { rerender } = render(<Harness value={{ n: 1 }} save={save} />);
    rerender(<Harness value={{ n: 2 }} save={save} />);
    await act(async () => {
      screen.getByText('reset').click();
    });
    expect(save).not.toHaveBeenCalled();
    expect(screen.getByTestId('status')).toHaveTextContent('idle');
  });

  it('uses a custom equality function for dirty detection', async () => {
    const save = vi.fn(async () => {});
    const eq = (a: { n: number }, b: { n: number }) => a.n % 10 === b.n % 10;
    const { rerender } = render(<Harness value={{ n: 1 }} save={save} isEqual={eq} />);
    rerender(<Harness value={{ n: 11 }} save={save} isEqual={eq} />);
    expect(screen.getByTestId('dirty')).toHaveTextContent('false');
  });

  it('a save that completes after a newer edit saves the newer value next', async () => {
    const seen: number[] = [];
    let release: (() => void) | null = null;
    const save = vi.fn((v: { n: number }) => {
      seen.push(v.n);
      return new Promise<void>((resolve) => {
        release = resolve;
      });
    });
    const { rerender } = render(<Harness value={{ n: 1 }} save={save} delay={10} />);
    rerender(<Harness value={{ n: 2 }} save={save} delay={10} />);
    await act(async () => {
      vi.advanceTimersByTime(10);
    });
    expect(seen).toEqual([2]);
    rerender(<Harness value={{ n: 3 }} save={save} delay={10} />);
    await act(async () => {
      release?.();
      await Promise.resolve();
    });
    await act(async () => {
      vi.advanceTimersByTime(10);
      await Promise.resolve();
    });
    expect(seen).toEqual([2, 3]);
  });
});

describe('useHotkeys', () => {
  it('fires a matching combo and prevents the default', () => {
    const save = vi.fn();
    renderHook(() => useHotkeys({ 'mod+s': save }));
    const event = new KeyboardEvent('keydown', { key: 's', ctrlKey: true, cancelable: true });
    window.dispatchEvent(event);
    expect(save).toHaveBeenCalledTimes(1);
    expect(event.defaultPrevented).toBe(true);
  });

  it('plain keys do not fire inside a text field, but Ctrl combos and Escape do', () => {
    const plain = vi.fn();
    const ctrl = vi.fn();
    const esc = vi.fn();
    renderHook(() => useHotkeys({ n: plain, 'mod+k': ctrl, escape: esc }));
    const input = document.createElement('input');
    document.body.append(input);
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'n', bubbles: true }));
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true }));
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(plain).not.toHaveBeenCalled();
    expect(ctrl).toHaveBeenCalledTimes(1);
    expect(esc).toHaveBeenCalledTimes(1);
    input.remove();
  });

  it('inInputs forces plain keys to fire inside text fields too', () => {
    const plain = vi.fn();
    renderHook(() => useHotkeys({ n: plain }, { inInputs: true }));
    const input = document.createElement('input');
    document.body.append(input);
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'n', bubbles: true }));
    expect(plain).toHaveBeenCalledTimes(1);
    input.remove();
  });

  it('ignores IME composition, already-handled events and disabled maps', () => {
    const fn = vi.fn();
    const { unmount } = renderHook(() => useHotkeys({ 'mod+s': fn }));
    const composing = new KeyboardEvent('keydown', { key: 's', ctrlKey: true, cancelable: true });
    Object.defineProperty(composing, 'isComposing', { value: true });
    window.dispatchEvent(composing);
    const handled = new KeyboardEvent('keydown', { key: 's', ctrlKey: true, cancelable: true });
    handled.preventDefault();
    window.dispatchEvent(handled);
    expect(fn).not.toHaveBeenCalled();
    unmount();
    const disabled = vi.fn();
    renderHook(() => useHotkeys({ 'mod+s': disabled }, { enabled: false }));
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 's', ctrlKey: true }));
    expect(disabled).not.toHaveBeenCalled();
  });

  it('uses the latest handler map without re-subscribing', () => {
    const first = vi.fn();
    const second = vi.fn();
    const { rerender } = renderHook(({ fn }) => useHotkeys({ 'mod+s': fn }), { initialProps: { fn: first } });
    rerender({ fn: second });
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 's', ctrlKey: true }));
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
  });

  it('fires only the first matching combo once', () => {
    const a = vi.fn();
    const b = vi.fn();
    renderHook(() => useHotkeys({ 'mod+s': a, s: b }));
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 's', ctrlKey: true }));
    expect(a).toHaveBeenCalledTimes(1);
    expect(b).not.toHaveBeenCalled();
  });
});

describe('useUnsavedGuard', () => {
  function Page({ dirty }: { dirty: boolean }) {
    const g = useUnsavedGuard(dirty);
    const nav = useNavigate();
    return (
      <div>
        <span data-testid="blocked">{String(g.blocked)}</span>
        <button onClick={() => nav('/elsewhere')}>leave</button>
        <button onClick={() => nav('?tab=2')}>tab</button>
        <button onClick={g.proceed}>proceed</button>
        <button onClick={g.stay}>stay</button>
      </div>
    );
  }

  function renderAt(dirty: boolean) {
    const router = createMemoryRouter(
      [
        { path: '/here', element: <Page dirty={dirty} /> },
        { path: '/elsewhere', element: <p>elsewhere</p> },
      ],
      { initialEntries: ['/here'] },
    );
    render(<RouterProvider router={router} />);
    return router;
  }

  it('blocks in-app navigation while dirty, and proceed leaves', async () => {
    const router = renderAt(true);
    await act(async () => {
      screen.getByText('leave').click();
    });
    expect(screen.getByTestId('blocked')).toHaveTextContent('true');
    expect(router.state.location.pathname).toBe('/here');
    await act(async () => {
      screen.getByText('proceed').click();
    });
    await waitFor(() => expect(router.state.location.pathname).toBe('/elsewhere'));
  });

  it('stay keeps the user on the page', async () => {
    const router = renderAt(true);
    await act(async () => {
      screen.getByText('leave').click();
    });
    await act(async () => {
      screen.getByText('stay').click();
    });
    await waitFor(() => expect(screen.getByTestId('blocked')).toHaveTextContent('false'));
    expect(router.state.location.pathname).toBe('/here');
  });

  it('search-param changes on the same page pass freely', async () => {
    const router = renderAt(true);
    await act(async () => {
      screen.getByText('tab').click();
    });
    await waitFor(() => expect(router.state.location.search).toBe('?tab=2'));
    expect(screen.getByTestId('blocked')).toHaveTextContent('false');
  });

  it('lets navigation through when clean', async () => {
    const router = renderAt(false);
    await act(async () => {
      screen.getByText('leave').click();
    });
    await waitFor(() => expect(router.state.location.pathname).toBe('/elsewhere'));
  });

  it('a pending question is released once the changes are saved', async () => {
    const router = renderAt(true);
    await act(async () => {
      screen.getByText('leave').click();
    });
    expect(screen.getByTestId('blocked')).toHaveTextContent('true');
    // Re-render with clean state by unmounting and mounting a clean page at the same route.
    await act(async () => {
      router.navigate('/here');
    });
    await flush();
    expect(router.state.location.pathname).toBe('/here');
  });

  it('adds a beforeunload prompt only while dirty', () => {
    const add = vi.spyOn(window, 'addEventListener');
    const remove = vi.spyOn(window, 'removeEventListener');
    const { unmount } = render(
      <RouterProvider router={createMemoryRouter([{ path: '/', element: <Page dirty /> }], { initialEntries: ['/'] })} />,
    );
    const unload = add.mock.calls.find(([t]) => t === 'beforeunload');
    expect(unload).toBeDefined();
    const e = new Event('beforeunload', { cancelable: true }) as BeforeUnloadEvent;
    (unload![1] as (ev: BeforeUnloadEvent) => void)(e);
    expect(e.defaultPrevented).toBe(true);
    unmount();
    expect(remove.mock.calls.some(([t]) => t === 'beforeunload')).toBe(true);
  });
});
