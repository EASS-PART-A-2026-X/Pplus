import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClientProvider } from '@tanstack/react-query';
import { render } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { fakeApiClient, setFixtures } from '@/test/fakeApi';
import { makeClient } from '@/test/render';
import { SettingsPage } from './settings';
import { GuideProvider } from '@/features/guide/guide';

vi.mock('@/api/client', async (orig) => ({ ...(await orig<typeof import('@/api/client')>()), api: fakeApiClient }));

beforeEach(() => {
  localStorage.clear();
  setFixtures({
    shape: {
      profile: 'basic',
      capabilities: ['suppliers'],
      terminology: {},
      rules: {},
      tenant: { name: 'עסק לדוגמה' },
    },
    capabilities: { profile: 'basic', capabilities: ['suppliers'] },
    rules: {},
    uoms: [{ code: 'unit', name: 'יחידה', factor_to_base: '1' }],
    categories: [{ id: 'c1', name_he: 'שקיות אשפה', slug: 'trash-bags', sku_prefix: 'BAG' }],
    reasons: [{ code: 'damage', name_he: 'פגם', is_active: true }],
    locations: [{ id: 'WH', name: 'מחסן ראשי', kind: 'internal', is_default: true }],
    checks: [],
    customers: [],
    suppliers: [],
    items: [],
    audit: [],
    users: [],
  });
});

function mount(path: string) {
  const router = createMemoryRouter([{ path: '/settings/:tab?', element: <GuideProvider><SettingsPage /></GuideProvider> }, { path: '/today', element: <p>היום</p> }], {
    initialEntries: [path],
  });
  render(
    <QueryClientProvider client={makeClient()}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return router;
}

describe('SettingsPage', () => {
  it('has the page title and a navigation of every working settings tab', () => {
    mount('/settings/profile');
    expect(screen.getByRole('heading', { level: 1, name: 'הגדרות' })).toBeInTheDocument();
    const nav = screen.getByRole('navigation', { name: 'הגדרות' });
    expect(nav).toBeInTheDocument();
    expect(nav.querySelectorAll('a').length).toBe(7);
  });

  it('the profile tab lists the capabilities of the business', async () => {
    mount('/settings/profile');
    expect(await screen.findByRole('heading', { name: 'יכולות' })).toBeInTheDocument();
    expect(document.getElementById('profile')).toHaveTextContent('פרופיל');
  });

  it('the profile tab has an animations section whose forklift switch stores the choice', async () => {
    const user = userEvent.setup();
    mount('/settings/profile');
    expect(await screen.findByRole('heading', { name: 'במכשיר הזה' })).toBeInTheDocument();
    const sw = screen.getByRole('switch', { name: 'טעינה במלגזה' });
    expect(sw).toHaveAttribute('aria-checked', 'true');
    await user.click(sw);
    expect(sw).toHaveAttribute('aria-checked', 'false');
    expect(localStorage.getItem('pplus.motion.forklift.v1')).toBe('off');
  });

  it('the business tab shows the details form', async () => {
    mount('/settings/business');
    expect(await screen.findByLabelText(/שם העסק|שם/)).toBeInTheDocument();
  });

  it('the rules tab renders the operating rules', async () => {
    mount('/settings/rules');
    expect((await screen.findAllByText(/מלאי שלילי|כללים/)).length).toBeGreaterThan(0);
  });

  it('the catalog tab lists categories and units of measure', async () => {
    mount('/settings/catalog');
    expect(await screen.findByRole('heading', { name: /קטגוריות/ })).toBeInTheDocument();
    expect(await screen.findByText('שקיות אשפה')).toBeInTheDocument();
    expect(screen.getByText(/יחידות מידה/)).toBeInTheDocument();
  });

  it('the reasons tab lists the adjustment reasons', async () => {
    mount('/settings/reasons');
    expect(await screen.findByText('פגם')).toBeInTheDocument();
  });

  it('the users tab renders its section', async () => {
    mount('/settings/users');
    expect(await screen.findByRole('heading', { name: /משתמשים/ })).toBeInTheDocument();
  });

  it('the ledger tab explains the balance check', async () => {
    mount('/settings/ledger');
    expect(await screen.findByRole('heading', { name: 'בדיקת יתרות מול התנועות' })).toBeInTheDocument();
  });

  it('the guide tab shows progress and the chapters', async () => {
    mount('/settings/guide');
    expect(await screen.findByRole('heading', { name: 'התקדמות' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'פרקים' })).toBeInTheDocument();
  });

  it('an unknown tab falls back to the profile', async () => {
    mount('/settings/nonsense');
    expect(await screen.findByRole('heading', { name: 'יכולות' })).toBeInTheDocument();
  });

  it('the settings search filters the tabs and Enter opens the best match', async () => {
    const user = userEvent.setup();
    const router = mount('/settings/profile');
    await user.type(screen.getByRole('searchbox', { name: 'חיפוש בהגדרות' }), 'מע״מ');
    await user.keyboard('{Enter}');
    await waitFor(() => expect(router.state.location.pathname).toBe('/settings/rules'));
  });

  it('Escape clears the settings search', async () => {
    const user = userEvent.setup();
    mount('/settings/profile');
    const box = screen.getByRole('searchbox', { name: 'חיפוש בהגדרות' });
    await user.type(box, 'ברקוד');
    await user.keyboard('{Escape}');
    expect(box).toHaveValue('');
  });

  it('a search matching nothing leaves the tabs in place', async () => {
    const user = userEvent.setup();
    mount('/settings/profile');
    await user.type(screen.getByRole('searchbox', { name: 'חיפוש בהגדרות' }), 'zzzz-nothing');
    expect(screen.getByRole('navigation', { name: 'הגדרות' }).querySelectorAll('a').length).toBe(0);
  });
});
