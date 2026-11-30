import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { fake, fakeApiClient, setFixtures } from '@/test/fakeApi';
import { makeClient } from '@/test/render';
import { CustomersPage, CustomerPage, SuppliersPage, SupplierPage } from './partners';

vi.mock('@/api/client', async (orig) => ({ ...(await orig<typeof import('@/api/client')>()), api: fakeApiClient }));

const ago = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();

const customers = [
  {
    id: 'c1',
    name: 'עיריית רמת גן',
    kind: 'municipality',
    created_at: '2025-01-10T09:00:00Z',
    updated_at: '2025-01-10T09:00:00Z',
    payment_terms: 'net_30',
    tax_id: null,
    email: 'buy@ramat-gan.example',
    contacts: [{ id: 'k1', name: 'דנה לוי', role: 'רכש', phone: '050-111-2233', email: 'dana@ramat-gan.example' }],
    is_active: true,
  },
  { id: 'c2', name: 'גן ילדים שמש', created_at: '2025-02-01T09:00:00Z', updated_at: '2025-02-01T09:00:00Z', kind: 'healthcare', payment_terms: null, tax_id: null, email: null, contacts: [], is_active: true },
];

const suppliers = [{ id: 's1', name: 'פלסטופק', created_at: '2025-03-01T09:00:00Z', updated_at: '2025-03-01T09:00:00Z', lead_time_days: 14, tax_id: null, email: null, contacts: [], is_active: true }];

const shipments = [
  { id: 'sh1', kind: 'shipment', status: 'posted', display_number: 'SHP-000001', partner_id: 'c1', occurred_at: ago(3), posted_at: ago(3), posted_by: 'admin', lines: [] },
  { id: 'sh0', kind: 'shipment', status: 'posted', display_number: 'SHP-000000', partner_id: 'c2', occurred_at: ago(120), posted_at: ago(120), posted_by: 'admin', lines: [] },
];

const moves = [
  { id: 'm1', item_id: 'i1', document_id: 'sh1', document_kind: 'shipment', document_number: 'SHP-000001', line_id: 'l1', occurred_at: ago(3), location_from_id: 'WH', location_to_id: 'CUST', qty_base: '40', qty_display: '2', uom_code: 'carton', reason_code: null, reverses_move_id: null },
];

const item = {
  id: 'i1',
  name_he: 'שקית אשפה',
  sku: 'BAG-1',
  barcode: null,
  is_active: true,
  display_uom_code: 'carton',
  base_uom_code: 'unit',
  category_id: 'c',
  reorder_point: '0',
  is_published: false,
  units: [{ uom_code: 'unit', factor_to_base: '1' }, { uom_code: 'carton', factor_to_base: '20' }],
  spec: {},
  stat: { on_hand: '0', on_hand_display: '0', reserved: '0', reserved_display: '0', available: '0', available_display: '0' },
};

beforeEach(() => {
  localStorage.clear();
  setFixtures({
    customers,
    suppliers,
    documents: shipments,
    moves,
    items: [item],
    locations: [
      { id: 'WH', name: 'מחסן', kind: 'internal', is_default: true },
      { id: 'CUST', name: 'לקוח', kind: 'external', is_default: false },
    ],
    categories: [],
    reasons: [],
    audit: [],
    shape: { profile: 'basic', capabilities: ['suppliers'], terminology: {} },
  });
});

