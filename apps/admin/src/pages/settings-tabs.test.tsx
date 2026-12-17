import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { fakeApiClient, setFixtures } from '@/test/fakeApi';
import { makeClient } from '@/test/render';
import { SettingsPage } from './settings';
import { GuideProvider } from '@/features/guide/guide';

vi.mock('@/api/client', async (orig) => ({ ...(await orig<typeof import('@/api/client')>()), api: fakeApiClient }));

const uoms = [
  { code: 'unit', name_he: 'יחידה', name_en: 'unit', precision: 0, is_weight: false },
  { code: 'kg', name_he: 'קילוגרם', name_en: 'kg', precision: 3, is_weight: true },
];

const reasons = [
  { code: 'damage', name_he: 'פגם', name_en: 'damage', is_active: true, needs_note: false },
  { code: 'theft', name_he: 'גניבה', name_en: 'theft', is_active: false, needs_note: true },
];

beforeEach(() => {
  localStorage.clear();
  setFixtures({
    shape: { profile: 'basic', capabilities: [], terminology: {}, rules: {}, tenant: { name: 'עסק לדוגמה' } },
    capabilities: { profile: 'basic', capabilities: [] },
    rules: {},
    uoms,
    categories: [],
    reasons,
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
  const router = createMemoryRouter(
    [
      { path: '/settings/:tab?', element: <GuideProvider><SettingsPage /></GuideProvider> },
      { path: '/warehouse', element: <p>המפה</p> },
    ],
    { initialEntries: [path] },
  );
  render(
    <QueryClientProvider client={makeClient()}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return router;
}

describe('catalogue: units of measure', () => {
  it('lists each unit with its code and precision', async () => {
    mount('/settings/catalog');
    expect(await screen.findByRole('table', { name: 'יחידות מידה' })).toBeInTheDocument();
    expect(await screen.findByText('קילוגרם')).toBeInTheDocument();
    expect(screen.getByText('משקל')).toBeInTheDocument();
  });

  it('a new unit is added from the dialog, and the code is fixed once made', async () => {
    const user = userEvent.setup();
    mount('/settings/catalog');
    await user.click(await screen.findByRole('button', { name: 'יחידה חדשה' }));
    const dialog = await screen.findByRole('dialog', { name: 'יחידת מידה חדשה' });
    const save = within(dialog).getByRole('button', { name: 'הוסף יחידה' });
    expect(save).toBeDisabled();
    await user.type(document.getElementById('uom-name') as HTMLInputElement, 'משטח');
    await user.type(document.getElementById('uom-code') as HTMLInputElement, 'Pallet_X');
    expect(document.getElementById('uom-code')).toHaveValue('pallet_x');
    await user.click(save);
    await waitFor(() => expect(fakeApiClient.POST).toHaveBeenCalledWith('/api/v1/uoms', expect.objectContaining({ body: expect.objectContaining({ code: 'pallet_x', name_he: 'משטח' }) })));
  });

  it('editing a unit keeps its code and saves the name', async () => {
    const user = userEvent.setup();
    mount('/settings/catalog');
    await user.click(await screen.findByRole('button', { name: 'ערוך יחידה' }));
    const dialog = await screen.findByRole('dialog', { name: 'עריכת יחידת מידה' });
    expect(document.getElementById('uom-code')).toBeDisabled();
    await user.clear(document.getElementById('uom-name') as HTMLInputElement);
    await user.type(document.getElementById('uom-name') as HTMLInputElement, 'יחידה אחת');
    await user.click(within(dialog).getByRole('button', { name: 'שמור' }));
    await waitFor(() => expect(fakeApiClient.PATCH).toHaveBeenCalledWith('/api/v1/uoms/{code}', expect.anything()));
  });

  it('a unit in use cannot be deleted; an unused one can, with an undo', async () => {
    setFixtures({
      shape: { profile: 'basic', capabilities: [], terminology: {}, rules: {}, tenant: { name: 'עסק לדוגמה' } },
      capabilities: { profile: 'basic', capabilities: [] },
      rules: {},
      uoms,
      categories: [],
      reasons,
      locations: [{ id: 'WH', name: 'מחסן ראשי', kind: 'internal', is_default: true }],
      checks: [],
      customers: [],
      suppliers: [],
      items: [{ id: 'i1', name_he: 'שקית', sku: 'B', is_active: true, base_uom_code: 'unit', display_uom_code: 'unit', stat: { on_hand: '1', available: '1', reserved: '0', on_hand_display: '1', available_display: '1', reserved_display: '0' }, units: [], spec: {}, units_count: 1 }],
      audit: [],
      users: [],
    } as never);
    const user = userEvent.setup();
    mount('/settings/catalog');
    expect(await screen.findByRole('button', { name: /אי אפשר למחוק את יחידה/ })).toBeDisabled();
    await user.click(await screen.findByRole('button', { name: 'מחק קילוגרם' }));
    await waitFor(() => expect(fakeApiClient.DELETE).toHaveBeenCalledWith('/api/v1/uoms/{code}', expect.objectContaining({ params: { path: { code: 'kg' } } })));
  });
});

describe('settings: adjustment reasons', () => {
  it('lists each reason with a switch to turn it on or off', async () => {
    const user = userEvent.setup();
    mount('/settings/reasons');
    const toggle = await screen.findByRole('switch', { name: 'גניבה פעילה' });
    expect(toggle).not.toBeChecked();
    await user.click(toggle);
    await waitFor(() => expect(fakeApiClient.PATCH).toHaveBeenCalledWith('/api/v1/adjustment-reasons/{code}', expect.anything()));
  });

  it('a new reason is added with its code and the note rule', async () => {
    const user = userEvent.setup();
    mount('/settings/reasons');
    await user.click(document.getElementById('reason-new') as HTMLElement);
    await waitFor(() => expect(document.getElementById('rs-name')).toBeInTheDocument());
    await user.type(document.getElementById('rs-name') as HTMLInputElement, 'החזרה ללקוח');
    await user.type(document.getElementById('rs-code') as HTMLInputElement, 'customer_return');
    await user.click(screen.getByRole('button', { name: 'הוסף סיבה' }));
    await waitFor(() => expect(fakeApiClient.POST).toHaveBeenCalledWith('/api/v1/adjustment-reasons', expect.anything()));
  });
});

describe('settings: ledger check and user guide', () => {
  it('the ledger check runs against the server and reports the server version', async () => {
    const user = userEvent.setup();
    mount('/settings/ledger');
    await user.click(document.querySelector('#ledger button') as HTMLElement);
    await waitFor(() => expect(fakeApiClient.POST).toHaveBeenCalledWith('/api/v1/admin/ledger/rebuild'));
    expect(await screen.findByText(/1.2.3/)).toBeInTheDocument();
  });

  it('the guide can be hidden, and starting it opens the map where the chapter is', async () => {
    const user = userEvent.setup();
    const router = mount('/settings/guide');
    const show = await screen.findByRole('switch', { name: 'הצג את המדריך' });
    await user.click(show);
    expect(show).not.toBeChecked();
    await user.click(screen.getByRole('button', { name: 'התחל את המדריך' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/warehouse'));
  });

  it('restarting the guide asks first', async () => {
    const user = userEvent.setup();
    const router = mount('/settings/guide');
    await user.click(await screen.findByRole('button', { name: 'התחל את המדריך' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/warehouse'));
    await router.navigate('/settings/guide');
    await user.click(await screen.findByRole('button', { name: 'התחל מחדש' }));
    expect(await screen.findByRole('dialog', { name: 'להתחיל את המדריך מחדש?' })).toBeInTheDocument();
  });

  it('the users tab is the real screen, not a placeholder', async () => {
    mount('/settings/users');
    expect(await screen.findByRole('heading', { name: /משתמשים/ })).toBeInTheDocument();
    expect(screen.queryByText('בקרוב')).toBeNull();
    expect(await screen.findByRole('heading', { name: 'אימות דו-שלבי (TOTP)' })).toBeInTheDocument();
  });
});
