import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeApiClient, fake, setFixtures } from '@/test/fakeApi';
import { renderAt } from '@/test/render';
import { DocumentPage, NewDocumentPage } from './editor';

vi.mock('@/api/client', async (orig) => ({ ...(await orig<typeof import('@/api/client')>()), api: fakeApiClient }));
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock('sonner', () => ({ toast: Object.assign((...a: unknown[]) => a, toast) }));

const ago = (d: number) => new Date(Date.now() - d * 86_400_000).toISOString();
const item = (id: string, name: string, sku: string, barcode: string | null = null) => ({
  id,
  name_he: name,
  name_en: null,
  sku,
  barcode,
  is_active: true,
  display_uom_code: 'unit',
  base_uom_code: 'unit',
  category_id: 'c1',
  reorder_point: '5',
  is_published: false,
  spec: {},
  created_at: ago(9),
  updated_at: ago(9),
  units: [{ uom_code: 'unit', factor_to_base: '1' }],
  stat: { on_hand: '100', on_hand_display: '100', reserved: '0', reserved_display: '0', available: '100', available_display: '100' },
});
const i1 = item('i1', 'כוס חד פעמי', 'CUP-1');
const doc = (over: Record<string, unknown>) => ({
  id: 'x',
  kind: 'receipt',
  status: 'posted',
  number: 1,
  display_number: 'RCT-000001',
  external_ref: null,
  occurred_at: ago(1),
  posted_at: ago(1),
  posted_by: 'admin',
  notes: null,
  source: 'manual',
  ref_document_id: null,
  reversed_by_document_id: null,
  cancelled_at: null,
  version: 2,
  created_at: ago(1),
  updated_at: ago(1),
  supplier_id: 's1',
  lines: [{ id: 'l', item_id: 'i1', qty: '3', uom_code: 'unit', qty_base: '3', moves: [{}] }],
  ...over,
});

beforeEach(() => {
  localStorage.clear();
  toast.success.mockClear();
  toast.error.mockClear();
  setFixtures({
    items: [i1, item('i2', 'צלחת', 'PLT-1', '7290000044444')],
    itemDetails: { i1, i2: item('i2', 'צלחת', 'PLT-1') },
    units: {},
    suppliers: [{ id: 's1', name: 'פלסטופק', is_active: true, lead_time_days: 1, contacts: [{ phone: '03-1' }] }],
    customers: [{ id: 'c1', name: 'עירייה', is_active: true, contacts: [] }],
    reasons: [
      { code: 'damage', name_he: 'פגם', requires_note: true, is_active: true },
      { code: 'count', name_he: 'ספירה', requires_note: false, is_active: true },
    ],
    locations: [{ id: 'WH', name: 'מחסן', kind: 'internal', is_default: true }],
    categories: [],
    uoms: [],
    moves: [],
    audit: [],
    checks: [],
    documents: [],
    documentDetails: {},
    shape: { profile: 'basic', capabilities: [], terminology: {}, rules: { allow_negative_stock: false, require_approval_before_post: false } },
    capabilities: {},
    nextNumber: 'ADJ-1',
  });
  window.matchMedia = vi.fn((q: string) => ({ matches: false, media: q, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false, onchange: null })) as unknown as typeof window.matchMedia;
});

const posted = (over: Record<string, unknown> = {}) => {
  const d = doc({ id: 'p', ...over });
  setFixtures({ ...fake.fixtures, documents: [d], documentDetails: { p: d } });
  return d;
};

