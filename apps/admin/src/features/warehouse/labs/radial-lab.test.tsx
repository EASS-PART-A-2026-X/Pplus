import { fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useRadial } from './radial';
import { click, harness, rackAt, type Harness } from './lab-harness';

vi.mock('three', async (orig) => (await import('@/test/three-webgl')).threeWithFakeRenderer(await orig<typeof import('three')>()));

let h: Harness | null = null;
afterEach(() => {
  h?.dispose();
  h = null;
});

describe('the radial menu lab', () => {
  it('a right click on a rack opens its action menu', async () => {
    h = harness((ctx) => useRadial(ctx, true));
    const at = rackAt(h, 'a-01');
    click(h, at.x, at.y, 2);
    expect(await screen.findByLabelText(/פעולות עבור/)).toBeInTheDocument();
  });

  it('Escape closes the menu', async () => {
    h = harness((ctx) => useRadial(ctx, true));
    const at = rackAt(h, 'a-01');
    click(h, at.x, at.y, 2);
    const menu = await screen.findByLabelText(/פעולות עבור/);
    fireEvent.keyDown(menu, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByLabelText(/פעולות עבור/)).toBeNull());
  });

  it('a right click on empty floor opens nothing', async () => {
    h = harness((ctx) => useRadial(ctx, true));
    click(h, 5, 5, 2);
    expect(screen.queryByLabelText(/פעולות עבור/)).toBeNull();
  });

  it('with the lab off, a right click opens nothing', async () => {
    h = harness((ctx) => useRadial(ctx, false));
    const at = rackAt(h, 'a-01');
    click(h, at.x, at.y, 2);
    expect(screen.queryByLabelText(/פעולות עבור/)).toBeNull();
  });
});
