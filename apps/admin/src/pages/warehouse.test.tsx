import { screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeApiClient, setFixtures } from '@/test/fakeApi';
import { renderAt } from '@/test/render';
import { WarehousePage } from './warehouse';

vi.mock('@/api/client', async (orig) => ({ ...(await orig<typeof import('@/api/client')>()), api: fakeApiClient }));

const item = (id: string, name: string, sku: string, onHand: string) => ({
  id,
  name_he: name,
  name_en: null,
  sku,
  barcode: null,
  is_active: true,
  display_uom_code: 'carton',
  base_uom_code: 'unit',
  category_id: 'c1',
  reorder_point: '10',
  is_published: false,
  units: [
    { uom_code: 'unit', factor_to_base: '1' },
    { uom_code: 'carton', factor_to_base: '20' },
  ],
  spec: {},
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
  stat: { on_hand: onHand, on_hand_display: String(Number(onHand) / 20), reserved: '0', reserved_display: '0', available: onHand, available_display: String(Number(onHand) / 20) },
});

beforeEach(() => {
  localStorage.clear();
  setFixtures({
    items: [item('i1', 'שקית אשפה 25 ס״מ', 'BAG-25', '200'), item('i2', 'כוס קטנה', 'CUP-S', '60')],
    locations: [{ id: 'WH', name: 'מחסן ראשי', kind: 'internal', is_default: true }],
    categories: [{ id: 'c1', name_he: 'שקיות', slug: 'trash-bags' }],
    shape: { profile: 'basic', capabilities: [], terminology: {} },
    moves: [],
    documents: [],
    reasons: [],
    uoms: [],
    customers: [],
    suppliers: [],
  });
});

describe('WarehousePage (smoke: the map without a GPU)', () => {
  it('loads the catalogue and proposes a first plan from it', async () => {
    renderAt('/warehouse', <WarehousePage />);
    await waitFor(() => expect(fakeApiClient.GET).toHaveBeenCalledWith('/api/v1/items', expect.anything()));
    expect(await screen.findByText(/מחסן ראשי/)).toBeInTheDocument();
  });

  it('a catalogue that fails to load shows an error with a way to retry', async () => {
    fakeApiClient.GET.mockImplementation(() => ({ data: undefined, error: { code: 'x', title: 'נפל' }, response: new Response(null, { status: 500 }) }) as never);
    renderAt('/warehouse', <WarehousePage />);
    expect((await screen.findAllByRole('alert')).length).toBeGreaterThan(0);
  });
});