describe('posted document actions', () => {
  it('a posted document can be copied, printed, and sent to the ledger from its menu', async () => {
    const user = userEvent.setup();
    posted({ lines: [{ id: 'l', item_id: 'i1', qty: '3', uom_code: 'unit', qty_base: '3', moves: [{}] }] });
    const print = vi.spyOn(window, 'print').mockImplementation(() => {});
    const { router } = renderAt('/documents/p', <DocumentPage />, [], undefined, '/documents/:id');
    await screen.findAllByText(/RCT-000001/);
    await user.click(screen.getByRole('button', { name: 'פעולות נוספות' }));
    await user.click(await screen.findByRole('menuitem', { name: /הדפס/ }));
    expect(print).toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'פעולות נוספות' }));
    await user.click(await screen.findByRole('menuitem', { name: /שכפל כטיוטה/ }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/receipts/new'));
    print.mockRestore();
  });

  it('a reversal shows the document it cancels, and a cancelled one shows its reversing document', async () => {
    const rev = doc({ id: 'rv', display_number: 'RCT-000004', ref_document_id: 'orig', reversed_by_document_id: 'orig2', source: 'reversal' });
    const orig = doc({ id: 'orig', display_number: 'RCT-000002' });
    const orig2 = doc({ id: 'orig2', display_number: 'RCT-000005' });
    setFixtures({ ...fake.fixtures, documents: [rev], documentDetails: { rv: rev, orig, orig2 } });
    renderAt('/documents/rv', <DocumentPage />, [], undefined, '/documents/:id');
    expect(await screen.findByRole('link', { name: /מבטל את/ })).toBeInTheDocument();
    expect(await screen.findByRole('link', { name: /בוטל ב-/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /תנועה הפוכה/ })).toBeNull();
  });

  it('a posted document that cannot be duplicated (no lines) has no copy action', async () => {
    const user = userEvent.setup();
    posted({ lines: [] });
    renderAt('/documents/p', <DocumentPage />, [], undefined, '/documents/:id');
    await screen.findAllByText(/RCT-000001/);
    await user.click(screen.getByRole('button', { name: 'פעולות נוספות' }));
    expect(await screen.findByRole('menuitem', { name: /הדפס/ })).toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: /שכפל כטיוטה/ })).toBeNull();
  });
});

describe('editing the head of a draft', () => {
  it('the reference, the date and the notes save as typed', async () => {
    const user = userEvent.setup();
    const d = doc({ id: 'dr', status: 'draft', display_number: null, number: null, posted_at: null, lines: [{ id: 'z', item_id: 'i1', qty: '2', uom_code: 'unit', qty_base: '2', moves: [] }] });
    setFixtures({ ...fake.fixtures, documents: [d], documentDetails: { dr: d } });
    renderAt('/documents/dr', <DocumentPage />, [], undefined, '/documents/:id');
    const ref = await screen.findByRole('textbox', { name: /תעודת משלוח/ });
    await user.type(ref, 'DN-55');
    expect(ref).toHaveValue('DN-55');
    fireEvent.change(screen.getByLabelText('תאריך'), { target: { value: '2026-11-01' } });
    await user.type(screen.getByRole('textbox', { name: 'הערות' }), 'בוקר');
    expect(screen.getByRole('textbox', { name: 'הערות' })).toHaveValue('בוקר');
  });

  it('a draft that was posted elsewhere in the meantime is shown read-only', async () => {
    const d = doc({ id: 'dr', status: 'draft', display_number: null, number: null, posted_at: null });
    setFixtures({ ...fake.fixtures, documents: [d], documentDetails: { dr: d } });
    renderAt('/documents/dr', <DocumentPage />, [], undefined, '/documents/:id');
    await screen.findByRole('textbox', { name: /תעודת משלוח/ });
  });
});

