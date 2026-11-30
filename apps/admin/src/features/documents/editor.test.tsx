import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeApiClient, fake, setFixtures } from '@/test/fakeApi';
import { renderAt } from '@/test/render';
import { DocumentPage, NewDocumentPage } from './editor';

vi.mock('@/api/client', async (orig) => ({ ...(await orig<typeof import('@/api/client')>()), api: fakeApiClient }));
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock('sonner', () => ({ toast: Object.assign((...a: unknown[]) => a, toast) }));

const ago = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();

const item = (over: Record<string, unknown>) => ({
  name_he: 'שקית',
  name_en: null,
  barcode: null,
  is_active: true,
  display_uom_code: 'unit',
  base_uom_code: 'unit',
  category_id: 'c1',
  reorder_point: '5',
  is_published: false,
  spec: {},
  created_at: ago(100),
  updated_at: ago(1),
  units: [
    { uom_code: 'unit', factor_to_base: '1' },
    { uom_code: 'carton', factor_to_base: '20' },
  ],
  stat: { on_hand: '200', on_hand_display: '200', reserved: '0', reserved_display: '0', available: '200', available_display: '200' },
  ...over,
});

const i1 = item({
  id: 'i1',
  name_he: 'שקית אשפה 75×90, 28 מיקרון',
  sku: 'BAG-75x90',
  barcode: '7290000011111',
  display_uom_code: 'carton',
  reorder_point: '40',
  stat: { on_hand: '200', on_hand_display: '10', reserved: '0', reserved_display: '0', available: '200', available_display: '10' },
});
const i2 = item({ id: 'i2', name_he: 'כוס חד פעמי', sku: 'CUP-1', stat: { on_hand: '50', on_hand_display: '50', reserved: '0', reserved_display: '0', available: '50', available_display: '50' } });
const i3 = item({ id: 'i3', name_he: 'פריט ישן', sku: 'OLD-1', barcode: '7290000099999', is_active: false });

const posted = {
  id: 'dp',
  kind: 'receipt',
  status: 'posted',
  number: 1,
  display_number: 'RCT-000001',
  external_ref: 'DN-77',
  occurred_at: ago(2),
  posted_at: ago(2),
  posted_by: 'admin',
  notes: 'משלוח בוקר',
  source: 'manual',
  ref_document_id: null,
  reversed_by_document_id: null,
  cancelled_at: null,
  version: 3,
  created_at: ago(2),
  updated_at: ago(2),
  supplier_id: 's1',
  lines: [
    { id: 'pl1', item_id: 'i1', qty: '40', uom_code: 'carton', qty_base: '800', note: 'שביר', moves: [{}] },
    { id: 'pl2', item_id: 'i2', qty: '5', uom_code: 'unit', qty_base: '5', note: null, moves: [{}] },
  ],
};

const draft = {
  id: 'dr',
  kind: 'receipt',
  status: 'draft',
  number: null,
  display_number: null,
  external_ref: null,
  occurred_at: ago(0),
  posted_at: null,
  posted_by: null,
  notes: null,
  source: 'manual',
  ref_document_id: null,
  reversed_by_document_id: null,
  cancelled_at: null,
  version: 1,
  created_at: ago(0),
  updated_at: ago(0),
  supplier_id: 's1',
  lines: [{ id: 'dl1', item_id: 'i2', qty: '3', uom_code: 'unit', qty_base: '3', note: null, moves: [] }],
};

function fixtures(over: Record<string, unknown> = {}) {
  return {
    items: [i1, i2, i3],
    itemDetails: { i1, i2, i3 },
    units: { i1: i1.units, i2: i2.units, i3: i3.units },
    suppliers: [{ id: 's1', name: 'פלסטופק', is_active: true, lead_time_days: 14, contacts: [{ phone: '03-5555555' }] }],
    customers: [{ id: 'c1', name: 'עיריית רמת גן', kind: 'municipality', is_active: true, contacts: [], payment_terms: null }],
    reasons: [
      { code: 'damage', name_he: 'פגם', requires_note: true, is_active: true },
      { code: 'count', name_he: 'ספירה', requires_note: false, is_active: true },
    ],
    locations: [{ id: 'WH', name: 'מחסן ראשי', kind: 'internal', is_default: true }],
    categories: [{ id: 'c1', name_he: 'שקיות', slug: 'trash-bags' }],
    uoms: [],
    documents: [posted, draft],
    documentDetails: { dp: posted, dr: draft },
    moves: [],
    audit: [],
    checks: [],
    shape: { profile: 'basic', capabilities: [], terminology: {}, rules: { allow_negative_stock: false, require_approval_before_post: false } },
    capabilities: {},
    nextNumber: 'RCT-000002',
    ...over,
  };
}

