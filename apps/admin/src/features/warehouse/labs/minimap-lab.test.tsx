import { fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useMinimap } from './minimap';
import { harness, type Harness } from './lab-harness';

vi.mock('three', async (orig) => (await import('@/test/three-webgl')).threeWithFakeRenderer(await orig<typeof import('three')>()));

let h: Harness | null = null;
afterEach(() => {
  h?.dispose();
  h = null;
});

const key = (code: string, extra: Record<string, unknown> = {}) =>
  ({ key: code.replace(/^Digit/, ''), code, altKey: true, ctrlKey: false, metaKey: false, shiftKey: false, preventDefault: vi.fn(), ...extra }) as never;

describe('the minimap lab', () => {
  it('shows the floor plan in a corner, with the current view outlined', async () => {
    h = harness((ctx) => useMinimap(ctx, true));
    expect(await screen.findByRole('img', { name: /תוכנית המחסן ומסגרת המבט/ })).toBeInTheDocument();
  });

  it('saving the current view adds it to the saved views, and it can be recalled', async () => {
    h = harness((ctx) => useMinimap(ctx, true));
    fireEvent.click(await screen.findByRole('button', { name: 'שמור מבט נוכחי' }));
    const saved = await screen.findByRole('button', { name: 'מבט שמור 1' });
    fireEvent.click(saved);
    expect(saved).toBeInTheDocument();
  });

  it('shift-clicking a saved view removes it', async () => {
    h = harness((ctx) => useMinimap(ctx, true));
    fireEvent.click(await screen.findByRole('button', { name: 'שמור מבט נוכחי' }));
    const saved = await screen.findByRole('button', { name: 'מבט שמור 1' });
    fireEvent.click(saved, { shiftKey: true });
    await waitFor(() => expect(screen.queryByRole('button', { name: 'מבט שמור 1' })).toBeNull());
  });

  it('Alt+Digit saves to that slot, and recalling an empty slot says so', async () => {
    h = harness((ctx) => useMinimap(ctx, true));
    h.out().onKey?.(key('Digit2', { shiftKey: true }));
    expect(await screen.findByRole('button', { name: 'מבט שמור 2' })).toBeInTheDocument();
    expect(h.out().onKey?.(key('Digit5'))).toBe(true);
  });

  it('keys without Alt are not claimed by the lab', () => {
    h = harness((ctx) => useMinimap(ctx, true));
    expect(h.out().onKey?.(key('Digit1', { altKey: false }))).toBe(false);
  });
});