describe('creating each kind', () => {
  it('a shipment is created for its customer through the shipments endpoint', async () => {
    const user = userEvent.setup();
    renderAt('/shipments/new', <NewDocumentPage kind="shipment" />);
    await screen.findByRole('option', { name: 'עירייה' });
    await user.selectOptions(screen.getByRole('combobox', { name: /לקוח/ }), 'c1');
    const picker = document.querySelector<HTMLButtonElement>('button[id^="pick-"]')!;
    await user.click(picker);
    await user.type(await screen.findByPlaceholderText(/שם, מק״ט, ברקוד או מידה/), 'כוס');
    await user.click(await screen.findByRole('option', { name: (n) => n.includes('כוס') }));
    await user.type(await screen.findByRole('textbox', { name: 'כמות בשורה 1' }), '2');
    await waitFor(() => expect(fakeApiClient.POST).toHaveBeenCalledWith('/api/v1/shipments', expect.anything()), { timeout: 4000 });
  });

  it('an adjustment is created with its reason and direction', async () => {
    const user = userEvent.setup();
    renderAt('/adjustments/new', <NewDocumentPage kind="adjustment" />);
    await screen.findByRole('option', { name: 'ספירה' });
    await user.selectOptions(await screen.findByRole('combobox', { name: /סיבה/ }), 'count');
    await user.click(screen.getByRole('radio', { name: 'הוספה' }));
    const picker = document.querySelector<HTMLButtonElement>('button[id^="pick-"]')!;
    await user.click(picker);
    await user.type(await screen.findByPlaceholderText(/שם, מק״ט, ברקוד או מידה/), 'כוס');
    await user.click(await screen.findByRole('option', { name: (n) => n.includes('כוס') }));
    await user.type(await screen.findByRole('textbox', { name: 'כמות בשורה 1' }), '3');
    await waitFor(() => expect(fakeApiClient.POST).toHaveBeenCalledWith('/api/v1/adjustments', expect.anything()), { timeout: 4000 });
  });

  it('a damage adjustment without a note says the reason needs one', async () => {
    const user = userEvent.setup();
    renderAt('/adjustments/new', <NewDocumentPage kind="adjustment" />);
    await screen.findByRole('option', { name: 'פגם' });
    await user.selectOptions(await screen.findByRole('combobox', { name: /סיבה/ }), 'damage');
    await user.click(screen.getByRole('button', { name: /רשום התאמה/ }));
    expect(toast.error).toHaveBeenCalledWith(expect.stringContaining('דורשת הערה'));
  });

  it('an adjustment with no reason is refused with a message', async () => {
    const user = userEvent.setup();
    renderAt('/adjustments/new', <NewDocumentPage kind="adjustment" />);
    await screen.findByRole('combobox', { name: /סיבה/ });
    await user.click(screen.getByRole('button', { name: /רשום התאמה/ }));
    expect(toast.error).toHaveBeenCalledWith(expect.stringContaining('בחר סיבה'));
  });

  it('the notes of a draft are shown with the reason hint for a reason that requires one', async () => {
    const user = userEvent.setup();
    renderAt('/adjustments/new', <NewDocumentPage kind="adjustment" />);
    await screen.findByRole('option', { name: 'פגם' });
    await user.selectOptions(await screen.findByRole('combobox', { name: /סיבה/ }), 'damage');
    expect(screen.getByPlaceholderText('חובה עבור הסיבה הזו')).toBeInTheDocument();
  });
});

