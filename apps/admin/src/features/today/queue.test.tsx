import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeApiClient, setFixtures } from '@/test/fakeApi';
import { renderAt } from '@/test/render';
import { TodayPage } from '@/pages/today';

vi.mock('@/api/client', async (orig) => ({ ...(await orig<typeof import('@/api/client')>()), api: fakeApiClient }));

const now = Date.now();
const ago = (days: number) => new Date(now - days * 86_400_000).toISOString();
const mk = (id: string, name: string, available: string, reorder = '10') => ({
  id,
  name_he: name,
  name_en: null,
  sku: `SKU-${id}`,
  barcode: null,
  is_active: true,
  display_uom_code: 'unit',
  base_uom_code: 'unit',
  category_id: 'c1',
  reorder_point: reorder,
  is_published: false,
  units: [{ uom_code: 'unit', factor_to_base: '1' }],
  spec: {},
  stat: { on_hand: available, on_hand_display: available, reserved: '0', reserved_display: '0', available, available_display: available },
});
const move = (id: string, itemId: string, kind: string, daysAgo: number, from: string, to: string, qty: string) => ({
  id,
  item_id: itemId,
  document_id: `doc-${id}`,
  document_kind: kind,
  document_number: `X-${id}`,
  line_id: `line-${id}`,
  occurred_at: ago(daysAgo),
  location_from_id: from,
  location_to_id: to,
  qty_base: qty,
  qty_display: qty,
  uom_code: 'unit',
  reason_code: null,
  reverses_move_id: null,
});
const draft = (id: string) => ({ id, kind: 'receipt', status: 'draft', display_number: null, partner_id: null, occurred_at: ago(3), lines: [] });

beforeEach(() => {
  localStorage.clear();
  setFixtures({
    // "fast" ships 300 in 30 days (10/day) and holds 40: four days of cover while above its reorder point.
    items: [mk('low', 'צלחת נמוכה', '3'), mk('fast', 'שקית מהירה', '40')],
    locations: [
      { id: 'WH', name: 'מחסן', kind: 'internal', is_default: true },
      { id: 'CUST', name: 'לקוח', kind: 'external', is_default: false },
    ],
    categories: [],
    customers: [],
    suppliers: [],
    reasons: [],
    moves: [move('a', 'fast', 'shipment', 2, 'WH', 'CUST', '300'), move('b', 'low', 'shipment', 2, 'WH', 'CUST', '5')],
    documents: [draft('d1'), draft('d2'), draft('d3')],
    shape: { profile: 'basic', capabilities: [], terminology: {} },
  });
});

describe('today: the queue warns early and stays short', () => {
  it('warns about an item that empties within a week at the current shipping pace', async () => {
    renderAt('/today', <TodayPage />);
    expect(await screen.findByText('מוצר אחד ייגמר בתוך שבוע')).toBeInTheDocument();
    expect(screen.getByTestId('queue-tally')).toHaveTextContent('1 ייגמרו השבוע');
  });

  it('folds three or more open drafts into one card that opens in place', async () => {
    const user = userEvent.setup();
    renderAt('/today', <TodayPage />);
    expect(await screen.findByText('3 טיוטות ממתינות לרישום')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'בדוק ורשום' })).toBeNull();
    const toggle = screen.getByRole('button', { name: 'הצג טיוטות' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await user.click(toggle);
    expect(screen.getAllByRole('button', { name: 'בדוק ורשום' })).toHaveLength(3);
    expect(screen.getByRole('button', { name: 'הסתר טיוטות' })).toHaveAttribute('aria-expanded', 'true');
  });
});
