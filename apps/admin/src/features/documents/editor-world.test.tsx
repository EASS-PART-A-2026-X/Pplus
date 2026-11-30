import { act, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fake, fakeApiClient, setFixtures } from '@/test/fakeApi';
import { renderAt } from '@/test/render';
import { DocumentPage } from './editor';
import type { ShipmentWorldProps } from './shipment-world';
import { HandledError } from './use-shipment-draft';

/* The shipment editor hands the warehouse frame its own lines: one state, shared by the table and the scene. */

vi.mock('@/api/client', async (orig) => ({ ...(await orig<typeof import('@/api/client')>()), api: fakeApiClient }));
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock('sonner', () => ({ toast: Object.assign((...a: unknown[]) => a, toast) }));

const h = vi.hoisted(() => ({ props: undefined as never as ShipmentWorldProps }));
vi.mock('./shipment-world', () => ({
  ShipmentWorld: (props: ShipmentWorldProps) => {
    h.props = props;
    return <div data-testid="world" />;
  },
}));

const unit = { uom_code: 'unit', factor_to_base: '1' };
const pallet = { uom_code: 'pallet', factor_to_base: '40' };
const item = {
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
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
  units: [unit, pallet],
  stat: { on_hand: '500', on_hand_display: '500', reserved: '0', reserved_display: '0', available: '500', available_display: '500' },
};
const shipment = (status: string) => ({
  id: 'sh',
  kind: 'shipment',
  status,
  number: null,
  display_number: null,
  external_ref: null,
  occurred_at: '2026-11-24T08:00:00Z',
  posted_at: null,
  posted_by: null,
  notes: null,
  source: 'manual',
  ref_document_id: null,
  reversed_by_document_id: null,
  cancelled_at: null,
  version: 1,
  created_at: '2026-11-24T08:00:00Z',
  updated_at: '2026-11-24T08:00:00Z',
  customer_id: 'c1',
  lines: [{ id: 'l1', item_id: 'i1', qty: '2', uom_code: 'pallet', qty_base: '80', note: null, moves: [], vehicle_id: 'v1' }],
});

beforeEach(() => {
  toast.success.mockClear();
  toast.error.mockClear();
  localStorage.clear();
  window.matchMedia = vi.fn((q: string) => ({ matches: false, media: q, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false, onchange: null })) as unknown as typeof window.matchMedia;
  const vehicle = { id: 'v1', name: 'משאית 1', plate: '12-345-67', kind: 'medium', payload_kg: '3000', cargo_length_m: '4.8', cargo_width_m: '2.36', cargo_height_m: '2.24', driver_name: null, is_active: true, pallet_spots: 6, created_at: '2026-01-01T00:00:00Z' };
  setFixtures({
    items: [item],
    itemDetails: { i1: item },
    units: { i1: item.units },
    suppliers: [],
    customers: [{ id: 'c1', name: 'עיריית רמת גן', kind: 'municipality', is_active: true, contacts: [], payment_terms: null }],
    reasons: [],
    locations: [{ id: 'WH', name: 'מחסן ראשי', kind: 'internal', is_default: true }],
    categories: [{ id: 'c1', name_he: 'כוסות', slug: 'cups' }],
    uoms: [],
    vehicles: [vehicle],
    documents: [shipment('draft'), { ...shipment('posted'), id: 'po' }],
    documentDetails: { sh: shipment('draft'), po: { ...shipment('posted'), id: 'po' } },
    moves: [],
    audit: [],
    checks: [],
    shape: { profile: 'basic', capabilities: [], terminology: {}, rules: { allow_negative_stock: false, require_approval_before_post: false } },
    capabilities: {},
    nextNumber: 'SHP-000001',
  } as never);
});

