import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClientProvider } from '@tanstack/react-query';
import { render } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { fakeApiClient, setFixtures } from '@/test/fakeApi';
import { makeClient } from '@/test/render';
import { ItemPage } from './item';

vi.mock('@/api/client', async (orig) => ({ ...(await orig<typeof import('@/api/client')>()), api: fakeApiClient }));

const full = (id: string, name: string, sku: string, available: string) => ({
  id,
  name_he: name,
  name_en: null,
  sku,
  barcode: '7290000011111',
  is_active: true,
  display_uom_code: 'carton',
  base_uom_code: 'unit',
  category_id: 'c1',
  reorder_point: '40',
  is_published: false,
  units: [
    { uom_code: 'unit', factor_to_base: '1' },
    { uom_code: 'carton', factor_to_base: '20' },
  ],
  spec: { size_w_cm: '25', micron: '20', color: 'שחור' },
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
  stat: { on_hand: '200', on_hand_display: '10', reserved: '0', reserved_display: '0', available, available_display: '10' },
});

const iSaved = full('i1', 'שקית אשפה 25 ס״מ', 'BAG-25', '200');

beforeEach(() => {
  localStorage.clear();
  setFixtures({
    items: [iSaved, { ...iSaved, id: 'i2', sku: 'BAG-26' }],
    itemDetails: { i1: iSaved },
    units: { i1: iSaved.units },
    explain: { arithmetic: [{ label_he: 'במלאי', qty_display: '10' }, { label_he: 'משוריין', qty_display: '0' }, { label_he: 'זמין', qty_display: '10' }], reservations: [] },
    categories: [{ id: 'c1', name_he: 'שקיות אשפה', slug: 'trash-bags' }],
    locations: [{ id: 'WH', name: 'מחסן', kind: 'internal', is_default: true }],
    customers: [],
    suppliers: [],
    documents: [],
    moves: [],
    audit: [],
    reasons: [],
    uoms: [],
    shape: { profile: 'basic', capabilities: [], terminology: {} },
  });
});

function mount(path: string) {
  const router = createMemoryRouter([{ path: '/items/:id', element: <ItemPage /> }, { path: '/items', element: <p>מוצרים</p> }], {
    initialEntries: [path],
  });
  render(
    <QueryClientProvider client={makeClient()}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return router;
}

describe('ItemPage (the product card)', () => {
  it('shows the product name and its SKU', async () => {
    mount('/items/i1');
    expect(await screen.findByRole('heading', { name: 'שקית אשפה 25 ס״מ' })).toBeInTheDocument();
    expect(screen.getAllByText('BAG-25').length).toBeGreaterThan(0);
  });

  it('opens on the stock tab, and the tabs are the product sections', async () => {
    mount('/items/i1');
    await screen.findByRole('heading', { name: 'שקית אשפה 25 ס״מ' });
    const list = screen.getByRole('tablist', { name: 'פרטי המוצר' });
    expect(within(list).getByRole('tab', { name: 'מלאי' })).toHaveAttribute('aria-selected', 'true');
    for (const name of ['מפרט', 'יחידות מידה', 'נקודת הזמנה', 'אתר', 'היסטוריה']) {
      expect(within(list).getByRole('tab', { name })).toBeInTheDocument();
    }
  });

  it('the specification tab shows the look and the spec fields', async () => {
    const user = userEvent.setup();
    mount('/items/i1');
    await screen.findByRole('heading', { name: 'שקית אשפה 25 ס״מ' });
    await user.click(screen.getByRole('tab', { name: 'מפרט' }));
    expect(await screen.findByRole('region', { name: 'מראה המוצר' })).toBeInTheDocument();
  });

  it('the units tab shows the unit structure and the converter', async () => {
    const user = userEvent.setup();
    mount('/items/i1');
    await screen.findByRole('heading', { name: 'שקית אשפה 25 ס״מ' });
    await user.click(screen.getByRole('tab', { name: 'יחידות מידה' }));
    expect(await screen.findByRole('heading', { name: 'מבנה היחידות' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'מחשבון המרה' })).toBeInTheDocument();
  });

  it('the reorder tab proposes a reorder point', async () => {
    const user = userEvent.setup();
    mount('/items/i1');
    await screen.findByRole('heading', { name: 'שקית אשפה 25 ס״מ' });
    await user.click(screen.getByRole('tab', { name: 'נקודת הזמנה' }));
    expect(await screen.findByRole('heading', { name: 'הצעה מחושבת' })).toBeInTheDocument();
  });

  it('the history tab loads the item audit log', async () => {
    const user = userEvent.setup();
    mount('/items/i1');
    await screen.findByRole('heading', { name: 'שקית אשפה 25 ס״מ' });
    await user.click(screen.getByRole('tab', { name: 'היסטוריה' }));
    await waitFor(() => expect(fakeApiClient.GET).toHaveBeenCalledWith('/api/v1/audit', expect.anything()));
  });

  it('a product that does not exist says so', async () => {
    mount('/items/zzz');
    await waitFor(() => expect(screen.queryByRole('heading', { name: 'שקית אשפה 25 ס״מ' })).toBeNull());
    expect(await screen.findByText(/המוצר לא נמצא|לא נמצא/)).toBeInTheDocument();
  });
});


describe('ItemPage: moving around and acting on the product', () => {
  it('a product code can be copied to the clipboard', async () => {
    const user = userEvent.setup();
    const writeText = vi.fn(() => Promise.resolve());
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    mount('/items/i1');
    await user.click((await screen.findAllByRole("button", { name: /BAG-25\. העתק/ }))[0]!);
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('BAG-25'));
  });

  it('the stock can be viewed in different ways from its own switch', async () => {
    const user = userEvent.setup();
    mount('/items/i1');
    const tabs = await screen.findByRole('tablist', { name: 'תצוגה' });
    const other = within(tabs).getAllByRole('tab')[1]!;
    await user.click(other);
    expect(other).toHaveAttribute('aria-selected', 'true');
  });
});
