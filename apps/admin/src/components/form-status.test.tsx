import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { createMemoryRouter, RouterProvider } from 'react-router';
import type { Autosave, AutosaveStatus } from '@/lib/forms';
import { AutosaveStatusText, UnsavedChangesDialog, UnsavedGuardDialog } from './form-status';
import type { UnsavedGuard } from '@/lib/forms';

function auto(over: Partial<Autosave> = {}): Autosave {
  return {
    status: 'idle' as AutosaveStatus,
    savedAt: null,
    error: null,
    dirty: false,
    flush: vi.fn(async () => true),
    retry: vi.fn(async () => true),
    reset: vi.fn(),
    ...over,
  };
}

describe('AutosaveStatusText', () => {
  it('is silent before the first save', () => {
    render(<AutosaveStatusText auto={auto()} />);
    expect(screen.getByRole('status')).toHaveTextContent('');
  });

  it('says it is saving with a spinner', () => {
    const { container } = render(<AutosaveStatusText auto={auto({ status: 'saving', dirty: true })} />);
    expect(screen.getByRole('status')).toHaveTextContent('שומר…');
    expect(container.querySelector('.animate-spin')).not.toBeNull();
  });

  it('after a save, shows when with a check mark', () => {
    const savedAt = new Date(Date.now() - 5_000);
    const { container } = render(<AutosaveStatusText auto={auto({ status: 'saved', savedAt })} />);
    expect(screen.getByRole('status')).toHaveTextContent('נשמר · לפני רגע');
    expect(container.querySelector('.text-bag')).not.toBeNull();
  });

  it('shows that changes will be saved while edits are pending, with no check mark', () => {
    const { container } = render(<AutosaveStatusText auto={auto({ status: 'saved', dirty: true, savedAt: new Date() })} />);
    expect(screen.getByRole('status')).toHaveTextContent('שינויים יישמרו אוטומטית');
    expect(container.querySelector('.text-bag')).toBeNull();
  });

  it('after an error the status is a retry button that retries', async () => {
    const retry = vi.fn(async () => true);
    render(<AutosaveStatusText auto={auto({ status: 'error', retry })} />);
    const btn = screen.getByRole('button', { name: /לא נשמר/ });
    expect(screen.getByRole('status')).toContainElement(btn);
    await userEvent.click(btn);
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it('ages the saved time every thirty seconds', () => {
    vi.useFakeTimers();
    try {
      const savedAt = new Date(Date.now() - 10_000);
      render(<AutosaveStatusText auto={auto({ status: 'saved', savedAt })} className="cls" />);
      expect(screen.getByRole('status')).toHaveTextContent('לפני רגע');
      act(() => {
        // The 30 s interval advances the clock too, so land exactly 5 minutes after the save.
        vi.setSystemTime(new Date(savedAt.getTime() + 5 * 60_000 - 30_000));
        vi.advanceTimersByTime(30_000);
      });
      expect(screen.getByRole('status')).toHaveTextContent('נשמר · לפני 5 דקות');
      expect(screen.getByRole('status')).toHaveClass('cls');
    } finally {
      vi.useRealTimers();
    }
  });
});

function guard(over: Partial<UnsavedGuard> = {}): UnsavedGuard {
  return { blocked: false, proceed: vi.fn(), stay: vi.fn(), ...over };
}

describe('UnsavedChangesDialog', () => {
  it('is closed unless a navigation is blocked', () => {
    render(<UnsavedChangesDialog guard={guard({ blocked: false })} />);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('asks before leaving, and leaving proceeds', async () => {
    const g = guard({ blocked: true });
    render(<UnsavedChangesDialog guard={g} />);
    expect(screen.getByRole('dialog', { name: 'לצאת בלי לשמור?' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'צא בלי לשמור' }));
    expect(g.proceed).toHaveBeenCalledTimes(1);
  });

  it('staying on the page closes the question', async () => {
    const g = guard({ blocked: true });
    render(<UnsavedChangesDialog guard={g} title="כותרת" body="גוף" confirm="כן" />);
    expect(screen.getByText('גוף')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'ביטול' }));
    expect(g.stay).toHaveBeenCalledTimes(1);
  });
});

describe('UnsavedGuardDialog', () => {
  it('blocks in-app navigation while dirty and shows the question', async () => {
    function Page() {
      return (
        <div>
          <UnsavedGuardDialog when />
          <p>עמוד</p>
        </div>
      );
    }
    const router = createMemoryRouter(
      [
        { path: '/a', element: <Page /> },
        { path: '/b', element: <p>b</p> },
      ],
      { initialEntries: ['/a'] },
    );
    render(<RouterProvider router={router} />);
    await act(async () => {
      await router.navigate('/b');
    });
    expect(await screen.findByRole('dialog', { name: 'לצאת בלי לשמור?' })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/a');
    await userEvent.click(screen.getByRole('button', { name: 'ביטול' }));
    expect(router.state.location.pathname).toBe('/a');
  });
});
