import { fakeApiClient, setFixtures } from '@/test/fakeApi';
import { render, screen, within } from '@testing-library/react';
import { QueryClientProvider } from '@tanstack/react-query';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Item } from '@/api/client';
import { makeClient } from '@/test/render';
import { CustomerPage, SupplierPage, SuppliersPage } from '@/pages/partners';
import { restockRows } from './restock';
import { byMonth } from './timeline-months';

vi.mock('@/api/client', async (orig) => ({ ...(await orig<typeof import('@/api/client')>()), api: fakeApiClient }));

const ago = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();

const mk = (id: string, name: string, available: string, extra: Partial<Item> = {}) =>
  ({
    id,
    name_he: name,
    sku: id.toUpperCase(),
    barcode: null,
    is_active: true,
    display_uom_code: 'unit',
    base_uom_code: 'unit',
    category_id: 'c',
    reorder_point: '10',
    is_published: false,
    units: [{ uom_code: 'unit', factor_to_base: '1' }],
    spec: {},
    stat: { on_hand: available, on_hand_display: available, reserved: '0', reserved_display: '0', available, available_display: available, display_uom_code: 'unit', low_since: null },
    ...extra,
  }) as unknown as Item;

const items = [mk('i1', 'שקית אשפה', '0'), mk('i2', 'גליל ניילון', '4'), mk('i3', 'שקית גדולה', '50')];

const customers = [
  {
    id: 'c1',
    name: 'עיריית רמת גן',
    kind: 'municipality',
    created_at: '2025-01-10T09:00:00Z',
    updated_at: '2025-01-10T09:00:00Z',
    payment_terms: null,
    tax_id: null,
    contacts: [],
    addresses: [{ street: 'ביאליק 35', city: 'רמת גן', zip: null, label: 'מחסן העירייה', is_default: true }],
    is_active: true,
  },
];
const suppliers = [
  { id: 's1', name: 'פלסטופק', created_at: '2025-03-01T09:00:00Z', updated_at: '2025-03-01T09:00:00Z', lead_time_days: 14, contacts: [], is_active: true },
  { id: 's2', name: 'אלפא פלסט', created_at: '2025-03-01T09:00:00Z', updated_at: '2025-03-01T09:00:00Z', lead_time_days: 7, contacts: [], is_active: false },
];
const receipts = [{ id: 'r1', kind: 'receipt', status: 'posted', display_number: 'RCV-000001', partner_id: 's1', occurred_at: ago(5), line_count: 3, lines: [] }];
const move = (id: string, item_id: string) => ({
  id,
  item_id,
  document_id: 'r1',
  document_kind: 'receipt',
  document_number: 'RCV-000001',
  line_id: `l-${id}`,
  occurred_at: ago(5),
  location_from_id: 'SUP',
  location_to_id: 'WH',
  qty_base: '20',
  qty_display: '20',
  uom_code: 'unit',
  reason_code: null,
  reverses_move_id: null,
});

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
}

beforeEach(() => {
  localStorage.clear();
  setFixtures({
    customers,
    suppliers,
    documents: receipts,
    moves: [move('m1', 'i1'), move('m2', 'i2'), move('m3', 'i3')],
    items,
    locations: [
      { id: 'WH', name: 'מחסן', kind: 'internal', is_default: true },
      { id: 'SUP', name: 'ספק', kind: 'external', is_default: false },
    ],
    categories: [],
    reasons: [],
    audit: [],
    shape: { profile: 'basic', capabilities: ['suppliers'], terminology: {} },
  });
});

describe('restockRows', () => {
  it('keeps out and low products, out first, and skips the healthy and unknown', () => {
    const rows = restockRows(['i3', 'i2', 'i1', 'nope'], items);
    expect(rows.map((r) => [r.item.id, r.state])).toEqual([
      ['i1', 'out'],
      ['i2', 'low'],
    ]);
  });
});

describe('byMonth', () => {
  it('splits a newest-first list into month runs', () => {
    const g = byMonth([{ at: '2026-11-20T10:00:00Z' }, { at: '2026-11-02T10:00:00Z' }, { at: '2026-10-15T10:00:00Z' }]);
    expect(g.map((x) => x.items.length)).toEqual([2, 1]);
  });
});

describe('supplier page', () => {
  it('the restock panel links to a receipt with the low products', async () => {
    mount('/suppliers/s1', [{ path: '/suppliers/:id', el: <SupplierPage /> }]);
    expect(await screen.findByRole('heading', { name: 'להזמין שוב מהספק' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /פתח קבלה/ })).toHaveAttribute('href', '/receipts/new?partner=s1&items=i1,i2');
  });

  it('the lead time caption says what the number means, and the details do not repeat it', async () => {
    mount('/suppliers/s1', [{ path: '/suppliers/:id', el: <SupplierPage /> }]);
    expect(await screen.findByText('מה שהספק מתחייב לו')).toBeInTheDocument();
    const details = screen.getByRole('region', { name: 'פרטים' });
    expect(within(details).queryByText('זמן אספקה מוצהר')).toBeNull();
    expect(within(details).queryByText('מצב')).toBeNull();
  });

  it('the timeline is grouped under month headings', async () => {
    mount('/suppliers/s1', [{ path: '/suppliers/:id', el: <SupplierPage /> }]);
    const timeline = await screen.findByRole('list', { name: 'ציר זמן' });
    expect(timeline.querySelector('[data-month]')).not.toBeNull();
  });
});

describe('suppliers list', () => {
  it('an active row gets a receipt button; an inactive one does not', async () => {
    mount('/suppliers', [{ path: '/suppliers', el: <SuppliersPage /> }]);
    expect(await screen.findByRole('button', { name: /^פתח קבלה .*\s?מפלסטופק$/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^פתח קבלה .*\s?מאלפא פלסט$/ })).toBeNull();
  });
});

describe('customer page', () => {
  it('shows the delivery address', async () => {
    mount('/customers/c1', [{ path: '/customers/:id', el: <CustomerPage /> }]);
    expect(await screen.findByRole('heading', { name: 'כתובות למשלוח' })).toBeInTheDocument();
    expect(screen.getByText('ביאליק 35, רמת גן')).toBeInTheDocument();
  });

  it('the details do not repeat the customer kind', async () => {
    mount('/customers/c1', [{ path: '/customers/:id', el: <CustomerPage /> }]);
    const details = await screen.findByRole('region', { name: 'פרטים' });
    expect(within(details).queryByText('סוג')).toBeNull();
  });
});
