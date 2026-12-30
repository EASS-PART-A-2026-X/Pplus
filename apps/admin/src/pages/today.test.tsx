import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeApiClient, setFixtures } from '@/test/fakeApi';
import { renderAt } from '@/test/render';
import { TodayPage } from './today';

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

const items = [mk('out', 'כוס אזלה', '0'), mk('low', 'צלחת נמוכה', '3'), mk('ok', 'מזלג מלא', '200')];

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

const moves = [
  move('a', 'ok', 'receipt', 1, 'EXT', 'WH', '40'),
  move('b', 'low', 'shipment', 2, 'WH', 'CUST', '5'),
  move('c', 'out', 'shipment', 3, 'WH', 'CUST', '4'),
];

const fixtures = () => ({
    items,
    locations: [
      { id: 'WH', name: 'מחסן', kind: 'internal', is_default: true },
      { id: 'EXT', name: 'ספק', kind: 'external', is_default: false },
      { id: 'CUST', name: 'לקוח', kind: 'external', is_default: false },
    ],
    categories: [],
    customers: [],
    suppliers: [],
    reasons: [],
    moves,
    documents: [
      { id: 'dr', kind: 'receipt', status: 'draft', display_number: null, partner_id: null, occurred_at: ago(5), lines: [] },
      { id: 'dp', kind: 'receipt', status: 'posted', display_number: 'RCT-000009', partner_id: null, occurred_at: ago(1), lines: [] },
    ],
    shape: { profile: 'basic', capabilities: [], terminology: {} },
});

beforeEach(() => {
  localStorage.clear();
  setFixtures(fixtures());
});

describe('TodayPage', () => {
  it('shows the day, the queue of items needing action, the stock and the pulse', async () => {
    renderAt('/today', <TodayPage />);
    expect(await screen.findByRole('heading', { level: 1, name: 'היום' })).toBeInTheDocument();
    expect(screen.getByText('דורש טיפול')).toBeInTheDocument();
    expect(screen.getByText('מלאי: המוצרים שזזים הכי הרבה')).toBeInTheDocument();
    expect(screen.getByText('30 הימים האחרונים')).toBeInTheDocument();
    expect(screen.getByText('נרשם לאחרונה')).toBeInTheDocument();
  });

  it('the queue names the product that ran out and the low one', async () => {
    renderAt('/today', <TodayPage />);
    expect((await screen.findAllByText(/כוס אזלה/)).length).toBeGreaterThan(0);
    expect((await screen.findAllByText(/צלחת נמוכה/)).length).toBeGreaterThan(0);
  });

  it('the recent postings feed links to the ledger', async () => {
    renderAt('/today', <TodayPage />);
    expect((await screen.findAllByText(/RCT-000009/)).length).toBeGreaterThan(0);
    expect(screen.getByRole('link', { name: 'כל התנועות' })).toHaveAttribute('href', '/moves');
    expect(screen.getByRole('link', { name: 'לכל המוצרים' })).toHaveAttribute('href', '/items');
  });

  it('the stock table has no standing legend: the (i) popover explains it', async () => {
    renderAt('/today', <TodayPage />);
    expect(await screen.findByRole('button', { name: 'איך לקרוא את הטבלה' })).toBeInTheDocument();
    expect(screen.queryByTestId('stock-legend')).toBeNull();
  });

  it('with no shipments in the window the stock section says so instead of an empty table', async () => {
    const user = userEvent.setup();
    setFixtures({ ...fixtures(), moves: moves.filter((m) => m.document_kind !== 'shipment') });
    renderAt('/today', <TodayPage />);
    const empty = await screen.findByTestId('no-movers');
    expect(empty).toHaveTextContent('לא יצאו משלוחים ב־30 הימים האחרונים');
    expect(document.querySelector('table')).toBeNull();
    await user.click(within(empty).getByRole('button', { name: 'הצג את כל 3 המוצרים' }));
    expect(await screen.findByRole('button', { name: 'הצג רק את המוצרים שזזו' })).toBeInTheDocument();
    expect(document.querySelectorAll('tbody tr')).toHaveLength(3);
  });

  it('has no duplicate quick-create buttons: the header "חדש" menu is the one way in', async () => {
    renderAt('/today', <TodayPage />);
    await screen.findByTestId('queue-tally');
    expect(screen.queryByRole('navigation', { name: 'פעולות מהירות' })).toBeNull();
  });

  it('the queue header counts the morning by urgency', async () => {
    renderAt('/today', <TodayPage />);
    const tally = await screen.findByTestId('queue-tally');
    expect(tally).toHaveTextContent('1 אזלו');
    expect(tally).toHaveTextContent('1 נמוכים');
    expect(tally).toHaveTextContent('1 טיוטה');
    expect(screen.queryByText('מסודר לפי דחיפות')).toBeNull();
  });

  it('the day names are Hebrew and the date is shown', async () => {
    renderAt('/today', <TodayPage />);
    await screen.findByRole('heading', { level: 1 });
    expect(document.body.textContent).toMatch(/יום /);
  });

  it('on a return visit it says what happened since the last visit', async () => {
    localStorage.setItem('pplus.today.visit.v1', JSON.stringify({ since: now - 2 * 86_400_000, seen: now - 2 * 86_400_000 }));
    renderAt('/today', <TodayPage />);
    expect(await screen.findByTestId('since-strip')).toHaveTextContent('מאז שהיית כאן');
  });

  it('the first visit has no "since" line', async () => {
    renderAt('/today', <TodayPage />);
    await screen.findByRole('heading', { level: 1 });
    expect(screen.queryByTestId('since-strip')).toBeNull();
  });

  it('a failed item load shows the error with a retry', async () => {
    fakeApiClient.GET.mockImplementationOnce(() => ({ data: undefined, error: { code: 'x', title: 'נפל' }, response: new Response(null, { status: 500 }) }) as never);
    renderAt('/today', <TodayPage />);
    expect((await screen.findAllByRole('alert')).length).toBeGreaterThan(0);
  });

  it('one retry reloads every failed request of a section once the server is back', async () => {
    // The queue needs items + drafts and the stock table items + history: with the server down
    // both requests of a section fail, and a single click must reload both, not one per click.
    const real = fakeApiClient.GET.getMockImplementation()!;
    let down = true;
    fakeApiClient.GET.mockImplementation(((path: string, opts?: never) =>
      down
        ? { data: undefined, error: { code: 'x', title: 'נפל' }, response: new Response(null, { status: 502 }) }
        : real(path, opts)) as never);
    try {
      const user = userEvent.setup();
      renderAt('/today', <TodayPage />);
      for (const name of ['דורש טיפול', 'מלאי: המוצרים שזזים הכי הרבה']) {
        const section = await screen.findByRole('region', { name });
        await within(section).findByRole('alert');
      }
      down = false;
      for (const name of ['דורש טיפול', 'מלאי: המוצרים שזזים הכי הרבה']) {
        const section = screen.getByRole('region', { name });
        await user.click(within(section).getByRole('button', { name: 'נסה שוב' }));
        await waitFor(() => expect(within(section).queryByRole('alert')).toBeNull());
      }
    } finally {
      fakeApiClient.GET.mockImplementation(real);
    }
  });
});

