import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeApiClient, setFixtures } from '@/test/fakeApi';
import { renderAt } from '@/test/render';
import { MovesPage } from '@/pages/moves';

vi.mock('@/api/client', async (orig) => ({ ...(await orig<typeof import('@/api/client')>()), api: fakeApiClient }));

const item = {
  id: 'i1',
  name_he: 'כוס חד פעמי 250',
  sku: 'CUP-250',
  barcode: null,
  is_active: true,
  display_uom_code: 'unit',
  base_uom_code: 'unit',
  category_id: 'c1',
  reorder_point: '10',
  is_published: false,
  units: [{ uom_code: 'unit', factor_to_base: '1' }],
  spec: {},
  stat: { on_hand: '35', on_hand_display: '35', reserved: '0', reserved_display: '0', available: '35', available_display: '35' },
};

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
  qty_base: '50',
  qty_display: '50',
  uom_code: 'unit',
  uom_factor_snapshot: '1',
  reason_code: null,
  reverses_move_id: null,
  ...over,
});

const moves = [
  move({ id: 'm3', document_id: 'd3', document_kind: 'adjustment', document_number: 'ADJ-000001', location_from_id: 'WH', location_to_id: 'LOSS', qty_base: '5', qty_display: '5', occurred_at: '2026-11-07T10:00:00Z' }),
  move({ id: 'm2', document_id: 'd2', document_kind: 'shipment', document_number: 'SHP-000001', location_from_id: 'WH', location_to_id: 'CUST', qty_base: '10', qty_display: '10', occurred_at: '2026-11-06T10:00:00Z' }),
  move({ id: 'm1' }),
];

beforeEach(() => {
  setFixtures({
    items: [item],
    locations: [
      { id: 'WH', name: 'מחסן ראשי', kind: 'internal', is_default: true },
      { id: 'EXT', name: 'ספק', kind: 'supplier', is_default: false },
      { id: 'CUST', name: 'לקוח', kind: 'customer', is_default: false },
      { id: 'LOSS', name: 'פחת', kind: 'external', is_default: false },
    ],
    customers: [],
    suppliers: [],
    categories: [],
    reasons: [],
    moves,
    documents: [],
    itemDetails: { i1: item },
  });
});

/** The quantity cell of the first row that mentions `text`. */
const qtyOf = (text: string) => {
  const row = screen.getAllByRole('row').find((r) => r.textContent?.includes(text))!;
  const col = screen.getAllByRole('columnheader').findIndex((h) => h.textContent?.includes('כמות'));
  return within(row).getAllByRole('cell')[col]!;
};

describe('the moves ledger: balance sum, direction, stock card, export', () => {
  it('the stock card reads as opening + in − out = closing', async () => {
    renderAt('/moves?item=i1', <MovesPage />);
    const eq = await screen.findByTestId('balance-equation');
    // 0 opening, +50 in, −15 out, 35 closing (today's on-hand).
    expect(within(eq).getByTestId('eq-closing')).toHaveTextContent('35');
    expect(eq).toHaveTextContent('+50');
    expect(eq).toHaveTextContent('−15');
    // The sum replaces the in / out / net figures that used to sit in the footer.
    expect(screen.getByTestId('moves-count')).not.toHaveTextContent('נטו');
  });

  it('the "out" chip keeps only what left, and the chip clears it again', async () => {
    const user = userEvent.setup();
    renderAt('/moves', <MovesPage />);
    await screen.findAllByText(/RCT-000001/);
    // The direction chips live in the "סינון" panel.
    await user.click(screen.getByRole('button', { name: /סינון/ }));
    const chips = await screen.findByRole('group', { name: 'כיוון התנועה' });
    await user.click(within(chips).getByRole('button', { name: /יצא/ }));
    await waitFor(() => expect(screen.queryAllByText(/RCT-000001/)).toHaveLength(0));
    expect(screen.getAllByText(/SHP-000001/).length).toBeGreaterThan(0);
    expect(screen.getByLabelText('סינונים פעילים')).toHaveTextContent('כיוון: יצא');
    await user.click(within(chips).getByRole('button', { name: /יצא/ }));
    expect((await screen.findAllByText(/RCT-000001/)).length).toBeGreaterThan(0);
  });

  it("a row opens its product's stock card in place", async () => {
    const user = userEvent.setup();
    renderAt('/moves', <MovesPage />);
    await screen.findAllByText(/RCT-000001/);
    await user.click(screen.getAllByRole('button', { name: /פתח כרטסת/ })[0]!);
    expect(await screen.findByTestId('balance-equation')).toBeInTheDocument();
    // Every row of a card is that product, so the rows no longer offer it.
    expect(screen.queryAllByRole('button', { name: /פתח כרטסת/ })).toHaveLength(0);
  });

  it('export sits in the actions menu, and the base-unit column is gone', async () => {
    const user = userEvent.setup();
    renderAt('/moves', <MovesPage />);
    await screen.findAllByText(/RCT-000001/);
    await user.click(screen.getByRole('button', { name: 'פעולות נוספות' }));
    expect(await screen.findByRole('menuitem', { name: 'ייצוא CSV' })).toBeEnabled();
    expect(screen.queryByRole('columnheader', { name: 'ביחידת בסיס' })).not.toBeInTheDocument();
  });

  it('stock written off by an adjustment is drawn in danger; a shipment is not', async () => {
    renderAt('/moves?group=0', <MovesPage />);
    await screen.findAllByText(/ADJ-000001/);
    expect(qtyOf('ADJ-000001').querySelector('.text-danger')).not.toBeNull();
    expect(qtyOf('SHP-000001').querySelector('.text-danger')).toBeNull();
  });
});