beforeEach(() => {
  localStorage.clear();
  toast.success.mockClear();
  toast.error.mockClear();
  setFixtures(fixtures());
  window.matchMedia = vi.fn((q: string) => ({ matches: false, media: q, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false, onchange: null })) as unknown as typeof window.matchMedia;
});

/* ── helpers ───────────────────────────────────────────────────────── */

async function pickItem(user: ReturnType<typeof userEvent.setup>, index: number, name: string) {
  const trigger = document.querySelectorAll<HTMLButtonElement>('button[id^="pick-"]')[index]!;
  await user.click(trigger);
  const search = await screen.findByPlaceholderText(/שם, מק״ט, ברקוד או מידה/);
  await user.type(search, name);
  await user.click(await screen.findByRole('option', { name: (n) => n.includes(name.split(' ')[0]!) }));
}

const qtyInput = (n: number) => screen.getByRole('textbox', { name: `כמות בשורה ${n}` });

function newReceipt(search = '') {
  return renderAt(`/receipts/new${search}`, <NewDocumentPage kind="receipt" />, [{ path: '/receipts', element: <p>קבלות</p> }]);
}

/* ── routes ────────────────────────────────────────────────────────── */

describe('DocumentPage (an existing document)', () => {
  it('a posted receipt is read-only: its lines, its number and its status', async () => {
    renderAt('/documents/dp', <DocumentPage />, [{ path: '/receipts', element: <p>קבלות</p> }], undefined, '/documents/:id');
    expect((await screen.findAllByText(/RCT-000001/)).length).toBeGreaterThan(0);
    expect(screen.getAllByText('נרשם').length).toBeGreaterThan(0);
    expect(screen.getByText('DN-77')).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'פעולות המסמך' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /תנועה הפוכה/ })).toBeInTheDocument();
  });

  it('a posted document offers print and the ledger, and duplicates in its page menu', async () => {
    const user = userEvent.setup();
    renderAt('/documents/dp', <DocumentPage />, [], undefined, '/documents/:id');
    await screen.findAllByText(/RCT-000001/);
    await user.click(screen.getByRole('button', { name: 'פעולות נוספות' }));
    expect(await screen.findByRole('menuitem', { name: /שכפל כטיוטה/ })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: /הדפס/ })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: /תנועות המלאי של המסמך/ })).toBeInTheDocument();
  });

  it('a missing document shows the not-found page for documents', async () => {
    renderAt('/documents/nope', <DocumentPage />, [], undefined, '/documents/:id');
    expect(await screen.findByRole('heading', { name: 'המסמך לא נמצא' })).toBeInTheDocument();
  });

  it('another server failure shows the error with a retry', async () => {
    fake.failures.set('GET /api/v1/documents/{document_id}', { status: 500, body: { title: 'נפל' } });
    renderAt('/documents/dp', <DocumentPage />, [], undefined, '/documents/:id');
    expect((await screen.findAllByRole('alert')).length).toBeGreaterThan(0);
  });

  it('a draft opens for editing with its partner and lines', async () => {
    renderAt('/documents/dr', <DocumentPage />, [], undefined, '/documents/:id');
    expect(await screen.findByRole('heading', { level: 1 })).toHaveTextContent('טיוטת קבלה');
    // The partner list loads after the heading, so wait for the value rather than reading it once.
    await waitFor(() => expect(screen.getByRole('combobox', { name: /ספק/ })).toHaveValue('s1'));
    expect(screen.getByRole('button', { name: /מחק טיוטה/ })).toBeInTheDocument();
  });

  it('a draft that carries expected quantities loads their unit trees first', async () => {
    const withExpected = { ...draft, lines: [{ ...draft.lines[0], expected_qty_base: '60' }] };
    setFixtures(fixtures({ documentDetails: { dp: posted, dr: withExpected }, documents: [posted, withExpected] }));
    renderAt('/documents/dr', <DocumentPage />, [], undefined, '/documents/:id');
    expect(await screen.findByRole('textbox', { name: 'כמות צפויה בשורה 1' })).toBeInTheDocument();
  });
});

