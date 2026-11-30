import { act } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useMultiselect } from './multiselect';
import { click, harness, rackAt, settle, type Harness } from './lab-harness';

vi.mock('three', async (orig) => (await import('@/test/three-webgl')).threeWithFakeRenderer(await orig<typeof import('three')>()));

let h: Harness | null = null;
afterEach(() => {
  h?.dispose();
  h = null;
});

const key = (k: string, code: string, extra: Record<string, unknown> = {}) =>
  ({ key: k, code, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, preventDefault: vi.fn(), ...extra }) as never;

describe('the multi-select lab', () => {
  it('ctrl-clicking a rack selects it, and the page is told which rack is selected', () => {
    h = harness((ctx) => useMultiselect(ctx), { editing: true });
    const at = rackAt(h, 'a-01');
    click(h, at.x, at.y, 0, true);
    settle(h.scene);
    expect(h.setSelection).toHaveBeenCalledWith(expect.objectContaining({ kind: 'rack' }));
  });

  it('Ctrl+A selects every rack through the same commit as a click', () => {
    h = harness((ctx) => useMultiselect(ctx), { editing: true });
    let handled = false;
    act(() => {
      handled = h!.out().onKey?.(key('a', 'KeyA', { ctrlKey: true })) === true;
    });
    expect(handled).toBe(true);
    expect(h.setSelection).toHaveBeenCalledWith(expect.objectContaining({ kind: 'rack' }));
  });

  it('Escape with nothing selected is left to the page', () => {
    h = harness((ctx) => useMultiselect(ctx), { editing: true });
    expect(h.out().onKey?.(key('Escape', 'Escape'))).toBe(false);
  });

  it('a plain click does not add to a selection', () => {
    h = harness((ctx) => useMultiselect(ctx), { editing: true });
    const at = rackAt(h, 'a-01');
    click(h, at.x, at.y, 0, false);
    settle(h.scene);
    expect(h.setSelection).not.toHaveBeenCalledWith(expect.objectContaining({ kind: 'rack' }));
  });

  it('with the page not editing, a ctrl-click selects nothing', () => {
    h = harness((ctx) => useMultiselect(ctx), { editing: false });
    const at = rackAt(h, 'a-01');
    click(h, at.x, at.y, 0, true);
    settle(h.scene);
    expect(h.setSelection).not.toHaveBeenCalled();
  });

});
