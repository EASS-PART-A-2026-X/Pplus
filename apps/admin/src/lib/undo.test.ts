import { describe, expect, it, vi } from 'vitest';
import { toastUndo, type Toaster } from './undo';

function fakeToaster() {
  const calls: { kind: string; message: string; data?: Record<string, unknown> }[] = [];
  const t = Object.assign(
    vi.fn((message: string, data?: Record<string, unknown>) => {
      calls.push({ kind: 'info', message, data });
      return 'id-1';
    }),
    {
      success: vi.fn((message: string) => {
        calls.push({ kind: 'success', message });
        return 'ok';
      }),
      error: vi.fn((message: string) => {
        calls.push({ kind: 'error', message });
        return 'err';
      }),
      dismiss: vi.fn(),
    },
  ) as unknown as Toaster & { success: ReturnType<typeof vi.fn>; error: ReturnType<typeof vi.fn>; dismiss: ReturnType<typeof vi.fn> };
  return { t, calls };
}

type ActionData = { action: { label: string; onClick: (e?: { preventDefault?: () => void }) => void }; onAutoClose: () => void; onDismiss: () => void; duration: number };

describe('toastUndo', () => {
  it('shows the message with the undo action and a duration', () => {
    const { t } = fakeToaster();
    toastUndo({ message: 'המוצר הושבת', undo: vi.fn(), timeoutMs: 4000 }, t);
    const data = (t as unknown as { mock: { calls: [string, ActionData][] } }).mock.calls[0]![1];
    expect(data.action.label).toBe('בטל');
    expect(data.duration).toBe(4000);
  });

  it('defaults to six seconds and a custom undo label', () => {
    const { t } = fakeToaster();
    toastUndo({ message: 'x', undo: vi.fn(), undoLabel: 'החזר' }, t);
    const data = (t as unknown as { mock: { calls: [string, ActionData][] } }).mock.calls[0]![1];
    expect(data.duration).toBe(6000);
    expect(data.action.label).toBe('החזר');
  });

  it('pressing undo runs it, closes the toast and confirms', async () => {
    const { t, calls } = fakeToaster();
    const undo = vi.fn(async () => {});
    toastUndo({ message: 'נמחק', undo }, t);
    const data = (t as unknown as { mock: { calls: [string, ActionData][] } }).mock.calls[0]![1];
    const preventDefault = vi.fn();
    data.action.onClick({ preventDefault });
    expect(preventDefault).toHaveBeenCalled();
    await vi.waitFor(() => expect(calls.at(-1)).toEqual({ kind: 'success', message: 'בוטל' }));
    expect(undo).toHaveBeenCalledTimes(1);
    expect(t.dismiss).toHaveBeenCalledWith('id-1');
  });

  it('pressing undo after a commit does nothing', async () => {
    const { t } = fakeToaster();
    const undo = vi.fn();
    const onCommit = vi.fn();
    const handle = toastUndo({ message: 'x', undo, onCommit }, t);
    handle.dismiss();
    expect(onCommit).toHaveBeenCalledTimes(1);
    await expect(handle.undo()).resolves.toBe(false);
    expect(undo).not.toHaveBeenCalled();
  });

  it('a failing undo shows the reason and leaves the action in place', async () => {
    const { t, calls } = fakeToaster();
    const handle = toastUndo({ message: 'x', undo: () => Promise.reject(new Error('שגיאת רשת')) }, t);
    await expect(handle.undo()).resolves.toBe(false);
    expect(calls.at(-1)).toEqual({ kind: 'error', message: 'הביטול נכשל: שגיאת רשת' });
  });

  it('a failing undo with no message uses the generic error text', async () => {
    const { t, calls } = fakeToaster();
    const handle = toastUndo({ message: 'x', undo: () => Promise.reject('boom') }, t);
    await expect(handle.undo()).resolves.toBe(false);
    expect(calls.at(-1)).toEqual({ kind: 'error', message: 'הביטול נכשל. נסה שוב.' });
  });

  it('undoneMessage false stays silent after a successful undo', async () => {
    const { t, calls } = fakeToaster();
    const handle = toastUndo({ message: 'x', undo: vi.fn(), undoneMessage: false }, t);
    await expect(handle.undo()).resolves.toBe(true);
    expect(calls.filter((c) => c.kind === 'success')).toHaveLength(0);
  });

  it('commits once when the toast times out or is dismissed, and never twice', () => {
    const { t } = fakeToaster();
    const onCommit = vi.fn();
    toastUndo({ message: 'x', undo: vi.fn(), onCommit }, t);
    const data = (t as unknown as { mock: { calls: [string, ActionData][] } }).mock.calls[0]![1];
    data.onAutoClose();
    data.onDismiss();
    data.onAutoClose();
    expect(onCommit).toHaveBeenCalledTimes(1);
  });

  it('the handle dismisses the toast and commits', () => {
    const { t } = fakeToaster();
    const onCommit = vi.fn();
    const handle = toastUndo({ message: 'x', undo: vi.fn(), onCommit }, t);
    handle.dismiss();
    expect(t.dismiss).toHaveBeenCalledWith('id-1');
    expect(onCommit).toHaveBeenCalledTimes(1);
  });

  it('undo can only run once', async () => {
    const { t } = fakeToaster();
    const undo = vi.fn();
    const handle = toastUndo({ message: 'x', undo }, t);
    await handle.undo();
    await expect(handle.undo()).resolves.toBe(false);
    expect(undo).toHaveBeenCalledTimes(1);
  });

  it('the default toaster is sonner (no injection needed)', () => {
    expect(() => toastUndo({ message: 'x', undo: vi.fn() })).not.toThrow();
  });
});