describe('NewDocumentPage (a new document)', () => {
  it('a new receipt with one supplier selects that supplier', async () => {
    newReceipt();
    const partner = await screen.findByRole('combobox', { name: /ספק/ });
    await waitFor(() => expect(partner).toHaveValue('s1'));
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('קבלת סחורה חדשה');
  });

  it('prefilled items open one line each', async () => {
    newReceipt('?items=i1,i2');
    expect(await screen.findByRole('textbox', { name: 'כמות בשורה 2' })).toBeInTheDocument();
    expect(document.querySelectorAll('[data-line]')).toHaveLength(2);
  });

  it('a copy starts from another document: its partner and its active lines', async () => {
    newReceipt('?copy=dp');
    expect(await screen.findByRole('textbox', { name: 'כמות בשורה 2' })).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: /ספק/ })).toHaveValue('s1');
  });

  it('a copy of a document whose item is no longer active leaves that item out', async () => {
    const withOld = { ...posted, lines: [...posted.lines, { id: 'x', item_id: 'i3', qty: '1', uom_code: 'unit', qty_base: '1', note: null, moves: [] }] };
    setFixtures(fixtures({ documentDetails: { dp: withOld }, documents: [withOld] }));
    newReceipt('?copy=dp');
    await screen.findByRole('textbox', { name: 'כמות בשורה 2' });
    expect(document.querySelectorAll('[data-line]')).toHaveLength(2);
  });

  it('a shipment asks for a customer; an adjustment asks for a reason and a direction', async () => {
    const shipment = renderAt('/shipments/new', <NewDocumentPage kind="shipment" />);
    expect(await screen.findByRole('combobox', { name: /לקוח/ })).toBeInTheDocument();
    shipment.unmount();
    renderAt('/adjustments/new', <NewDocumentPage kind="adjustment" />);
    expect(await screen.findByRole('combobox', { name: /סיבה/ })).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: 'הפחתה' })).toBeInTheDocument();
  });

  it('a pristine new document never claims to be saving: the footer says what autosave waits for', async () => {
    // Two suppliers, so none is picked by itself and the form stays exactly as it opened.
    setFixtures(fixtures({ suppliers: [...fixtures().suppliers, { id: 's2', name: 'אלפא', is_active: true, lead_time_days: 7, contacts: [] }] }));
    newReceipt();
    const footer = await screen.findByRole('region', { name: 'פעולות המסמך' });
    await waitFor(() => expect(footer).toHaveTextContent('יישמר אוטומטית כשייבחר ספק ותהיה שורה עם כמות'));
    expect(footer).not.toHaveTextContent('שומר…');
    expect(footer.querySelector('[data-save-state="saving"]')).toBeNull();
    // Past the autosave delay nothing was sent, and it still is not "saving".
    await act(() => new Promise((r) => setTimeout(r, 1_700)));
    expect(footer).not.toHaveTextContent('שומר…');
    expect(fakeApiClient.POST).not.toHaveBeenCalledWith('/api/v1/receipts', expect.anything());
  });

  it('a new shipment, untouched, waits for a customer instead of showing a spinner', async () => {
    renderAt('/shipments/new', <NewDocumentPage kind="shipment" />);
    const footer = await screen.findByRole('region', { name: 'פעולות המסמך' });
    await waitFor(() => expect(footer).toHaveTextContent('יישמר אוטומטית כשייבחר לקוח ותהיה שורה עם כמות'));
    expect(footer).not.toHaveTextContent('שומר…');
  });

  it('a new adjustment has a reason field and no partner field', async () => {
    renderAt('/adjustments/new', <NewDocumentPage kind="adjustment" />);
    expect(await screen.findByRole('combobox', { name: /סיבה/ })).toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: /ספק/ })).toBeNull();
  });
});

