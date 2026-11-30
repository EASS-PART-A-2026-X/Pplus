import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import type { DocSummary } from '@/api/client';
import { StaleDraftsNotice, staleDrafts } from './list-stale-drafts';

const ago = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();
const doc = (id: string, status: DocSummary['status'], days: number) =>
  ({ id, kind: 'receipt', status, number: null, display_number: null, external_ref: null, occurred_at: ago(days), partner_id: null, line_count: 1 }) as unknown as DocSummary;

const rows = [doc('fresh', 'draft', 0.5), doc('old', 'draft', 2), doc('older', 'draft', 5), doc('posted', 'posted', 9)];

describe('staleDrafts', () => {
  it('keeps drafts older than a day, oldest first', () => {
    expect(staleDrafts(rows).map((d) => d.id)).toEqual(['older', 'old']);
  });
});

describe('StaleDraftsNotice', () => {
  const show = (props: Partial<Parameters<typeof StaleDraftsNotice>[0]> = {}) =>
    render(
      <MemoryRouter>
        <StaleDraftsNotice kind="receipt" rows={rows} showingDrafts={false} onShowDrafts={() => {}} {...props} />
      </MemoryRouter>,
    );

  it('renders nothing when no draft is stale', () => {
    show({ rows: [doc('fresh', 'draft', 0.5)] });
    expect(screen.queryByTestId('stale-drafts')).toBeNull();
  });

  it('counts the stale drafts and links to the oldest', () => {
    show();
    expect(screen.getByTestId('stale-drafts')).toHaveTextContent('2 קבלות מחכות לרישום יותר מיום.');
    expect(screen.getByRole('link', { name: 'המשך את הוותיקה' })).toHaveAttribute('href', '/documents/older');
  });

  it('offers the drafts filter only when more than one waits and drafts are not already shown', async () => {
    const onShowDrafts = vi.fn();
    const { unmount } = show({ onShowDrafts });
    await userEvent.setup().click(screen.getByRole('button', { name: 'הצג טיוטות' }));
    expect(onShowDrafts).toHaveBeenCalledOnce();
    unmount();
    show({ showingDrafts: true });
    expect(screen.queryByRole('button', { name: 'הצג טיוטות' })).toBeNull();
  });
});