describe('today: the queue of things to do', () => {
  it('the out-of-stock and low-stock cards each draft a receipt for their items', async () => {
    const user = userEvent.setup();
    const { router } = renderAt('/today', <TodayPage />, [{ path: '/receipts/new', element: <p>קבלה</p> }]);
    const [outBtn] = await screen.findAllByRole('button', { name: 'רשום קבלה' });
    expect(screen.queryByRole('button', { name: 'פתח רשימה' })).toBeNull();
    await user.click(outBtn!);
    await waitFor(() => expect(router.state.location.pathname).toBe('/receipts/new'));
    expect(new URLSearchParams(router.state.location.search).get('items')).toBe('out');
    await router.navigate('/today');
    const buttons = await screen.findAllByRole('button', { name: 'רשום קבלה' });
    await user.click(buttons[buttons.length - 1]!);
    await waitFor(() => expect(router.state.location.pathname).toBe('/receipts/new'));
    expect(new URLSearchParams(router.state.location.search).get('items')).toBe('low');
  });

  it('a card can be snoozed to tomorrow, and the restore button brings it back', async () => {
    const user = userEvent.setup();
    renderAt('/today', <TodayPage />);
    const menu = await screen.findAllByRole('button', { name: 'אפשרויות לכרטיס' });
    await user.click(menu[0]!);
    await user.click(await screen.findByRole('menuitem', { name: /דחה למחר/ }));
    await waitFor(() => expect(screen.getByRole('button', { name: /הצג כרטיס מוסתר אחד/ })).toBeInTheDocument());
    await user.click(screen.getByRole('button', { name: /הצג כרטיס מוסתר אחד/ }));
    await waitFor(() => expect(screen.getAllByRole('button', { name: 'אפשרויות לכרטיס' }).length).toBe(menu.length));
  });
});