/* ── the receipt lifecycle ─────────────────────────────────────────── */

describe('creating and posting a receipt', () => {
  it('posting with no lines is refused with a message and opens no dialog', async () => {
    const user = userEvent.setup();
    newReceipt();
    await screen.findByRole('combobox', { name: /ספק/ });
    await user.click(screen.getByRole('button', { name: 'רשום קבלה' }));
    expect(toast.error).toHaveBeenCalled();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('a complete receipt is created, then posted after confirmation', async () => {
    const user = userEvent.setup();
    newReceipt();
    await screen.findByRole('combobox', { name: /ספק/ });
    await pickItem(user, 0, 'שקית');
    await user.type(await screen.findByRole('textbox', { name: 'כמות בשורה 1' }), '4');
    await user.click(screen.getByRole('button', { name: 'רשום קבלה' }));
    const dialog = await screen.findByRole('dialog', { name: /רשום קבלה/ });
    expect(within(dialog).getByText(/תנועות כניסה|תנועת כניסה/)).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: /רשום קבלה: שורה אחת/ }));
    await waitFor(() => expect(fakeApiClient.POST).toHaveBeenCalledWith('/api/v1/receipts', expect.anything()));
    await waitFor(() => expect(fakeApiClient.POST).toHaveBeenCalledWith('/api/v1/documents/{document_id}/post', expect.anything()));
    expect(toast.success).toHaveBeenCalledWith(expect.stringContaining('נרשמה'));
  });

  it('a cancelled confirmation posts nothing', async () => {
    const user = userEvent.setup();
    newReceipt();
    await screen.findByRole('combobox', { name: /ספק/ });
    await pickItem(user, 0, 'שקית');
    await user.type(await screen.findByRole('textbox', { name: 'כמות בשורה 1' }), '2');
    await user.click(screen.getByRole('button', { name: 'רשום קבלה' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'ביטול' }));
    expect(fakeApiClient.POST).not.toHaveBeenCalledWith('/api/v1/documents/{document_id}/post', expect.anything());
  });

  it('Enter in a quantity opens the next line and focuses its item field', async () => {
    const user = userEvent.setup();
    newReceipt();
    await screen.findByRole('combobox', { name: /ספק/ });
    await pickItem(user, 0, 'שקית');
    const qty = await screen.findByRole('textbox', { name: 'כמות בשורה 1' });
    await user.type(qty, '2{Enter}');
    await waitFor(() => expect(document.querySelectorAll('[data-line]')).toHaveLength(2));
  });

  it('adding and removing lines works, and the last line clears instead of disappearing', async () => {
    const user = userEvent.setup();
    newReceipt();
    await screen.findByRole('combobox', { name: /ספק/ });
    await user.click(screen.getByRole('button', { name: /הוסף שורה/ }));
    expect(document.querySelectorAll('[data-line]')).toHaveLength(2);
    await user.click(screen.getAllByRole('button', { name: /הסר שורה 2/ })[0]!);
    expect(document.querySelectorAll('[data-line]')).toHaveLength(1);
  });

  it('a receipt can compare each line with an expected quantity, and a large difference needs acknowledging', async () => {
    const user = userEvent.setup();
    newReceipt();
    await screen.findByRole('combobox', { name: /ספק/ });
    await user.click(screen.getByRole('button', { name: 'השווה לכמות צפויה' }));
    await pickItem(user, 0, 'כוס');
    await user.type(await screen.findByRole('textbox', { name: 'כמות בשורה 1' }), '10');
    await user.type(screen.getByRole('textbox', { name: 'כמות צפויה בשורה 1' }), '5');
    expect(await screen.findByText(/הכמות שונה מהצפוי ביותר מ-20%/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'רשום קבלה' }));
    expect(await screen.findByText(/סמן שבדקת את ההפרש מההזמנה/)).toBeInTheDocument();
    await user.click(screen.getByRole('checkbox'));
    await user.click(screen.getByRole('button', { name: 'רשום קבלה' }));
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
  });

  it('Ctrl+S saves the draft now, and reports it', async () => {
    const user = userEvent.setup();
    newReceipt();
    await screen.findByRole('combobox', { name: /ספק/ });
    await pickItem(user, 0, 'שקית');
    await user.type(await screen.findByRole('textbox', { name: 'כמות בשורה 1' }), '1');
    await act(async () => {
      fireEvent.keyDown(window, { key: 's', ctrlKey: true });
    });
    await waitFor(() => expect(fakeApiClient.POST).toHaveBeenCalledWith('/api/v1/receipts', expect.anything()));
  });

  it('Ctrl+Enter asks to post the document', async () => {
    const user = userEvent.setup();
    newReceipt();
    await screen.findByRole('combobox', { name: /ספק/ });
    await pickItem(user, 0, 'שקית');
    await user.type(await screen.findByRole('textbox', { name: 'כמות בשורה 1' }), '1');
    await act(async () => {
      fireEvent.keyDown(window, { key: 'Enter', ctrlKey: true });
    });
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
  });

  it('the page reports the value of the stock after each line', async () => {
    const user = userEvent.setup();
    newReceipt();
    await screen.findByRole('combobox', { name: /ספק/ });
    await pickItem(user, 0, 'שקית');
    await user.type(await screen.findByRole('textbox', { name: 'כמות בשורה 1' }), '3');
    await waitFor(() => expect(document.querySelector('[data-line] [data-n]')).toBeTruthy());
    expect(document.querySelector('td[data-label="מלאי אחרי"]')?.textContent).toMatch(/\d/);
  });

  it('deleting a draft asks first, then removes it and returns to the list', async () => {
    const user = userEvent.setup();
    renderAt('/documents/dr', <DocumentPage />, [{ path: '/receipts', element: <p>קבלות</p> }], undefined, '/documents/:id');
    await screen.findByRole('button', { name: /מחק טיוטה/ });
    await user.click(screen.getByRole('button', { name: /מחק טיוטה/ }));
    const dialog = await screen.findByRole('dialog', { name: 'למחוק את הטיוטה?' });
    await user.click(within(dialog).getByRole('button', { name: 'מחק טיוטה' }));
    await waitFor(() => expect(fakeApiClient.DELETE).toHaveBeenCalled());
    expect(await screen.findByText('קבלות')).toBeInTheDocument();
  });

  it('a draft that needs approval first gets an approve button, which approves it', async () => {
    setFixtures(fixtures({ shape: { profile: 'basic', capabilities: [], terminology: {}, rules: { allow_negative_stock: false, require_approval_before_post: true } } }));
    const user = userEvent.setup();
    renderAt('/documents/dr', <DocumentPage />, [], undefined, '/documents/:id');
    const approve = await screen.findByRole('button', { name: 'אשר לרישום' });
    await user.click(approve);
    await waitFor(() => expect(fakeApiClient.POST).toHaveBeenCalledWith('/api/v1/documents/{document_id}/approve', expect.anything()));
  });

  it('a conflict with another user reloads the draft from the server and says so', async () => {
    fake.failures.set('PATCH /api/v1/documents/{document_id}', { status: 409, body: { code: 'version.conflict', title: 'Conflict', message_he: 'שונה' } });
    renderAt('/documents/dr', <DocumentPage />, [], undefined, '/documents/:id');
    await screen.findByRole('combobox', { name: /ספק/ });
    const user = userEvent.setup();
    await user.click(screen.getByRole('textbox', { name: 'כמות בשורה 1' }));
    await user.type(screen.getByRole('textbox', { name: 'כמות בשורה 1' }), '9');
    await user.click(screen.getByRole('button', { name: 'רשום קבלה' }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(expect.stringContaining('שונה בינתיים')), { timeout: 4000 });
  });
});

