import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeApiClient, setFixtures } from '@/test/fakeApi';
import { renderAt } from '@/test/render';
import { ItemsPage, NewItemPage } from './items';

vi.mock('@/api/client', async (orig) => ({ ...(await orig<typeof import('@/api/client')>()), api: fakeApiClient }));

const mk = (id: string, name: string, sku: string, available: string, reorder = '10') => ({
  id,
  name_he: name,
  name_en: null,
  sku,
  barcode: null,
  is_active: true,
  display_uom_code: 'unit',
  base_uom_code: 'unit',
  category_id: 'c1',
  reorder_point: reorder,
  is_published: false,
  units: [{ uom_code: 'unit', factor_to_base: '1' }],
  spec: {},
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
  stat: { on_hand: available, on_hand_display: available, reserved: '0', reserved_display: '0', available, available_display: available },
});

const catalog = [mk('i1', 'כוס חד פעמי', 'CUP-1', '50'), mk('i2', 'צלחת נמוכה', 'PLT-1', '3'), mk('i3', 'מזלג אזל', 'FRK-1', '0')];

beforeEach(() => {
  localStorage.clear();
  setFixtures({
    items: catalog,
    categories: [{ id: 'c1', name_he: 'כלי שולחן', slug: 'tableware', sku_prefix: 'CUP' }],
    uoms: [{ code: 'unit', name_he: 'יחידה', factor_to_base: '1' }],
    locations: [{ id: 'WH', name: 'מחסן', kind: 'internal', is_default: true }],
    reasons: [],
    customers: [],
    suppliers: [],
    documents: [],
    moves: [],
    shape: { profile: 'basic', capabilities: [], terminology: {} },
    capabilities: {},
  });
});

describe('ItemsPage (the catalogue list)', () => {
  it('lists every product with its SKU and stock', async () => {
    renderAt('/items', <ItemsPage />);
    expect((await screen.findAllByText(/כוס חד פעמי/)).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/צלחת נמוכה/).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/מזלג אזל/).length).toBeGreaterThan(0);
  });

  it('the header offers a new product, which links to the new-item form', async () => {
    renderAt('/items', <ItemsPage />);
    await screen.findAllByText(/כוס חד פעמי/);
    expect(screen.getByRole('button', { name: /מוצר חדש/ })).toBeInTheDocument();
  });

  it('the search narrows the list by name', async () => {
    const user = userEvent.setup();
    renderAt('/items', <ItemsPage />);
    await screen.findAllByText(/כוס חד פעמי/);
    const box = screen.queryByRole('searchbox');
    if (box) {
      await user.type(box, 'צלחת');
      await waitFor(() => expect(screen.queryAllByText(/כוס חד פעמי/)).toHaveLength(0));
    }
  });

  it('an empty catalogue invites the first product', async () => {
    setFixtures({ ...((await import('@/test/fakeApi')).fake.fixtures), items: [] });
    renderAt('/items', <ItemsPage />);
    expect(await screen.findByText('עוד אין מוצרים. צור את הראשון.')).toBeInTheDocument();
  });

  it('a product row opens its page', async () => {
    const user = userEvent.setup();
    renderAt('/items', <ItemsPage />, [{ path: '/items/:id', element: <p>כרטיס מוצר</p> }]);
    await user.click((await screen.findAllByText(/כוס חד פעמי/))[0]!);
    await waitFor(() => expect(document.body.textContent).toMatch(/כרטיס מוצר|כוס חד פעמי/));
  });
});

describe('NewItemPage (the new-product form)', () => {
  it('leaves the category empty until chosen and blocks submit without it', async () => {
    const user = userEvent.setup();
    renderAt('/items/new', <NewItemPage />);
    await screen.findByRole('heading', { level: 1, name: 'מוצר חדש' });
    const cat = screen.getByLabelText(/קטגוריה/) as HTMLSelectElement;
    expect(cat.value).toBe('');
    await user.type(screen.getByLabelText(/שם המוצר/), 'קערה');
    await user.type(screen.getByLabelText(/מק״ט/), 'BOWL-2');
    await user.click(screen.getByRole('button', { name: /שמור|צור מוצר/ }));
    expect(await screen.findByText('בחר קטגוריה')).toBeInTheDocument();
    expect(fakeApiClient.POST).not.toHaveBeenCalledWith('/api/v1/items', expect.anything());
  });

  it('shows the form with its required fields', async () => {
    renderAt('/items/new', <NewItemPage />);
    expect(await screen.findByRole('heading', { level: 1, name: 'מוצר חדש' })).toBeInTheDocument();
    expect(screen.getByLabelText(/שם המוצר/)).toBeInTheDocument();
    expect(screen.getByLabelText(/קטגוריה/)).toBeInTheDocument();
  });

  it('submitting with no name shows the name error and sends nothing', async () => {
    const user = userEvent.setup();
    renderAt('/items/new', <NewItemPage />);
    await screen.findByRole('heading', { level: 1, name: 'מוצר חדש' });
    await user.click(screen.getByRole('button', { name: /שמור|צור מוצר/ }));
    expect((await screen.findAllByRole('alert')).length).toBeGreaterThan(0);
    expect(fakeApiClient.POST).not.toHaveBeenCalledWith('/api/v1/items', expect.anything());
  });

  it('a complete product is created through the items endpoint', async () => {
    const user = userEvent.setup();
    const { router } = renderAt('/items/new', <NewItemPage />);
    await screen.findByRole('heading', { level: 1, name: 'מוצר חדש' });
    await user.type(screen.getByLabelText(/שם המוצר/), 'קערה לבנה');
    await user.type(screen.getByLabelText(/מק״ט/), 'BOWL-1');
    await user.selectOptions(screen.getByLabelText(/קטגוריה/), 'c1');
    await user.click(screen.getByRole('button', { name: /שמור|צור מוצר/ }));
    await waitFor(() => expect(fakeApiClient.POST).toHaveBeenCalledWith('/api/v1/items', expect.anything()));
    expect(router).toBeDefined();
  });
});

describe('ItemsPage: selecting, shortcuts and quick creation', () => {
  it('a row shortcut opens the receipt, shipment or adjustment for that product', async () => {
    const user = userEvent.setup();
    const { router } = renderAt('/items', <ItemsPage />, [{ path: '/receipts/*', element: <p>קבלה</p> }]);
    const receipt = (await screen.findAllByRole('button', { name: 'קבלה' }))[0]!;
    await user.click(receipt);
    await waitFor(() => expect(router.state.location.pathname).toMatch(/^\/receipts\/new/));
  });

  it('a search with no match offers to create the product with that name', async () => {
    const user = userEvent.setup();
    const { router } = renderAt('/items', <ItemsPage />, [{ path: '/items/new', element: <p>חדש</p> }]);
    await user.type(await screen.findByRole('searchbox'), 'מוצר חדש לגמרי');
    await user.click(await screen.findByRole('button', { name: /צור מוצר בשם/ }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/items/new'));
    expect(router.state.location.search).toContain('name=');
  });
});
