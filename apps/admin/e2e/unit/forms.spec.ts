import { expect, test } from '@playwright/test';
import { autosaveText, isTypingTarget, matchHotkey, type KeyEventLike } from '@/lib/forms';
import { toastUndo, type Toaster } from '@/lib/undo';

const ev = (p: Partial<KeyEventLike>): KeyEventLike => ({
  key: '',
  code: '',
  ctrlKey: false,
  metaKey: false,
  altKey: false,
  shiftKey: false,
  ...p,
});

test.describe('matchHotkey', () => {
  test('mod is Ctrl or ⌘', () => {
    expect(matchHotkey('mod+s', ev({ key: 's', code: 'KeyS', ctrlKey: true }))).toBe(true);
    expect(matchHotkey('mod+s', ev({ key: 's', code: 'KeyS', metaKey: true }))).toBe(true);
    expect(matchHotkey('mod+s', ev({ key: 's', code: 'KeyS' }))).toBe(false);
  });
  test('letters match by physical key on a Hebrew layout', () => {
    expect(matchHotkey('mod+s', ev({ key: 'ד', code: 'KeyS', ctrlKey: true }))).toBe(true);
    expect(matchHotkey('n', ev({ key: 'מ', code: 'KeyN' }))).toBe(true);
  });
  test('plain keys do not fire with Ctrl held, and shift is exact for letters', () => {
    expect(matchHotkey('s', ev({ key: 's', code: 'KeyS', ctrlKey: true }))).toBe(false);
    expect(matchHotkey('mod+z', ev({ key: 'Z', code: 'KeyZ', ctrlKey: true, shiftKey: true }))).toBe(false);
    expect(matchHotkey('shift+mod+z', ev({ key: 'Z', code: 'KeyZ', ctrlKey: true, shiftKey: true }))).toBe(true);
  });
  test('named keys and symbols', () => {
    expect(matchHotkey('mod+enter', ev({ key: 'Enter', ctrlKey: true }))).toBe(true);
    expect(matchHotkey('mod+enter', ev({ key: 'Enter' }))).toBe(false);
    expect(matchHotkey('escape', ev({ key: 'Escape' }))).toBe(true);
    expect(matchHotkey('esc', ev({ key: 'Escape' }))).toBe(true);
    expect(matchHotkey('?', ev({ key: '?', shiftKey: true }))).toBe(true);
    expect(matchHotkey('alt+1', ev({ key: '1', code: 'Digit1', altKey: true }))).toBe(true);
    expect(matchHotkey('1', ev({ key: '1', code: 'Digit1', altKey: true }))).toBe(false);
  });
});

test.describe('isTypingTarget', () => {
  const el = (match: boolean) => ({ closest: () => (match ? {} : null) }) as unknown as EventTarget;
  test('inputs and editable regions count; other targets do not', () => {
    expect(isTypingTarget(el(true))).toBe(true);
    expect(isTypingTarget(el(false))).toBe(false);
    expect(isTypingTarget(null)).toBe(false);
    expect(isTypingTarget({} as EventTarget)).toBe(false);
  });
});

test.describe('autosaveText', () => {
  const now = new Date('2026-11-21T10:00:00Z');
  const ago = (s: number) => new Date(now.getTime() - s * 1000);
  test('the three states the actions bar shows', () => {
    expect(autosaveText('saving', null, true, now)).toBe('שומר…');
    expect(autosaveText('error', ago(5), true, now)).toBe('לא נשמר — נסה שוב');
    expect(autosaveText('saved', ago(10), false, now)).toBe('נשמר · לפני רגע');
  });
  test('ageing, pending edits and nothing yet', () => {
    expect(autosaveText('saved', ago(60), false, now)).toBe('נשמר · לפני דקה');
    expect(autosaveText('saved', ago(120), false, now)).toBe('נשמר · לפני שתי דקות');
    expect(autosaveText('saved', ago(600), false, now)).toBe('נשמר · לפני 10 דקות');
    // 08:00 UTC = 10:00 in Jerusalem (winter time)
    expect(autosaveText('saved', ago(7200), false, now)).toBe('נשמר · 10:00');
    expect(autosaveText('saved', ago(10), true, now)).toBe('שינויים יישמרו אוטומטית');
    expect(autosaveText('idle', null, false, now)).toBe('');
  });
});

/** A fake sonner that records calls and lets the test fire the toast's callbacks. */
function fakeToaster() {
  const calls: { kind: string; message?: string; data?: Record<string, unknown> }[] = [];
  let last: Record<string, unknown> = {};
  const t = ((message: string, data?: Record<string, unknown>) => {
    calls.push({ kind: 'toast', message, data });
    last = data ?? {};
    return 't1';
  }) as Toaster;
  t.success = (message) => (calls.push({ kind: 'success', message }), 's');
  t.error = (message) => (calls.push({ kind: 'error', message }), 'e');
  t.dismiss = (id) => {
    calls.push({ kind: 'dismiss', message: String(id) });
    (last.onDismiss as (() => void) | undefined)?.();
  };
  return {
    t,
    calls,
    clickUndo: () => (last.action as { onClick: (e?: unknown) => void }).onClick({ preventDefault() {} }),
    autoClose: () => (last.onAutoClose as () => void)(),
    data: () => last,
  };
}

test.describe('toastUndo', () => {
  test('shows the message with "בטל" for 6 s by default', () => {
    const f = fakeToaster();
    toastUndo({ message: 'המוצר הושבת', undo: () => {} }, f.t);
    expect(f.calls[0]).toMatchObject({ kind: 'toast', message: 'המוצר הושבת' });
    expect(f.data().duration).toBe(6000);
    expect((f.data().action as { label: string }).label).toBe('בטל');
  });
  test('"בטל" runs the undo once, confirms, and never commits', async () => {
    const f = fakeToaster();
    let undone = 0;
    let committed = 0;
    const h = toastUndo({ message: 'x', undo: () => void undone++, onCommit: () => void committed++, timeoutMs: 3000 }, f.t);
    expect(f.data().duration).toBe(3000);
    f.clickUndo();
    await expect.poll(() => f.calls.some((c) => c.kind === 'success' && c.message === 'בוטל')).toBe(true);
    expect(await h.undo()).toBe(false); // second time is a no-op
    f.autoClose();
    expect(undone).toBe(1);
    expect(committed).toBe(0);
  });
  test('closing without undo commits exactly once', () => {
    const f = fakeToaster();
    let committed = 0;
    const h = toastUndo({ message: 'x', undo: () => {}, onCommit: () => void committed++ }, f.t);
    f.autoClose();
    h.dismiss();
    expect(committed).toBe(1);
  });
  test('a failed undo says so', async () => {
    const f = fakeToaster();
    const h = toastUndo({ message: 'x', undo: () => Promise.reject(new Error('אין חיבור')) }, f.t);
    expect(await h.undo()).toBe(false);
    expect(f.calls.find((c) => c.kind === 'error')?.message).toBe('הביטול נכשל: אין חיבור');
  });
});