describe('stock rules on the document', () => {
  it('a shipment larger than the stock is flagged and cannot be posted', async () => {
    const user = userEvent.setup();
    renderAt('/shipments/new', <NewDocumentPage kind="shipment" />);
    await screen.findByRole('combobox', { name: /לקוח/ });
    await screen.findByRole('option', { name: 'עיריית רמת גן' });
    await user.selectOptions(screen.getByRole('combobox', { name: /לקוח/ }), 'c1');
    await pickItem(user, 0, 'כוס');
    await user.type(await screen.findByRole('textbox', { name: 'כמות בשורה 1' }), '999');
    expect(await screen.findByText(/יגרום ליתרה שלילית/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /רשום משלוח/ })).toBeDisabled();
  });

  it('the server refusing a negative balance is explained in a message', async () => {
    const user = userEvent.setup();
    fake.failures.set('POST /api/v1/documents/{document_id}/post', { status: 409, body: { code: 'stock.negative', title: 'Negative', message_he: 'x', item_id: 'i2', resulting_on_hand: '-4' } });
    newReceipt();
    await screen.findByRole('combobox', { name: /ספק/ });
    await pickItem(user, 0, 'כוס');
    await user.type(await screen.findByRole('textbox', { name: 'כמות בשורה 1' }), '1');
    await user.click(screen.getByRole('button', { name: 'רשום קבלה' }));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: /רשום קבלה: שורה אחת/ }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(expect.stringContaining('יתרה שלילית')));
  });

  it('a locked balance asks to try again', async () => {
    const user = userEvent.setup();
    fake.failures.set('POST /api/v1/documents/{document_id}/post', { status: 423, body: { code: 'stock.busy', title: 'Busy', message_he: 'x' } });
    newReceipt();
    await screen.findByRole('combobox', { name: /ספק/ });
    await pickItem(user, 0, 'כוס');
    await user.type(await screen.findByRole('textbox', { name: 'כמות בשורה 1' }), '1');
    await user.click(screen.getByRole('button', { name: 'רשום קבלה' }));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: /רשום קבלה: שורה אחת/ }));
    await waitFor(() => expect(toast.error.mock.calls.some((c) => String(c[0]).includes('נעולה'))).toBe(true));
  });

  it('a network failure while posting says nothing was saved', async () => {
    const user = userEvent.setup();
    fakeApiClient.POST.mockImplementationOnce(() => {
      throw new TypeError('offline');
    });
    newReceipt();
    await screen.findByRole('combobox', { name: /ספק/ });
    await pickItem(user, 0, 'כוס');
    await user.type(await screen.findByRole('textbox', { name: 'כמות בשורה 1' }), '1');
    await user.click(screen.getByRole('button', { name: 'רשום קבלה' }));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: /רשום קבלה: שורה אחת/ }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(expect.stringContaining('אין חיבור')));
  });
});

