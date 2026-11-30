import { fakeApiClient, setFixtures } from '@/test/fakeApi';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { GuideProvider } from '@/features/guide/guide';
import { makeClient } from '@/test/render';
import { SettingsPage } from './settings';

vi.mock('@/api/client', async (orig) => ({ ...(await orig<typeof import('@/api/client')>()), api: fakeApiClient }));

const rules = {
  allow_negative_stock: false,
  reservation_window_days: 14,
  reorder_policy: 'manual',
  count_recount_threshold_pct: '5',
  weight_tolerance_pct: '2',
  require_approval_before_post: false,
  quote_validity_days: 30,
  vat_rate: '18',
};

const check = (id: string, run_at: string, drift_count = 0) => ({ id, run_at, drift_count, drift: [] });

beforeEach(() => {
  localStorage.clear();
  setFixtures({
    shape: { profile: 'advanced', capabilities: ['locations', 'lots'], terminology: {}, rules, tenant: { name: 'עסק' } },
    capabilities: { profile: 'advanced', capabilities: ['locations', 'lots'] },
    rules,
    uoms: [{ code: 'unit', name_he: 'יחידה', precision: 0, is_weight: false }],
    categories: [{ id: 'c1', name_he: 'שקיות', slug: 'bags', sort: 1 }],
    reasons: [{ code: 'damage', name_he: 'פגם', is_active: true }],
    checks: Array.from({ length: 7 }, (_, i) => check(`k${i}`, `2026-11-0${i + 1}T08:00:00Z`, i === 6 ? 2 : 0)),
    items: [],
    audit: [],
    users: [],
  });
});

function mount(path: string) {
  const router = createMemoryRouter([{ path: '/settings/:tab?', element: <GuideProvider><SettingsPage /></GuideProvider> }], {
    initialEntries: [path],
  });
  render(
    <QueryClientProvider client={makeClient()}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}

describe('settings overview', () => {
  it('names the profile in one line and groups the capabilities, saying what depends on what', async () => {
    mount('/settings/profile');
    expect(await screen.findByRole('group', { name: 'מלאי ומחסן' })).toBeInTheDocument();
    expect(document.getElementById('profile')).toHaveTextContent('פרופיל');
    expect(screen.queryByText(/\(seed\)/)).toBeNull();
    expect(screen.getByText(/נדרשת עבור: אצוות ותוקף/)).toBeInTheDocument();
  });

  it("the nav shows each section's current value and leaves out the users placeholder", async () => {
    mount('/settings/profile');
    expect(await screen.findByText('מע״מ 18%, רישום ישיר')).toBeInTheDocument();
    expect(await screen.findByText(/2 פערים/)).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /משתמשים והרשאות/ })).toBeNull();
  });

  it('the users section still opens by its link and shows in the nav while open', async () => {
    mount('/settings/users');
    expect(await screen.findByRole('link', { name: /משתמשים והרשאות/ })).toBeInTheDocument();
  });

  it('the logo note sits by the logo field', async () => {
    mount('/settings/business');
    expect(await screen.findByText(/הלוגו נשמר בדפדפן הזה בלבד/)).toBeInTheDocument();
    expect(screen.queryByRole('note')).toBeNull();
  });

  it('the ledger leads with the latest verdict and folds older checks', async () => {
    mount('/settings/ledger');
    expect(await screen.findByText(/נמצאו 2 פערים בבדיקה האחרונה/)).toBeInTheDocument();
    expect(screen.getAllByRole('listitem')).toHaveLength(5);
    await userEvent.click(screen.getByRole('button', { name: 'הצג את כל 7 הבדיקות' }));
    expect(screen.getAllByRole('listitem')).toHaveLength(7);
  });

  it('rules show a sticky unsaved count and mark the changed row', async () => {
    mount('/settings/rules');
    const vat = await screen.findByRole('textbox', { name: 'מע״מ' });
    await userEvent.clear(vat);
    await userEvent.type(vat, '17');
    await waitFor(() => expect(screen.getByText('שינוי אחד לא נשמר')).toBeInTheDocument());
    expect(screen.getByText('שונה, לא נשמר')).toBeInTheDocument();
  });
});
