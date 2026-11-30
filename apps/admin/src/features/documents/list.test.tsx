import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeApiClient, fake, setFixtures } from '@/test/fakeApi';
import { renderAt } from '@/test/render';
import { DocumentsList, MainItems, pinDrafts, TotalQty } from './list';

vi.mock('@/api/client', async (orig) => ({ ...(await orig<typeof import('@/api/client')>()), api: fakeApiClient }));

const ago = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();

const summary = (over: Record<string, unknown>) => ({
  id: 'd',
  kind: 'receipt',
  status: 'posted',
  number: 1,
  display_number: 'RCT-000001',
  external_ref: null,
  occurred_at: ago(2),
  partner_id: 's1',
  line_count: 2,
  ...over,
});

const docs = [
  summary({ id: 'a', display_number: 'RCT-000001', status: 'posted', number: 1, external_ref: 'DN-1' }),
  summary({ id: 'b', display_number: null, number: null, status: 'draft', occurred_at: ago(3) }),
  summary({ id: 'c', display_number: 'RCT-000003', status: 'cancelled', number: 3, partner_id: 's2' }),
];

const fullDoc = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  kind: 'receipt',
  status: 'posted',
  display_number: 'RCT-000001',
  occurred_at: ago(2),
  posted_at: ago(2),
  source: 'manual',
  reason_code: null,
  notes: null,
  lines: [
    { id: `${id}-1`, item_id: 'i1', qty: '40', uom_code: 'carton', qty_base: '800', moves: [{}] },
    { id: `${id}-2`, item_id: 'i2', qty: '5', uom_code: 'unit', qty_base: '5', moves: [{}] },
  ],
  ...over,
});

const i1 = { id: 'i1', name_he: 'שקית אשפה 50×60, 18 מיקרון', sku: 'BAG-50', is_active: true, display_uom_code: 'carton', base_uom_code: 'unit', units: [{ uom_code: 'unit', factor_to_base: '1' }, { uom_code: 'carton', factor_to_base: '20' }], stat: { on_hand: '0', on_hand_display: '0', reserved: '0', reserved_display: '0', available: '0', available_display: '0' }, barcode: null, reorder_point: '0', spec: {}, category_id: 'c', is_published: false, created_at: ago(9), updated_at: ago(9), name_en: null };
const i2 = { ...i1, id: 'i2', name_he: 'כוס', sku: 'CUP-1', display_uom_code: 'unit' };

beforeEach(() => {
  localStorage.clear();
  setFixtures({
    items: [i1, i2],
    itemDetails: { i1, i2 },
    documents: docs,
    documentDetails: { a: fullDoc('a'), b: fullDoc('b', { status: 'draft', display_number: null }), c: fullDoc('c', { status: 'cancelled' }) },
    suppliers: [{ id: 's1', name: 'פלסטופק', is_active: true, contacts: [] }, { id: 's2', name: 'ספקית שנייה', is_active: true, contacts: [] }],
    customers: [{ id: 'c1', name: 'עיריית רמת גן', is_active: true, contacts: [] }],
    reasons: [{ code: 'damage', name_he: 'פגם', is_active: true, requires_note: true }],
    locations: [{ id: 'WH', name: 'מחסן', kind: 'internal', is_default: true }],
    categories: [],
    uoms: [],
    moves: [],
    audit: [],
    shape: { profile: 'basic', capabilities: [], terminology: {}, rules: {} },
  });
});

const list = (kind: 'receipt' | 'shipment' | 'adjustment' = 'receipt', path = '/receipts') =>
  renderAt(path, <DocumentsList kind={kind} />, [{ path: '/documents/:id', element: <p>מסמך</p> }, { path: '/receipts/new', element: <p>קבלה חדשה</p> }], undefined, path);