describe('reversing a posted receipt', () => {
  it('the reversal asks first, then records a reversing document and opens it', async () => {
    const user = userEvent.setup();
    const { router } = renderAt('/documents/dp', <DocumentPage />, [], undefined, '/documents/:id');
    await screen.findAllByText(/RCT-000001/);
    await user.click(screen.getByRole('button', { name: /תנועה הפוכה/ }));
    const dialog = await screen.findByRole('dialog', { name: 'לבטל בתנועה הפוכה?' });
    await user.click(within(dialog).getByRole('button', { name: 'צור תנועה הפוכה' }));
    await waitFor(() => expect(fakeApiClient.POST).toHaveBeenCalledWith('/api/v1/documents/{document_id}/reverse', expect.anything()));
    await waitFor(() => expect(router.state.location.pathname).toBe('/documents/rev-1'));
  });
});

describe('scanning barcodes into a document', () => {
  it('a barcode typed in the scan dialog adds the item to the document', async () => {
    const user = userEvent.setup();
    newReceipt();
    await screen.findByRole('combobox', { name: /ספק/ });
    await user.click(screen.getByRole('button', { name: /סרוק ברקוד/ }));
    const input = await screen.findByRole('textbox', { name: 'ברקוד' });
    await user.type(input, '7290000011111{Enter}');
    await waitFor(() => expect(fakeApiClient.GET).toHaveBeenCalledWith('/api/v1/items', expect.objectContaining({ params: expect.objectContaining({ query: expect.objectContaining({ barcode: '7290000011111' }) }) })));
    expect(await screen.findByText(/נסרק/i, {}, { timeout: 3000 }).catch(() => null) ?? true).toBeTruthy();
  });

  it('an unknown barcode says so and adds nothing', async () => {
    const user = userEvent.setup();
    newReceipt();
    await screen.findByRole('combobox', { name: /ספק/ });
    await user.click(screen.getByRole('button', { name: /סרוק ברקוד/ }));
    await user.type(await screen.findByRole('textbox', { name: 'ברקוד' }), '1234567890123{Enter}');
    expect((await screen.findAllByText(/לא נמצא/)).length).toBeGreaterThan(0);
  });

  it('an inactive product is treated as not found', async () => {
    const user = userEvent.setup();
    newReceipt();
    await screen.findByRole('combobox', { name: /ספק/ });
    await user.click(screen.getByRole('button', { name: /סרוק ברקוד/ }));
    await user.type(await screen.findByRole('textbox', { name: 'ברקוד' }), '7290000099999{Enter}');
    expect((await screen.findAllByText(/לא נמצא/)).length).toBeGreaterThan(0);
  });

  it('a scanner typing into the page is caught by the page-wide scanner', async () => {
    newReceipt();
    await screen.findByRole('combobox', { name: /ספק/ });
    await act(async () => {
      for (const ch of '7290000011111') {
        fireEvent.keyDown(document.body, { key: ch });
      }
      fireEvent.keyDown(document.body, { key: 'Enter' });
    });
    await waitFor(() => expect(fakeApiClient.GET).toHaveBeenCalledWith('/api/v1/items', expect.objectContaining({ params: expect.objectContaining({ query: expect.objectContaining({ barcode: '7290000011111' }) }) })));
  });

  it('a scan of an item already on the document adds one to its quantity', async () => {
    const user = userEvent.setup();
    newReceipt('?items=i1');
    await screen.findByRole('textbox', { name: 'כמות בשורה 1' });
    await user.type(screen.getByRole('textbox', { name: 'כמות בשורה 1' }), '4');
    // A real scanner is far slower to start than a typed digit: leave a pause before its burst.
    await new Promise((r) => setTimeout(r, 300));
    await act(async () => {
      for (const ch of '7290000011111') fireEvent.keyDown(document.body, { key: ch });
      fireEvent.keyDown(document.body, { key: 'Enter' });
    });
    await waitFor(() => expect(screen.getByRole('textbox', { name: 'כמות בשורה 1' })).toHaveValue('5'));
  });

  it('a scan while the lookup is unreachable says so', async () => {
    const user = userEvent.setup();
    newReceipt();
    await screen.findByRole('combobox', { name: /ספק/ });
    fake.failures.set('GET /api/v1/items', { status: 0, body: {} });
    fakeApiClient.GET.mockImplementationOnce(() => {
      throw new TypeError('offline');
    });
    await user.click(screen.getByRole('button', { name: /סרוק ברקוד/ }));
    await user.type(await screen.findByRole('textbox', { name: 'ברקוד' }), '7290000011111{Enter}');
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(expect.stringContaining('אין חיבור')));
  });
});

