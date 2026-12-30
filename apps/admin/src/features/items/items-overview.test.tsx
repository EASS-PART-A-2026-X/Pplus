import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { toast } from 'sonner';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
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

describe('the receipt for everything to order', () => {
  // More than one server page of 200: every one runs out in 5 days, beside one low and one idle product.
  const soonIds = Array.from({ length: 230 }, (_, i) => `s${i}`);
  const receiptIds = (search: string) => new URLSearchParams(search).get('items')?.split(',') ?? [];
  const all = { name: `צור קבלה ל־${soonIds.length + 1} המוצרים` };
  beforeEach(() => {
    fake.fixtures.items = [
      ...soonIds.map((id, i) => mk(id, `שקית ${i + 1}`, `S-${i + 1}`, '50')),
      mk('low', 'שקית נמוכה', 'LOW', '3'),
      mk('idle', 'שקית שלא זזה', 'IDLE', '50'),
    ];
    fake.fixtures.moves = soonIds.map((id) => ({
      id: `m-${id}`,
      item_id: id,
      document_kind: 'shipment',
      qty_base: '300',
      qty_display: '300',
      location_from_id: 'WH',
      location_to_id: 'CUST',
      occurred_at: new Date(Date.now() - 86_400_000).toISOString(),
    }));
  });
  const ends: (() => void)[] = [];
  afterEach(() => ends.splice(0).forEach((end) => end()));
  /** Every matching GET answers 503 until `end()`; `hits` counts them. */
  const outage = (down: (path: string, q?: { page?: number; stock_state?: string[] }) => boolean) => {
    // `GET` is a mock already: keep its own implementation, since calling `GET` itself would come back here.
    const answer = vi.mocked(fakeApiClient.GET).getMockImplementation() as unknown as (...a: unknown[]) => unknown;
    const o = { hits: 0, end: () => void vi.mocked(fakeApiClient.GET).mockImplementation(answer as never) };
    ends.push(o.end);
    vi.mocked(fakeApiClient.GET).mockImplementation(((path: string, opts?: { params?: { query?: object } }) => {
      if (!down(path, opts?.params?.query)) return answer(path, opts);
      o.hits += 1;
      return { data: undefined, error: { code: 'server.unavailable', title: 'x' }, response: new Response(null, { status: 503 }) };
    }) as never);
    return o;
  };

  it('counts and collects every product that runs out within two weeks, not only the first 50', async () => {
    const user = userEvent.setup();
    const { router } = renderAt('/items', <ItemsPage />);
    const button = await screen.findByRole('button', all);
    expect(screen.getByRole('list', { name: 'ייגמר בשבועיים הקרובים' })).toHaveTextContent('ועוד 226');
    await user.click(button);
    await waitFor(() => expect(router.state.location.pathname).toBe('/receipts/new'));
    expect(receiptIds(router.state.location.search).sort()).toEqual(['low', ...soonIds].sort());
  });

  it('a failed load on the way to the receipt is reported, and no shorter receipt opens', async () => {
    const user = userEvent.setup();
    const error = vi.spyOn(toast, 'error').mockClear();
    const { router } = renderAt('/items', <ItemsPage />);
    const button = await screen.findByRole('button', all);
    // The healthy products' second page fails: the first 200 are not enough.
    const page2 = outage((path, q) => path === '/api/v1/items' && q?.page === 2 && Boolean(q.stock_state?.includes('ok')));
    await user.click(button);
    await waitFor(() => expect(error).toHaveBeenCalledWith('טעינת המוצרים נכשלה. בדוק את החיבור ונסה שוב.'));
    expect(page2.hits).toBe(1);
    expect(router.state.location.pathname).toBe('/items');
  });

  it.each(['/api/v1/moves', '/api/v1/locations'])('without %s the forecast says it failed and the receipt waits for a retry', async (path) => {
    const user = userEvent.setup();
    const down = outage((p) => p === path);
    renderAt('/items', <ItemsPage />);
    expect(await screen.findByText(/לא ניתן לחשב מה ייגמר בשבועיים הקרובים/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'צור קבלה' })).toBeDisabled();
    down.end();
    await user.click(screen.getByRole('button', { name: 'נסה שוב' }));
    expect(await screen.findByRole('button', all)).toBeEnabled();
  });
});