describe('DocumentsList', () => {
  it('lists the documents with their number, partner, status and totals', async () => {
    list();
    expect((await screen.findAllByText('RCT-000001')).length).toBeGreaterThan(0);
    expect(screen.getAllByText('פלסטופק').length).toBeGreaterThan(0);
    expect(screen.getAllByText('DN-1').length).toBeGreaterThan(0);
  });

  it('drafts are pinned to the top when no column is sorted', async () => {
    list();
    await screen.findAllByText('RCT-000001');
    const rows = document.querySelectorAll('tbody tr');
    expect(rows[0]!.className).toContain('doc-draft');
  });

  it('the summary says how many were posted this month and how many drafts are open', async () => {
    list();
    const s = await screen.findByTestId('list-summary');
    expect(s).toHaveTextContent('החודש');
    expect(s).toHaveTextContent(/טיוטה אחת פתוחה/);
  });

  it('a row opens its document', async () => {
    const user = userEvent.setup();
    const { router } = list();
    await user.click((await screen.findAllByText('RCT-000001'))[0]!);
    await waitFor(() => expect(router.state.location.pathname).toBe('/documents/a'));
  });

  it('the quick status chips narrow the list, and the count of each is shown', async () => {
    const user = userEvent.setup();
    list();
    await screen.findAllByText('RCT-000001');
    await user.click(screen.getByRole('button', { name: /טיוטות/ }));
    await waitFor(() => expect(screen.queryAllByText('RCT-000003')).toHaveLength(0));
    expect(fakeApiClient.GET).toHaveBeenCalledWith('/api/v1/documents', expect.objectContaining({ params: expect.objectContaining({ query: expect.objectContaining({ status: 'draft' }) }) }));
  });

  it('a search by number or partner finds the document', async () => {
    const user = userEvent.setup();
    list();
    await screen.findAllByText('RCT-000001');
    await user.type(screen.getByRole('searchbox'), 'DN-1');
    await waitFor(() => expect(screen.queryAllByText('RCT-000003')).toHaveLength(0));
  });

  it('a search with no match explains it', async () => {
    const user = userEvent.setup();
    list();
    await screen.findAllByText('RCT-000001');
    await user.type(screen.getByRole('searchbox'), 'zzz-no-match');
    expect(await screen.findByText(/אין מסמכים שמתאימים לסינון/)).toBeInTheDocument();
  });

  it('a list with no documents invites the first one', async () => {
    setFixtures({ ...fake.fixtures, documents: [] });
    list();
    expect(await screen.findByText(/עדיין אין קבלות/)).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: /קבלה חדשה/ }).length).toBeGreaterThan(0);
  });

  it('a failed load shows the error with a retry', async () => {
    fake.failures.set('GET /api/v1/documents', { status: 500, body: { title: 'נפל' } });
    list();
    expect((await screen.findAllByRole('alert')).length).toBeGreaterThan(0);
  });

  it('the new-document button navigates to the new form', async () => {
    const user = userEvent.setup();
    const { router } = list();
    await screen.findAllByText('RCT-000001');
    await user.click(screen.getAllByRole('button', { name: /קבלה חדשה/ })[0]!);
    await waitFor(() => expect(router.state.location.pathname).toBe('/receipts/new'));
  });

  it('CSV export is offered in the page menu and downloads the list', async () => {
    const user = userEvent.setup();
    const createUrl = vi.fn(() => 'blob:x');
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: createUrl, revokeObjectURL: vi.fn() }));
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    list();
    await screen.findAllByText('RCT-000001');
    await user.click(screen.getByRole('button', { name: 'פעולות נוספות' }));
    await user.click(await screen.findByRole('menuitem', { name: /ייצוא CSV/ }));
    expect(createUrl).toHaveBeenCalled();
    click.mockRestore();
    vi.unstubAllGlobals();
  });

  it('the partner filter in the popover narrows the list to one supplier', async () => {
    const user = userEvent.setup();
    list();
    await screen.findAllByText('RCT-000001');
    await user.click(screen.getByRole('button', { name: /^סינון/ }));
    await user.selectOptions(await screen.findByRole('combobox', { name: /ספק/ }), 's1');
    await waitFor(() => expect(fakeApiClient.GET).toHaveBeenCalledWith('/api/v1/documents', expect.objectContaining({ params: expect.objectContaining({ query: expect.objectContaining({ partner_id: 's1' }) }) })));
  });

  it('a date preset chip sets the range and shows it as an active filter', async () => {
    const user = userEvent.setup();
    list();
    await screen.findAllByText('RCT-000001');
    await user.click(screen.getByRole('button', { name: /^סינון/ }));
    await user.click(await screen.findByRole('button', { name: 'החודש' }));
    expect(await screen.findByText(/תאריך: החודש/)).toBeInTheDocument();
  });

  it('the from and to dates narrow the range; removing the chip clears them', async () => {
    const user = userEvent.setup();
    list();
    await screen.findAllByText('RCT-000001');
    await user.click(screen.getByRole('button', { name: /^סינון/ }));
    await user.type(await screen.findByLabelText('מתאריך'), '2026-11-01');
    const chip = await screen.findByRole('button', { name: /הסר סינון: תאריך/ });
    await user.click(chip);
    await waitFor(() => expect(screen.queryByRole('button', { name: /הסר סינון: תאריך/ })).toBeNull());
  });

  it('the header states the scope of an adjustment list', async () => {
    list('adjustment', '/adjustments');
    expect(await screen.findByText(/תיקוני יתרה עם סיבה/)).toBeInTheDocument();
  });

  it('an adjustment list shows the reason and the note of each row', async () => {
    setFixtures({ ...fake.fixtures, documents: [summary({ id: 'a', kind: 'adjustment', display_number: 'ADJ-1', partner_id: null })], documentDetails: { a: fullDoc('a', { kind: 'adjustment', reason_code: 'damage', notes: 'נזק במשלוח', lines: [{ id: 'x', item_id: 'i1', qty: '-3', uom_code: 'carton', qty_base: '-60', moves: [] }] }) } });
    list('adjustment', '/adjustments');
    expect((await screen.findAllByText('פגם')).length).toBeGreaterThan(0);
    expect((await screen.findAllByText('נזק במשלוח')).length).toBeGreaterThan(0);
  });

  it('a shipment list names the customer and its external order', async () => {
    setFixtures({ ...fake.fixtures, documents: [summary({ id: 'a', kind: 'shipment', display_number: 'SHP-1', partner_id: 'c1', external_ref: 'PO-9' })], documentDetails: { a: fullDoc('a', { kind: 'shipment' }) } });
    list('shipment', '/shipments');
    expect((await screen.findAllByText('עיריית רמת גן')).length).toBeGreaterThan(0);
    expect((await screen.findAllByText('PO-9')).length).toBeGreaterThan(0);
  });

  it('the status-only empty result says so', async () => {
    const user = userEvent.setup();
    setFixtures({ ...fake.fixtures, documents: [summary({ id: 'a', status: 'posted' })], documentDetails: { a: fullDoc('a') } });
    list();
    await screen.findAllByText('RCT-000001');
    await user.click(screen.getByRole('button', { name: /טיוטות/ }));
    expect(await screen.findByText(/אין מסמכים במצב הזה/)).toBeInTheDocument();
  });
});

