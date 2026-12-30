import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fake, fakeApiClient, setFixtures } from '@/test/fakeApi';
import { renderAt } from '@/test/render';
import { ItemsPage, NewItemPage } from '@/pages/items';

vi.mock('@/api/client', async (orig) => ({ ...(await orig<typeof import('@/api/client')>()), api: fakeApiClient }));

const mk = (id: string, name: string, sku: string, available: string, spec: Record<string, string> = {}) => ({
  id,
  name_he: name,
  name_en: null,
  sku,
  barcode: null,
  is_active: true,
  display_uom_code: 'unit',
  base_uom_code: 'unit',
  category_id: 'c1',
  reorder_point: '10',
  is_published: false,
  units: [{ uom_code: 'unit', factor_to_base: '1' }],
  spec,
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
  stat: { on_hand: available, on_hand_display: available, reserved: '0', reserved_display: '0', available, available_display: available },
});

beforeEach(() => {
  setFixtures({
    items: [
      mk('i1', 'שקית אשפה 75×90', 'BAG-1', '50', { size_w_cm: '75', size_h_cm: '90', micron: '28' }),
      mk('i2', 'שקית נמוכה', 'BAG-2', '3'),
      mk('i3', 'שקית אזלה', 'BAG-3', '0'),
    ],
    categories: [{ id: 'c1', name_he: 'שקיות', slug: 'bags', sku_prefix: 'BAG' }],
    uoms: [
      { code: 'unit', name_he: 'יחידה', factor_to_base: '1' },
      { code: 'carton', name_he: 'קרטון', factor_to_base: '1' },
    ],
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

describe('items list overview', () => {
  it('the health bar counts each state and filters to one', async () => {
    const user = userEvent.setup();
    renderAt('/items', <ItemsPage />);
    await screen.findAllByText(/שקית נמוכה/);
    const out = await screen.findByRole('button', { name: /אזל\s*1/ });
    await user.click(out);
    await waitFor(() => expect(screen.queryAllByText(/שקית נמוכה/)).toHaveLength(0));
    expect(out).toHaveAttribute('aria-pressed', 'true');
  });

  it('keeps the keyboard shortcuts in a toolbar popover, not a sentence under the table', async () => {
    const user = userEvent.setup();
    renderAt('/items', <ItemsPage />);
    await screen.findAllByText(/שקית נמוכה/);
    expect(screen.queryByText(/J\/K לדפדוף/)).toBeNull();
    await user.click(screen.getByRole('button', { name: /קיצורים/ }));
    expect(await screen.findByText('פותח את כרטיס המוצר')).toBeInTheDocument();
  });
});

describe('new item form', () => {
  it('starts with the product name; copying from an existing product opens on demand', async () => {
    renderAt('/items/new', <NewItemPage />);
    expect(await screen.findByRole('button', { name: 'שכפל ממוצר קיים' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'בחר מוצר לשכפול' })).toBeNull();
  });

  it('warns about a product of the same size, either way round', async () => {
    const user = userEvent.setup();
    renderAt('/items/new', <NewItemPage />);
    await user.type(await screen.findByLabelText('רוחב (ס״מ)'), '90');
    await user.type(screen.getByLabelText('אורך (ס״מ)'), '75');
    expect(await screen.findByText(/כבר יש מוצר אחד במידה/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'שכפל ממנו' })).toBeInTheDocument();
  });

  it('offers one button per larger unit that can still be added', async () => {
    const user = userEvent.setup();
    renderAt('/items/new', <NewItemPage />);
    const add = await screen.findByRole('group', { name: 'הוסף יחידה גדולה יותר' });
    await user.click(await screen.findByRole('button', { name: 'קרטון' }));
    expect(screen.getByLabelText('יחידה 2')).toHaveValue('carton');
    expect(add).not.toBeInTheDocument();
  });
});

describe('items list over more than one server page (IF6)', () => {
  const dataRows = () => document.querySelectorAll('tr[data-row]').length;
  beforeEach(() => {
    fake.fixtures.items = Array.from({ length: 60 }, (_, i) => mk(`p${i}`, `שקית ${i + 1}`, `P-${i + 1}`, '50', { micron: '28' }));
  });

  it('loads 50 rows, and "הצג עוד" adds the rest', async () => {
    const user = userEvent.setup();
    renderAt('/items', <ItemsPage />);
    await waitFor(() => expect(dataRows()).toBe(50));
    await user.click(await screen.findByRole('button', { name: 'הצג עוד 10' }));
    await waitFor(() => expect(dataRows()).toBe(60));
    expect(screen.queryByRole('button', { name: /הצג עוד/ })).not.toBeInTheDocument();
  });

  it('"select all" on an option takes every match, loaded or not', async () => {
    const user = userEvent.setup();
    renderAt('/items', <ItemsPage />);
    await waitFor(() => expect(dataRows()).toBe(50));
    await user.click(await screen.findByRole('button', { name: /^עובי/ }));
    await user.click(await screen.findByRole('button', { name: 'בחר את כל המוצרים: בינוני' }));
    expect(await screen.findByRole('toolbar', { name: 'פעולות על הבחירה' })).toHaveTextContent('60');
  });
});