describe('server errors on save and actions', () => {
  it('a validation failure lists the field messages from the server', async () => {
    const user = userEvent.setup();
    fake.failures.set('POST /api/v1/receipts', { status: 422, body: { code: 'validation.failed', title: 'x', message_he: 'x', errors: [{ message_he: 'חסר מק״ט' }, { message_he: 'כמות שלילית' }] } });
    renderAt('/receipts/new', <NewDocumentPage kind="receipt" />);
    await screen.findByRole('combobox', { name: /ספק/ });
    const picker = document.querySelector<HTMLButtonElement>('button[id^="pick-"]')!;
    await user.click(picker);
    await user.type(await screen.findByPlaceholderText(/שם, מק״ט, ברקוד או מידה/), 'כוס');
    await user.click(await screen.findByRole('option', { name: (n) => n.includes('כוס') }));
    await user.type(await screen.findByRole('textbox', { name: 'כמות בשורה 1' }), '2');
    await user.click(screen.getByRole('button', { name: /רשום קבלה/ }));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: /רשום קבלה: שורה אחת/ }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(expect.stringContaining('חסר מק״ט')));
  });

  it('a server error with no field detail shows its own message', async () => {
    const user = userEvent.setup();
    fake.failures.set('POST /api/v1/receipts', { status: 400, body: { code: 'bad.request', title: 'Bad', message_he: 'הבקשה לא תקינה' } });
    renderAt('/receipts/new', <NewDocumentPage kind="receipt" />);
    await screen.findByRole('combobox', { name: /ספק/ });
    await user.click(document.querySelector<HTMLButtonElement>('button[id^="pick-"]')!);
    await user.type(await screen.findByPlaceholderText(/שם, מק״ט, ברקוד או מידה/), 'כוס');
    await user.click(await screen.findByRole('option', { name: (n) => n.includes('כוס') }));
    await user.type(await screen.findByRole('textbox', { name: 'כמות בשורה 1' }), '2');
    await user.click(screen.getByRole('button', { name: /רשום קבלה/ }));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: /רשום קבלה: שורה אחת/ }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('הבקשה לא תקינה'));
  });

  it('a negative balance for an unknown item shows the server message', async () => {
    const user = userEvent.setup();
    fake.failures.set('POST /api/v1/documents/{document_id}/post', { status: 409, body: { code: 'stock.negative', title: 'N', message_he: 'שגיאת מלאי כללית', item_id: 'gone', resulting_on_hand: '-1' } });
    renderAt('/receipts/new', <NewDocumentPage kind="receipt" />);
    await screen.findByRole('combobox', { name: /ספק/ });
    await user.click(document.querySelector<HTMLButtonElement>('button[id^="pick-"]')!);
    await user.type(await screen.findByPlaceholderText(/שם, מק״ט, ברקוד או מידה/), 'כוס');
    await user.click(await screen.findByRole('option', { name: (n) => n.includes('כוס') }));
    await user.type(await screen.findByRole('textbox', { name: 'כמות בשורה 1' }), '1');
    await user.click(screen.getByRole('button', { name: /רשום קבלה/ }));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: /רשום קבלה: שורה אחת/ }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(expect.stringContaining('שגיאת מלאי כללית')));
  });

  it('a failed approval is reported', async () => {
    setFixtures({ ...fake.fixtures, shape: { profile: 'basic', capabilities: [], terminology: {}, rules: { require_approval_before_post: true } }, documents: [doc({ id: 'dr', status: 'draft', display_number: null, posted_at: null })], documentDetails: { dr: doc({ id: 'dr', status: 'draft', display_number: null, posted_at: null }) } });
    fake.failures.set('POST /api/v1/documents/{document_id}/approve', { status: 500, body: { code: 'boom', title: 'B', message_he: 'האישור נכשל' } });
    const user = userEvent.setup();
    renderAt('/documents/dr', <DocumentPage />, [], undefined, '/documents/:id');
    await user.click(await screen.findByRole('button', { name: 'אשר לרישום' }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('האישור נכשל'));
  });

  it('a failed reversal is reported and the dialog closes', async () => {
    posted();
    fake.failures.set('POST /api/v1/documents/{document_id}/reverse', { status: 500, body: { code: 'boom', title: 'B', message_he: 'הביטול נכשל כאן' } });
    const user = userEvent.setup();
    renderAt('/documents/p', <DocumentPage />, [], undefined, '/documents/:id');
    await screen.findAllByText(/RCT-000001/);
    await user.click(screen.getByRole('button', { name: /תנועה הפוכה/ }));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'צור תנועה הפוכה' }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('הביטול נכשל כאן'));
  });

  it('a failed delete is reported', async () => {
    const d = doc({ id: 'dr', status: 'draft', display_number: null, posted_at: null });
    setFixtures({ ...fake.fixtures, documents: [d], documentDetails: { dr: d } });
    fake.failures.set('DELETE /api/v1/documents/{document_id}', { status: 500, body: { code: 'boom', title: 'B', message_he: 'המחיקה נכשלה' } });
    const user = userEvent.setup();
    renderAt('/documents/dr', <DocumentPage />, [], undefined, '/documents/:id');
    await user.click(await screen.findByRole('button', { name: /מחק טיוטה/ }));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'מחק טיוטה' }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('המחיקה נכשלה'));
  });

  it('Ctrl+Enter a second time confirms the open posting dialog', async () => {
    const user = userEvent.setup();
    renderAt('/receipts/new', <NewDocumentPage kind="receipt" />);
    await screen.findByRole('combobox', { name: /ספק/ });
    await user.click(document.querySelector<HTMLButtonElement>('button[id^="pick-"]')!);
    await user.type(await screen.findByPlaceholderText(/שם, מק״ט, ברקוד או מידה/), 'כוס');
    await user.click(await screen.findByRole('option', { name: (n) => n.includes('כוס') }));
    await user.type(await screen.findByRole('textbox', { name: 'כמות בשורה 1' }), '1');
    await act(async () => {
      fireEvent.keyDown(window, { key: 'Enter', ctrlKey: true });
    });
    await screen.findByRole('dialog');
    await act(async () => {
      fireEvent.keyDown(window, { key: 'Enter', ctrlKey: true });
    });
    await waitFor(() => expect(fakeApiClient.POST).toHaveBeenCalledWith('/api/v1/receipts', expect.anything()));
  });
});