describe('list cells and helpers', () => {
  it('pinDrafts moves open drafts first and keeps the rest in order', () => {
    const rows = [
      { id: 1, status: 'posted' as const },
      { id: 2, status: 'draft' as const },
      { id: 3, status: 'draft' as const },
      { id: 4, status: 'cancelled' as const },
    ];
    expect(pinDrafts(rows).map((r) => r.id)).toEqual([2, 3, 1, 4]);
  });

  it('the main item is shown with how many other items the document has', () => {
    const doc = fullDoc('x') as never;
    const { container } = require('@testing-library/react').render(<MainItems doc={doc} items={new Map([['i1', i1 as never]])} />);
    expect(container).toHaveTextContent('נוספים');
  });

  it('a document with no lines says so in the items cell', () => {
    const { container } = require('@testing-library/react').render(<MainItems doc={fullDoc('x', { lines: [] }) as never} items={new Map()} />);
    expect(container).toHaveTextContent('אין שורות');
  });

  it('the totals sum each unit, and shows at most three with the rest counted', () => {
    const lines = [
      { id: 'a', item_id: 'i', qty: '2', uom_code: 'u1', qty_base: '2', moves: [] },
      { id: 'b', item_id: 'i', qty: '3', uom_code: 'u1', qty_base: '3', moves: [] },
      { id: 'c', item_id: 'i', qty: '1', uom_code: 'u2', qty_base: '1', moves: [] },
      { id: 'd', item_id: 'i', qty: '1', uom_code: 'u3', qty_base: '1', moves: [] },
      { id: 'e', item_id: 'i', qty: '1', uom_code: 'u4', qty_base: '1', moves: [] },
    ];
    const { container } = require('@testing-library/react').render(<TotalQty doc={fullDoc('t', { lines }) as never} />);
    expect(container).toHaveTextContent('5');
    expect(container).toHaveTextContent('+1');
  });

  it('an adjustment that only removes stock is totalled with a minus sign, and one that only adds with a plus', () => {
    const minus = require('@testing-library/react').render(<TotalQty doc={fullDoc('m', { kind: 'adjustment', lines: [{ id: 'a', item_id: 'i', qty: '-2', uom_code: 'unit', qty_base: '-2', moves: [] }] }) as never} />);
    expect(minus.container).toHaveTextContent('−2');
    const plus = require('@testing-library/react').render(<TotalQty doc={fullDoc('p', { kind: 'adjustment', lines: [{ id: 'a', item_id: 'i', qty: '2', uom_code: 'unit', qty_base: '2', moves: [] }] }) as never} />);
    expect(plus.container).toHaveTextContent('+2');
  });

  it('a document without quantities shows a dash', () => {
    const { container } = require('@testing-library/react').render(<TotalQty doc={fullDoc('z', { lines: [] }) as never} />);
    expect(container).toHaveTextContent('—');
  });

  it('within a summary row the per-row figures stay inside their table', async () => {
    list();
    const table = await screen.findByRole('table', { name: 'קבלות' });
    expect(within(table).getAllByRole('row').length).toBeGreaterThan(1);
  });
});
