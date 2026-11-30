import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeApiClient, setFixtures } from '@/test/fakeApi';
import { renderAt } from '@/test/render';
import { ItemPage } from '@/pages/item';

vi.mock('@/api/client', async (orig) => ({ ...(await orig<typeof import('@/api/client')>()), api: fakeApiClient }));

const ago = (d: number) => new Date(Date.now() - d * 86_400_000).toISOString();

const item = {
  id: 'i1',
  name_he: 'שקית אשפה 25 ס״מ',
  name_en: null,
  sku: 'BAG-25',
  barcode: null,
  is_active: true,
  display_uom_code: 'unit',
  base_uom_code: 'unit',
  category_id: 'c1',
  reorder_point: '40',
  safety_stock: '0',
  lead_time_days: 10,
  is_published: false,
  price_tiers: [],
  units: [{ uom_code: 'unit', factor_to_base: '1' }],
  spec: {},
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
  version: 1,
  stat: { on_hand: '60', on_hand_display: '60', reserved: '0', reserved_display: '0', available: '60', available_display: '60' },
};

const mv = (id: string, kind: string, doc: string, from: string, to: string, qty: string, days: number) => ({
  id,
  item_id: 'i1',
  document_id: doc,
  document_kind: kind,
  document_number: doc.toUpperCase(),
  location_from_id: from,
  location_to_id: to,
  qty_base: qty,
  qty_display: qty,
  occurred_at: ago(days),
  reverses_move_id: null,
  reason_code: null,
});

const load = (it: typeof item) =>
  setFixtures({
    items: [it],
    itemDetails: { i1: it },
    units: { i1: item.units },
    categories: [{ id: 'c1', name_he: 'שקיות', slug: 'bags' }],
    locations: [
      { id: 'WH', name: 'מחסן', kind: 'internal', is_default: true },
      { id: 'OUT', name: 'לקוחות', kind: 'customer', is_default: false },
      { id: 'SUP', name: 'ספקים', kind: 'supplier', is_default: false },
    ],
    customers: [{ id: 'cu1', name: 'עיריית חיפה' }],
    suppliers: [],
    documents: [
      { id: 's1', kind: 'shipment', partner_id: 'cu1', display_number: 'S1' },
      { id: 's2', kind: 'shipment', partner_id: 'cu1', display_number: 'S2' },
      { id: 'r1', kind: 'receipt', partner_id: null, display_number: 'R1' },
    ],
    moves: [
      mv('m1', 'shipment', 's1', 'WH', 'OUT', '30', 5),
      mv('m2', 'shipment', 's2', 'WH', 'OUT', '30', 2),
      mv('m3', 'receipt', 'r1', 'SUP', 'WH', '120', 20),
    ],
    audit: [],
    reasons: [],
    uoms: [],
    shape: { profile: 'basic', capabilities: [], terminology: {} },
  });

beforeEach(() => load(item));

describe('item stock insights', () => {
  it('runway, collapsed KPIs, top customers and the moves filter', async () => {
    renderAt('/items/i1', <ItemPage />, [], undefined, '/items/:id');
    await screen.findByRole('heading', { name: 'שקית אשפה 25 ס״מ' });

    // 60 shipped in 30 days = 2/day; 60 available lasts 30 days; lead 10 → order within 20 days.
    const runway = await screen.findByRole('region', { name: 'כמה זמן המלאי יחזיק' });
    expect(runway).toHaveTextContent('הזמן מהספק עד');

    expect(screen.getByText('אין שריונים, כל המלאי זמין')).toBeInTheDocument();
    expect(screen.queryByText('במלאי · יחידה')).not.toBeInTheDocument();

    const top = await screen.findByRole('region', { name: 'מי לוקח את המוצר' });
    expect(within(top).getByRole('link', { name: 'עיריית חיפה' })).toHaveAttribute('href', '/customers/cu1');

    const chips = await screen.findByRole('group', { name: 'סנן תנועות לפי סוג' });
    await userEvent.click(within(chips).getByRole('button', { name: /קבלות/ }));
    expect(screen.queryAllByRole('link', { name: /^משלוח/ })).toHaveLength(0);
    expect(screen.getByRole('link', { name: /^קבלה/ })).toBeInTheDocument();
  });

  it('keeps "on hand" and "reserved" when something is reserved', async () => {
    const reserved = { ...item, stat: { ...item.stat, reserved: '10', reserved_display: '10', available: '50', available_display: '50' } };
    load(reserved);
    renderAt('/items/i1', <ItemPage />, [], undefined, '/items/:id');
    expect(await screen.findByText('במלאי · יחידה')).toBeInTheDocument();
    expect(screen.getByText('משוריין להזמנות · יחידה')).toBeInTheDocument();
    expect(screen.queryByText('אין שריונים, כל המלאי זמין')).not.toBeInTheDocument();
  });
});