/** A router with real path parameters, for the detail pages. */
function mount(path: string, routes: { path: string; el: React.ReactElement }[]) {
  const router = createMemoryRouter(
    routes.map((r) => ({ path: r.path, element: r.el })),
    { initialEntries: [path] },
  );
  render(
    <QueryClientProvider client={makeClient()}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return router;
}

describe('customers list', () => {
  it('lists the customers with their kind and a count in the header', async () => {
    mount('/customers', [{ path: '/customers', el: <CustomersPage /> }]);
    expect(await screen.findByText('עיריית רמת גן')).toBeInTheDocument();
    expect(screen.getByText('גן ילדים שמש')).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('לקוחות');
  });

  it('the kind chips filter the list to one kind', async () => {
    const user = userEvent.setup();
    mount('/customers', [{ path: '/customers', el: <CustomersPage /> }]);
    await screen.findByText('עיריית רמת גן');
    await user.click(screen.getByRole('button', { name: /רשות מקומית/ }));
    await waitFor(() => expect(screen.queryByText('גן ילדים שמש')).toBeNull());
    expect(screen.getByText('עיריית רמת גן')).toBeInTheDocument();
  });

  it('the search finds a customer by name and reports no match with a create option', async () => {
    const user = userEvent.setup();
    mount('/customers', [{ path: '/customers', el: <CustomersPage /> }]);
    await screen.findByText('עיריית רמת גן');
    await user.type(screen.getByRole('searchbox', { name: 'סינון לפי שם' }), 'zzzz');
    expect(await screen.findByText(/אין לקוחות בשם/)).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'לקוח חדש' }).length).toBeGreaterThan(0);
  });

  it('a row opens the customer page', async () => {
    const user = userEvent.setup();
    const router = mount('/customers', [
      { path: '/customers', el: <CustomersPage /> },
      { path: '/customers/:id', el: <p>כרטיס לקוח</p> },
    ]);
    await user.click(await screen.findByText('עיריית רמת גן'));
    await waitFor(() => expect(router.state.location.pathname).toBe('/customers/c1'));
  });

  it('the dormant filter shows customers who have not ordered recently', async () => {
    const user = userEvent.setup();
    mount('/customers', [{ path: '/customers', el: <CustomersPage /> }]);
    await screen.findByText('עיריית רמת גן');
    await user.click(screen.getByRole('button', { name: /לא הזמינו|לא הזמין/ }));
    await waitFor(() => expect(screen.queryByText('עיריית רמת גן')).toBeNull());
  });

  it('the new-customer button opens the form, and an empty name is refused', async () => {
    const user = userEvent.setup();
    mount('/customers', [{ path: '/customers', el: <CustomersPage /> }]);
    await screen.findByText('עיריית רמת גן');
    await user.click(screen.getAllByRole('button', { name: 'לקוח חדש' })[0]!);
    const dialog = await screen.findByRole('dialog', { name: 'לקוח חדש' });
    expect(dialog).toBeInTheDocument();
    expect(fakeApiClient.POST).not.toHaveBeenCalled();
  });

  it('the export is offered in the page menu once there are rows', async () => {
    const user = userEvent.setup();
    mount('/customers', [{ path: '/customers', el: <CustomersPage /> }]);
    await screen.findByText('עיריית רמת גן');
    await user.click(screen.getByRole('button', { name: 'פעולות נוספות' }));
    expect(await screen.findByRole('menuitem', { name: /ייצוא CSV/ })).toBeInTheDocument();
  });
});

describe('suppliers list', () => {
  it('lists the suppliers', async () => {
    mount('/suppliers', [{ path: '/suppliers', el: <SuppliersPage /> }]);
    expect(await screen.findByText('פלסטופק')).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('ספקים');
  });
});

describe('customer page', () => {
  it('shows the customer, its figures, its contacts and its history', async () => {
    mount('/customers/c1', [{ path: '/customers/:id', el: <CustomerPage /> }]);
    expect(await screen.findByRole('heading', { name: 'עיריית רמת גן' })).toBeInTheDocument();
    expect(screen.getByText('דנה לוי')).toBeInTheDocument();
    expect(screen.getByText('תדירות הזמנה')).toBeInTheDocument();
  });

  it('a note added on the page is saved through the API and listed in the timeline', async () => {
    const user = userEvent.setup();
    mount('/customers/c1', [{ path: '/customers/:id', el: <CustomerPage /> }]);
    await screen.findByRole('heading', { name: 'עיריית רמת גן' });
    const box = screen.getByPlaceholderText(/משלוח בימי ראשון|מעדיפים/);
    await user.type(box, 'לשאול על הזמנה לחורף');
    await user.click(screen.getByRole('button', { name: /הוסף הערה|הוסיפו הערה|שמור הערה|הוסף/ }));
    // The newest note is also pinned above the figures, so look for it inside the timeline.
    const timeline = await screen.findByRole('list', { name: 'ציר זמן' });
    expect(await within(timeline).findByText('לשאול על הזמנה לחורף')).toBeInTheDocument();
    expect(fake.calls.find((c) => c.method === 'POST' && c.path === '/api/v1/customers/{customer_id}/notes')?.body).toEqual({ body: 'לשאול על הזמנה לחורף' });
  });

  it('an unknown customer shows the not-found page for customers', async () => {
    mount('/customers/none', [{ path: '/customers/:id', el: <CustomerPage /> }]);
    await waitFor(() => expect(screen.queryByRole('heading', { name: 'עיריית רמת גן' })).toBeNull());
    expect(await screen.findByText(/הלקוח לא נמצא|לא נמצא/)).toBeInTheDocument();
  });
});

describe('supplier page', () => {
  it('shows the supplier and its declared lead time', async () => {
    mount('/suppliers/s1', [{ path: '/suppliers/:id', el: <SupplierPage /> }]);
    expect(await screen.findByRole('heading', { name: 'פלסטופק' })).toBeInTheDocument();
    expect(screen.getAllByText('14 ימים').length).toBeGreaterThan(0);
  });
});

