import { fireEvent, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
// fakeApi before the module under test: vi.mock is hoisted, its factory reads this import.
import { fakeApiClient, fake, setFixtures } from '@/test/fakeApi';
import { renderAt } from '@/test/render';
import { DocumentPage, NewDocumentPage } from '@/features/documents/editor';

vi.mock('@/api/client', async (orig) => ({ ...(await orig<typeof import('@/api/client')>()), api: fakeApiClient }));
vi.mock('sonner', () => ({ toast: Object.assign((...a: unknown[]) => a, { success: vi.fn(), error: vi.fn() }) }));

const ago = (d: number) => new Date(Date.now() - d * 86_400_000).toISOString();
const i1 = {
  id: 'i1',
  name_he: 'כוס חד פעמי',
  name_en: null,
  sku: 'CUP-1',
  barcode: null,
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
};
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
  partner_id: 's1',
  lines: [{ id: 'l', item_id: 'i1', qty: '3', uom_code: 'unit', qty_base: '3', moves: [{}] }],
  ...over,
});
const draft = (over: Record<string, unknown> = {}) =>
  doc({ id: 'dr', status: 'draft', display_number: null, number: null, posted_at: null, lines: [{ id: 'z', item_id: 'i1', qty: '2', uom_code: 'unit', qty_base: '2', moves: [] }], ...over });

const setDocs = (...docs: ReturnType<typeof doc>[]) =>
  setFixtures({ ...fake.fixtures, documents: docs, documentDetails: Object.fromEntries(docs.map((d) => [d.id, d])) });

beforeEach(() => {
  localStorage.clear();
  setFixtures({
    items: [i1],
    itemDetails: { i1 },
    units: {},
    suppliers: [
      { id: 's1', name: 'פלסטופק', is_active: true, lead_time_days: 1, contacts: [] },
      { id: 's2', name: 'אריזות', is_active: true, lead_time_days: 1, contacts: [] },
    ],
    customers: [],
    reasons: [],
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
    nextNumber: 'RCT-2',
  });
  window.matchMedia = vi.fn((q: string) => ({ matches: false, media: q, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false, onchange: null })) as unknown as typeof window.matchMedia;
});

describe('document editor hints', () => {
  it('a new receipt: no explainer, and the footer names the next fix', async () => {
    renderAt('/receipts/new', <NewDocumentPage kind="receipt" />);
    expect(await screen.findByTestId('readiness-strip')).toHaveTextContent('בחר ספק');
    expect(screen.queryByText(/סחורה שהגיעה מספק/)).toBeNull();
  });

  it('a posted document shows its totals; print leads, reversal is quiet, the moves link lives in the menu only', async () => {
    setDocs(doc({ id: 'p' }));
    renderAt('/documents/p', <DocumentPage />, [], undefined, '/documents/:id');
    await screen.findAllByText(/RCT-000001/);
    expect(screen.getByTestId('lines-total')).toHaveTextContent('שורה אחת');
    expect(screen.queryByRole('link', { name: 'תנועות המלאי של המסמך' })).toBeNull();
    expect(screen.getByRole('button', { name: /תנועה הפוכה/ }).className).not.toContain('border-danger');
    expect(screen.getByRole('button', { name: /הדפס/ }).className).toContain('bg-bag');
  });

  it('a draft from yesterday says so, and one tap moves it to today', async () => {
    const user = userEvent.setup();
    setDocs(draft());
    renderAt('/documents/dr', <DocumentPage />, [], undefined, '/documents/:id');
    expect(await screen.findByTestId('date-not-today')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'קבע להיום' }));
    await waitFor(() => expect(screen.queryByTestId('date-not-today')).toBeNull());
  });

  it('a delivery-note number already used with this supplier links the earlier receipt', async () => {
    setDocs(draft({ occurred_at: new Date().toISOString() }), doc({ id: 'old', external_ref: 'DN-7', display_number: 'RCT-000007' }));
    renderAt('/documents/dr', <DocumentPage />, [], undefined, '/documents/:id');
    const ref = await screen.findByRole('textbox', { name: /תעודת משלוח/ });
    fireEvent.change(ref, { target: { value: 'DN-7' } });
    const note = await screen.findByTestId('duplicate-ref');
    expect(note).toHaveTextContent('כבר נרשמה');
    expect(screen.getByRole('link', { name: /RCT-000007/ })).toHaveAttribute('href', '/documents/old');
  });
});
