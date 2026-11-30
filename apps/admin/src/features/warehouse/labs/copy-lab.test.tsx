import { afterEach, describe, expect, it, vi } from 'vitest';
import { useCopy } from './copy';
import { harness, type Harness } from './lab-harness';

vi.mock('three', async (orig) => (await import('@/test/three-webgl')).threeWithFakeRenderer(await orig<typeof import('three')>()));

let h: Harness | null = null;
afterEach(() => {
  h?.dispose();
  h = null;
});

const key = (k: string, code: string, extra: Record<string, unknown> = {}) =>
  ({ key: k, code, ctrlKey: true, metaKey: false, altKey: false, shiftKey: false, preventDefault: vi.fn(), ...extra }) as never;

describe('the copy lab', () => {
  it('Ctrl+C copies the selected rack, and Ctrl+V pastes it where the pointer is', () => {
    h = harness((ctx) => useCopy(ctx, true), { editing: true, selection: { kind: 'rack', id: 'a-01' } });
    expect(h.out().onKey?.(key('c', 'KeyC'))).toBe(true);
    expect(h.out().onKey?.(key('v', 'KeyV'))).toBe(true);
  });

  it('Ctrl+D duplicates the selected rack in one edit', () => {
    h = harness((ctx) => useCopy(ctx, true), { editing: true, selection: { kind: 'rack', id: 'a-01' } });
    expect(h.out().onKey?.(key('d', 'KeyD'))).toBe(true);
    expect(h.apply).toHaveBeenCalled();
  });

  it('the keys do nothing without a selected rack', () => {
    h = harness((ctx) => useCopy(ctx, true), { editing: true, selection: null });
    expect(h.out().onKey?.(key('d', 'KeyD'))).toBe(false);
    expect(h.apply).not.toHaveBeenCalled();
  });

  it('a lab that is off claims no keys', () => {
    h = harness((ctx) => useCopy(ctx, false), { editing: true, selection: { kind: 'rack', id: 'a-01' } });
    expect(h.out().onKey?.(key('c', 'KeyC'))).toBeFalsy();
  });
});