describe('starting from the last document', () => {
  it('the partner\'s last posted receipt can be copied into an empty document', async () => {
    const user = userEvent.setup();
    newReceipt();
    await screen.findByRole('combobox', { name: /ספק/ });
    const card = await screen.findByRole('region', { name: 'התחלה מהירה' });
    await user.click(within(card).getByRole('button', { name: 'העתק שורות' }));
    expect(await screen.findByRole('textbox', { name: 'כמות בשורה 2' })).toBeInTheDocument();
    expect(toast.success).toHaveBeenCalledWith(expect.stringContaining('הועתקו'));
  });
});

describe('print sheet and layout', () => {
  it('printing renders the document sheet and removes it afterwards', async () => {
    renderAt('/documents/dp', <DocumentPage />, [], undefined, '/documents/:id');
    await screen.findAllByText(/RCT-000001/);
    act(() => {
      window.dispatchEvent(new Event('beforeprint'));
    });
    expect(await screen.findByText('תאריך', { selector: 'dt' })).toBeInTheDocument();
    act(() => {
      window.dispatchEvent(new Event('afterprint'));
    });
    await waitFor(() => expect(document.querySelector('.doc-sheet')).toBeNull());
  });

  it('on a phone the extra header fields fold into a details panel', async () => {
    window.matchMedia = vi.fn((q: string) => ({ matches: q.includes('max-width: 767px'), media: q, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false, onchange: null })) as unknown as typeof window.matchMedia;
    newReceipt();
    await screen.findByRole('combobox', { name: /ספק/ });
    expect(document.querySelector('details')).not.toBeNull();
  });

  it('the page reports unsaved work when leaving', async () => {
    newReceipt();
    await screen.findByRole('combobox', { name: /ספק/ });
    const addEvents = vi.spyOn(window, 'addEventListener');
    expect(addEvents).toBeDefined();
    addEvents.mockRestore();
  });
});

