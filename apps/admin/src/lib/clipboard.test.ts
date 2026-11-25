import { beforeEach, describe, expect, it, vi } from 'vitest';

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock('sonner', () => ({ toast }));

import { copyText } from './clipboard';

beforeEach(() => {
  toast.success.mockClear();
  toast.error.mockClear();
});

describe('copyText', () => {
  it('copies, confirms and returns true', async () => {
    const writeText = vi.fn(async () => {});
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    await expect(copyText('ABC-1', 'הועתק')).resolves.toBe(true);
    expect(writeText).toHaveBeenCalledWith('ABC-1');
    expect(toast.success).toHaveBeenCalledWith('הועתק');
    vi.unstubAllGlobals();
  });

  it('when the browser refuses, says how to copy by hand and returns false', async () => {
    vi.stubGlobal('navigator', { clipboard: { writeText: vi.fn(async () => Promise.reject(new Error('denied'))) } });
    await expect(copyText('x', 'done')).resolves.toBe(false);
    expect(toast.error).toHaveBeenCalledWith('ההעתקה נכשלה. סמן את הטקסט והעתק ידנית.');
    expect(toast.success).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it('a missing clipboard API is handled the same way', async () => {
    vi.stubGlobal('navigator', {});
    await expect(copyText('x', 'done')).resolves.toBe(false);
    expect(toast.error).toHaveBeenCalled();
    vi.unstubAllGlobals();
  });
});
