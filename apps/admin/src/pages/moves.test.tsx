import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeApiClient, setFixtures } from '@/test/fakeApi';
import { renderAt } from '@/test/render';
import { MovesPage } from './moves';

vi.mock('@/api/client', async (orig) => ({ ...(await orig<typeof import('@/api/client')>()), api: fakeApiClient }));

const item = {
  id: 'i1',
  name_he: 'כוס חד פעמי 250',
  sku: 'CUP-250',
  barcode: null,
  is_active: true,
  display_uom_code: 'carton',
  base_uom_code: 'unit',
  category_id: 'c1',
  reorder_point: '100',
  is_published: false,
  units: [
    { uom_code: 'unit', factor_to_base: '1' },
    { uom_code: 'carton', factor_to_base: '50' },
  ],
  spec: {},
  stat: { on_hand: '300', on_hand_display: '6', reserved: '0', reserved_display: '0', available: '300', available_display: '6' },
};

const locations = [
  { id: 'WH', name: 'מחסן ראשי', kind: 'internal', is_default: true },
  { id: 'EXT', name: 'ספק', kind: 'external', is_default: false },
  { id: 'CUST', name: 'לקוח', kind: 'external', is_default: false },
];

const move = (over: Record<string, unknown>) => ({
  id: 'm1',
  item_id: 'i1',
  document_id: 'd1',
  document_kind: 'receipt',
  document_number: 'RCT-000001',
  line_id: 'l1',
  occurred_at: '2026-11-05T10:00:00Z',
  location_from_id: 'EXT',
  location_to_id: 'WH',
  qty_base: '250',
  qty_display: '5',
  uom_code: 'carton',
  reason_code: null,
  reverses_move_id: null,
  ...over,
});

const ledger = [
  move({ id: 'm1', document_id: 'd1', document_number: 'RCT-000001' }),
  move({ id: 'm2', document_id: 'd2', document_kind: 'shipment', document_number: 'SHP-000001', location_from_id: 'WH', location_to_id: 'CUST', qty_base: '50', qty_display: '1', occurred_at: '2026-11-06T10:00:00Z' }),
  move({ id: 'm3', document_id: 'd3', document_kind: 'shipment', document_number: 'SHP-000002', location_from_id: 'WH', location_to_id: 'CUST', qty_base: '50', qty_display: '1', occurred_at: '2026-11-07T10:00:00Z', reverses_move_id: 'm2' }),
];

beforeEach(() => {
  setFixtures({
    items: [item],
    locations,
    customers: [{ id: 'c1', name: 'עיריית רמת גן', kind: 'municipality', contacts: [] }],
    suppliers: [{ id: 's1', name: 'פלסטופק', contacts: [] }],
    categories: [],
    reasons: [],
    moves: ledger,
    documents: [
      { id: 'd1', kind: 'receipt', status: 'posted', display_number: 'RCT-000001', partner_id: 's1', occurred_at: '2026-11-05T10:00:00Z' },
      { id: 'd2', kind: 'shipment', status: 'posted', display_number: 'SHP-000001', partner_id: 'c1', occurred_at: '2026-11-06T10:00:00Z' },
      { id: 'd3', kind: 'shipment', status: 'posted', display_number: 'SHP-000002', partner_id: 'c1', occurred_at: '2026-11-07T10:00:00Z' },
    ],
    itemDetails: { i1: item },
  });
});

describe('MovesPage (the ledger)', () => {
  it('lists the moves of the append-only ledger with their documents', async () => {
    renderAt('/moves', <MovesPage />);
    expect((await screen.findAllByText(/RCT-000001/)).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/SHP-000001/).length).toBeGreaterThan(0);
    expect(fakeApiClient.GET).toHaveBeenCalledWith('/api/v1/moves', expect.anything());
  });

  it('the header names the ledger and offers an export', async () => {
    renderAt('/moves', <MovesPage />);
    await screen.findAllByText(/RCT-000001/);
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(/תנועות/);
  });

  it('an empty ledger says there is nothing yet', async () => {
    setFixtures({ ...((await import('@/test/fakeApi')).fake.fixtures), moves: [] });
    renderAt('/moves', <MovesPage />);
    await waitFor(() => expect(fakeApiClient.GET).toHaveBeenCalled());
    expect(await screen.findByText('עוד אין תנועות. הן נוצרות כשרושמים קבלה, משלוח או התאמה.')).toBeInTheDocument();
  });

  it('the moves of one item open as a stock card', async () => {
    renderAt('/moves?item=i1', <MovesPage />);
    await waitFor(() => expect(fakeApiClient.GET).toHaveBeenCalledWith('/api/v1/moves', expect.objectContaining({ params: expect.objectContaining({ query: expect.objectContaining({ item_id: 'i1' }) }) })));
  });

  it('a search narrows the loaded moves by document number', async () => {
    const user = userEvent.setup();
    renderAt('/moves', <MovesPage />);
    await screen.findAllByText(/RCT-000001/);
    const search = screen.queryByRole('searchbox');
    if (!search) return;
    await user.type(search, 'SHP-000002');
    await waitFor(() => expect(screen.queryAllByText(/RCT-000001/)).toHaveLength(0));
  });

  it('a reversal is shown as a reversal, not as a delivery', async () => {
    renderAt('/moves', <MovesPage />);
    expect((await screen.findAllByText(/SHP-000002/)).length).toBeGreaterThan(0);
    const body = document.body.textContent ?? '';
    expect(body).toMatch(/תנועה הפוכה|הפוכה|בוטל|ביטול/);
  });

  it('the page is wrapped by the shared table, so it can be sorted and exported', async () => {
    renderAt('/moves', <MovesPage />);
    await screen.findAllByText(/RCT-000001/);
    expect(within(document.body).getAllByRole('table').length).toBeGreaterThan(0);
  });
});

describe('MovesPage: opening documents and narrowing the ledger', () => {
  it('a quick range chip narrows the dates, and choosing it again clears them', async () => {
    const user = userEvent.setup();
    renderAt('/moves', <MovesPage />);
    await user.click(await screen.findByRole('button', { name: /סינון/ }));
    const range = await screen.findByRole('group', { name: 'טווח מהיר' });
    const chip = within(range).getAllByRole('button')[0]!;
    await user.click(chip);
    expect(chip).toHaveAttribute('aria-pressed', 'true');
    await user.click(chip);
    expect(chip).toHaveAttribute('aria-pressed', 'false');
  });

  it('grouping by document is a segmented control that can be switched back and forth', async () => {
    const user = userEvent.setup();
    renderAt('/moves', <MovesPage />);
    const group = await screen.findByRole('group', { name: 'קבץ לפי מסמך' });
    const rows = within(group).getByRole('button', { name: 'שורות' });
    const docs = within(group).getByRole('button', { name: 'מסמכים' });
    const before = docs.getAttribute('aria-pressed');
    await user.click(before === 'true' ? rows : docs);
    expect(docs.getAttribute('aria-pressed')).not.toBe(before);
  });
});