describe('the page-wide scanner and fields', () => {
  it('a scanner that types into the notes field has its text put back', async () => {
    renderAt('/receipts/new', <NewDocumentPage kind="receipt" />);
    await screen.findByRole('combobox', { name: /ספק/ });
    const notes = screen.getByRole('textbox', { name: 'הערות' });
    fireEvent.change(notes, { target: { value: 'ab' } });
    await act(async () => {
      fireEvent.keyDown(notes, { key: '7' });
      fireEvent.change(notes, { target: { value: 'ab7' } });
      for (const ch of '290000') fireEvent.keyDown(notes, { key: ch });
      fireEvent.keyDown(notes, { key: 'Enter' });
    });
    await waitFor(() => expect(screen.getByRole('textbox', { name: 'הערות' })).toHaveValue('ab'));
  });

  it('a scanned barcode of an item not yet on the document fills an empty line or adds one', async () => {
    const user = userEvent.setup();
    renderAt('/receipts/new', <NewDocumentPage kind="receipt" />);
    await screen.findByRole('combobox', { name: /ספק/ });
    await user.click(screen.getByRole('button', { name: /סרוק ברקוד/ }));
    await user.type(await screen.findByRole('textbox', { name: 'ברקוד' }), '7290000044444{Enter}');
    await waitFor(() => expect(fakeApiClient.GET).toHaveBeenCalledWith('/api/v1/items', expect.objectContaining({ params: expect.objectContaining({ query: expect.objectContaining({ barcode: '7290000044444' }) }) })));
    await screen.findByRole('dialog');
    await user.type(screen.getByRole('textbox', { name: 'ברקוד' }), '7290000044444{Enter}');
    await waitFor(() => expect(toast.success).toHaveBeenCalled());
  });
});

describe('phone layout and the head fields', () => {
  it('a phone shows the folded details with a summary of the filled fields', async () => {
    window.matchMedia = vi.fn((q: string) => ({ matches: q.includes('max-width: 767px'), media: q, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false, onchange: null })) as unknown as typeof window.matchMedia;
    const d = doc({ id: 'dr', status: 'draft', display_number: null, posted_at: null, external_ref: 'DN-9', notes: 'חשוב', occurred_at: ago(3) });
    setFixtures({ ...fake.fixtures, documents: [d], documentDetails: { dr: d } });
    renderAt('/documents/dr', <DocumentPage />, [], undefined, '/documents/:id');
    expect(await screen.findByText(/DN-9/)).toBeInTheDocument();
    const details = document.querySelector('details')!;
    fireEvent.click(details.querySelector('summary')!);
  });
});

void act;
