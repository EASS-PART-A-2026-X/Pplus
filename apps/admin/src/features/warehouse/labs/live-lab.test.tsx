import { screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useLive } from './live';
import { harness, labItems, type Harness } from './lab-harness';

vi.mock('three', async (orig) => (await import('@/test/three-webgl')).threeWithFakeRenderer(await orig<typeof import('three')>()));

let h: Harness | null = null;
afterEach(() => {
  h?.dispose();
  h = null;
});

const withItems = (onHand: number) => labItems.map((i) => (i.id === 'i1' ? { ...i, onHand } : i));

describe('the live feedback lab', () => {
  it('a change in on-hand is announced in words, with its signed amount', async () => {
    h = harness((ctx) => useLive(ctx, true));
    h.update({ items: withItems(100) });
    expect(await screen.findByText(/שקית: [-−]20/)).toBeInTheDocument();
  });

  it('a rise is announced with a plus sign', async () => {
    h = harness((ctx) => useLive(ctx, true));
    h.update({ items: withItems(150) });
    expect(await screen.findByText(/שקית: \+30/)).toBeInTheDocument();
  });

  it('the first load is not a change, and an unchanged count announces nothing', async () => {
    h = harness((ctx) => useLive(ctx, true));
    h.update({ items: withItems(120) });
    expect(screen.queryByText(/שקית: /)).toBeNull();
  });

  it('with the lab off, changes are not announced', async () => {
    h = harness((ctx) => useLive(ctx, false));
    h.update({ items: withItems(100) });
    expect(screen.queryByText(/שקית: /)).toBeNull();
  });
});