describe('the shipment editor and the warehouse frame', () => {
  it('a saved shipment shows the frame, with the editor\'s own lines and truck', async () => {
    renderAt('/documents/sh', <DocumentPage />, [], undefined, '/documents/:id');
    expect(await screen.findByTestId('world')).toBeInTheDocument();
    await waitFor(() => expect(h.props.draft.lines).toHaveLength(1));
    expect(h.props.documentId).toBe('sh');
    expect(h.props.truckId).toBe('v1');
    expect(h.props.draft.doc?.status).toBe('draft');
    expect(h.props.draft.lines[0]).toMatchObject({ item_id: 'i1', qty: '2', vehicle_id: 'v1' });
  });

  it('a change made in the scene shows in the lines table, and the other way round', async () => {
    renderAt('/documents/sh', <DocumentPage />, [], undefined, '/documents/:id');
    const qty = await screen.findByRole('textbox', { name: 'כמות בשורה 1' });
    await waitFor(() => expect(h.props.draft.lines).toHaveLength(1));
    act(() => h.props.draft.setQty(h.props.draft.lines[0]!.key, '5'));
    await waitFor(() => expect(qty).toHaveValue('5'));
    expect(h.props.draft.lines[0]!.qty).toBe('5');

    // A pallet added from the scene is a line of the same table (by default a pallet, on that truck).
    act(() => void h.props.draft.add('i1', 'v1'));
    await waitFor(() => expect(h.props.draft.lines[0]!.qty).toBe('6'));
  });

  it('a posted shipment hands the frame a read-only draft', async () => {
    renderAt('/documents/po', <DocumentPage />, [], undefined, '/documents/:id');
    expect(await screen.findByTestId('world')).toBeInTheDocument();
    expect(h.props.draft.doc?.status).toBe('posted');
  });

  it('the frame is told when approval comes before posting, and approves instead of posting', async () => {
    (fake.fixtures as Record<string, any>).shape.rules.require_approval_before_post = true;
    renderAt('/documents/sh', <DocumentPage />, [], undefined, '/documents/:id');
    await screen.findByTestId('world');
    await waitFor(() => expect(h.props.draft.needsApproval).toBe(true));
    await act(() => h.props.draft.approve());
    expect(fake.calls.some((c) => c.method === 'POST' && c.path === '/api/v1/documents/{document_id}/approve')).toBe(true);
    expect(fake.calls.some((c) => c.path === '/api/v1/documents/{document_id}/post')).toBe(false);
  });

  it('a failed post is reported once, by the editor; the frame gets a handled error', async () => {
    fake.failures.set('POST /api/v1/documents/{document_id}/post', { status: 500, body: { title: 'נפל' } });
    renderAt('/documents/sh', <DocumentPage />, [], undefined, '/documents/:id');
    await screen.findByTestId('world');
    let caught: unknown;
    await act(async () => {
      await h.props.draft.post().catch((e) => (caught = e));
    });
    expect(caught).toBeInstanceOf(HandledError);
    expect(toast.error).toHaveBeenCalledTimes(1);
  });

  it('a truck added to the shipment is in the plan before it has a line, and one removed hands its lines on', async () => {
    const second = { id: 'v2', name: 'משאית 2', plate: '22-222-22', kind: 'medium', payload_kg: '3000', cargo_length_m: '4.8', cargo_width_m: '2.36', cargo_height_m: '2.24', driver_name: null, is_active: true, pallet_spots: 6, created_at: '2026-01-01T00:00:00Z' };
    (fake.fixtures as Record<string, any>).vehicles.push(second);
    renderAt('/documents/sh', <DocumentPage />, [], undefined, '/documents/:id');
    await screen.findByTestId('world');
    await waitFor(() => expect(h.props.draft.lines).toHaveLength(1));
    expect(h.props.draft.trucks).toEqual(['v1']);

    act(() => h.props.draft.addTruck('v2'));
    await waitFor(() => expect(h.props.draft.trucks).toEqual(['v1', 'v2']));
    expect(h.props.draft.lines[0]).toMatchObject({ vehicle_id: 'v1' }); // no line moved

    act(() => h.props.draft.removeTruck('v1', 'v2'));
    await waitFor(() => expect(h.props.draft.trucks).toEqual(['v2']));
    expect(h.props.draft.lines[0]).toMatchObject({ vehicle_id: 'v2' });
    await waitFor(() => expect(h.props.truckId).toBe('v2'));
  });

  it('the draft handed to the frame is the same object until something it shows changes', async () => {
    renderAt('/documents/sh', <DocumentPage />, [], undefined, '/documents/:id');
    await screen.findByTestId('world');
    await waitFor(() => expect(h.props.draft.lines).toHaveLength(1));
    const before = h.props.draft;
    await userEvent.type(await screen.findByLabelText(/הערות/), 'x');
    await waitFor(() => expect(screen.getByLabelText(/הערות/)).toHaveValue('x'));
    expect(h.props.draft).toBe(before);
  });

  it('posting refreshes the ramps', async () => {
    const { client } = renderAt('/documents/sh', <DocumentPage />, [], undefined, '/documents/:id');
    await screen.findByTestId('world');
    const spy = vi.spyOn(client, 'invalidateQueries');
    await act(() => h.props.draft.post());
    await waitFor(() => expect(spy).toHaveBeenCalledWith({ queryKey: ['docks'] }));
  });
});