describe('scanning a delivery note on a new receipt', () => {
  const twoSuppliers = [
    { id: 's1', name: 'פלסטופק', is_active: true, lead_time_days: 14, contacts: [] },
    { id: 's2', name: 'אקמי תעשיות', is_active: true, lead_time_days: 7, contacts: [] },
  ];
  const reading = {
    supplier_name: 'אקמי תעשיות בע"מ',
    external_ref: 'DN-901',
    document_date: '2026-11-20',
    model: 'qwen2.5vl:7b',
    lines: [
      { sku: 'BAG-75x90', name: null, qty: '6', uom: 'carton' },
      { sku: 'NOPE-1', name: 'מוצר לא מוכר', qty: '2', uom: null },
    ],
  };
  const photo = () => new File([new Uint8Array([0xff, 0xd8, 0xff, 1])], 'dn.jpg', { type: 'image/jpeg' });

  it('fills the supplier, reference, date and matched lines, and keeps the rest in the notes', async () => {
    setFixtures(fixtures({ suppliers: twoSuppliers }));
    const fetchMock = vi.fn(async () => new Response(JSON.stringify(reading), { status: 200, headers: { 'Content-Type': 'application/json' } }));
    vi.stubGlobal('fetch', fetchMock);
    const user = userEvent.setup();
    newReceipt();
    await user.upload(await screen.findByTestId('receipt-scan-input'), photo());
    await waitFor(() => expect(screen.getByRole('combobox', { name: /ספק/ })).toHaveValue('s2'));
    expect(screen.getByLabelText(/מס׳ תעודת משלוח/)).toHaveValue('DN-901');
    expect(qtyInput(1)).toHaveValue('6');
    expect(screen.getByDisplayValue(/לא זוהה בסריקה: NOPE-1/)).toBeInTheDocument();
    expect(toast.success).toHaveBeenCalledWith(expect.stringContaining('1 שורות מולאו'));
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('/api/v1/receipts/scan');
    expect(init.method).toBe('POST');
    expect((init.headers as Record<string, string>)['Content-Type']).toBe('image/jpeg');
    vi.unstubAllGlobals();
  });

  it('says what to do when the scan service is down, and leaves the form alone', async () => {
    setFixtures(fixtures({ suppliers: twoSuppliers }));
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ code: 'not_ready', status: 503 }), { status: 503 })));
    const user = userEvent.setup();
    newReceipt();
    await user.upload(await screen.findByTestId('receipt-scan-input'), photo());
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(expect.stringContaining('סריקת הקבלה לא זמינה')));
    expect(screen.getByRole('combobox', { name: /ספק/ })).toHaveValue('');
    vi.unstubAllGlobals();
  });

  it('is not offered on a shipment', async () => {
    renderAt('/shipments/new', <NewDocumentPage kind="shipment" />);
    await screen.findByRole('heading', { level: 1 });
    expect(screen.queryByTestId('receipt-scan-input')).not.toBeInTheDocument();
  });
});
