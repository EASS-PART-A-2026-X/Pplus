import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeApiClient, setFixtures } from '@/test/fakeApi';
import { renderAt } from '@/test/render';
import { ShipDock } from './ship-dock';

vi.mock('@/api/client', async (orig) => ({ ...(await orig<typeof import('@/api/client')>()), api: fakeApiClient }));

const item = (id: string, name: string) => ({
  id,
  name_he: name,
  name_en: null,
  sku: `SKU-${id}`,
  barcode: null,
  is_active: true,
  display_uom_code: 'unit',
  base_uom_code: 'unit',
  category_id: 'c1',
  reorder_point: '0',
  is_published: false,
  units: [{ uom_code: 'unit', factor_to_base: '1' }],
  spec: {},
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
  stat: { on_hand: '500', on_hand_display: '500', reserved: '0', reserved_display: '0', available: '500', available_display: '500' },
});

const customer = (id: string, name: string) => ({
  id,
  name,
  kind: 'municipality',
  created_at: '2025-01-10T09:00:00Z',
  updated_at: '2025-01-10T09:00:00Z',
  payment_terms: 'net_30',
  tax_id: null,
  email: null,
  contacts: [{ id: id + '-k', name: 'איש קשר', role: null, phone: null, email: null, is_primary: true }],
  is_active: true,
});

beforeEach(() => {
  setFixtures({
    customers: [customer('c1', 'לקוח אחד'), customer('c2', 'לקוח שני')],
    items: [item('i1', 'שקית אשפה'), item('i2', 'כוס חד פעמי')],
    shape: { profile: 'basic', capabilities: [], terminology: {}, rules: { allow_negative_stock: true, require_approval_before_post: false } },
    documents: [],
    moves: [],
    locations: [{ id: 'WH', name: 'מחסן ראשי', kind: 'internal', is_default: true }],
  } as never);
});

/** Searches for a product and picks the first match, as a person would. */
async function addFirstProduct(user: ReturnType<typeof userEvent.setup>) {
  await user.type(await screen.findByRole('combobox', { name: 'הוסף מוצר למשלוח' }), 'שקית');
  await user.click(await screen.findByRole('option', { name: /שקית/ }));
}

function dock(open = true, customerId: string | null = 'c1') {
  const onOpenChange = vi.fn();
  renderAt('/partners', <ShipDock open={open} customerId={customerId} onOpenChange={onOpenChange} />);
  return { onOpenChange };
}

describe('ShipDock: sending to a customer', () => {
  it('starts with the chosen customer and a product search', async () => {
    dock(true, 'c1');
    expect(await screen.findByRole('combobox', { name: 'הוסף מוצר למשלוח' })).toBeInTheDocument();
    expect(screen.getAllByText(/לקוח אחד/).length).toBeGreaterThan(0);
  });

  it('with no customer chosen, the customers are offered to pick from', async () => {
    dock(true, null);
    expect(await screen.findByRole('listbox', { name: 'לקוחות' })).toBeInTheDocument();
  });

  it('picking a product adds it to the shipment as a line', async () => {
    const user = userEvent.setup();
    dock(true, 'c1');
    await addFirstProduct(user);
    expect(await screen.findByRole('list', { name: 'שורות המשלוח' })).toBeInTheDocument();
  });

  it('a line can be stepped up and down, and removed', async () => {
    const user = userEvent.setup();
    dock(true, 'c1');
    await addFirstProduct(user);
    const lines = await screen.findByRole('list', { name: 'שורות המשלוח' });
    await user.click(within(lines).getByRole('button', { name: 'הוסף אחד' }));
    await user.click(within(lines).getByRole('button', { name: 'הורד אחד' }));
    await user.click(within(lines).getByRole('button', { name: /הסר את/ }));
    await waitFor(() => expect(screen.queryByRole('list', { name: 'שורות המשלוח' })).toBeNull());
  });

  it('sending the shipment creates it on the server', async () => {
    const user = userEvent.setup();
    dock(true, 'c1');
    await addFirstProduct(user);
    await user.click(await screen.findByRole('button', { name: /^רשום/ }));
    await waitFor(() => expect(fakeApiClient.POST).toHaveBeenCalledWith('/api/v1/shipments', expect.anything()));
  });
});
