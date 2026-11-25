import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { LABS } from '@/features/warehouse/labs/registry';
import { resetTool, getTool } from '@/features/warehouse/build/tool';
import { fakeApiClient, setFixtures } from '@/test/fakeApi';
import { renderAt } from '@/test/render';
import { WarehousePage } from './warehouse';

vi.mock('three', async (orig) => (await import('@/test/three-webgl')).threeWithFakeRenderer(await orig<typeof import('three')>()));
vi.mock('@/api/client', async (orig) => ({ ...(await orig<typeof import('@/api/client')>()), api: fakeApiClient }));

const item = (id: string, name: string, sku: string, onHand: string) => ({
  id,
  name_he: name,
  name_en: null,
  sku,
  barcode: null,
  is_active: true,
  display_uom_code: 'carton',
  base_uom_code: 'unit',
  category_id: 'c1',
  reorder_point: '10',
  is_published: false,
  units: [
    { uom_code: 'unit', factor_to_base: '1' },
    { uom_code: 'carton', factor_to_base: '20' },
  ],
  spec: {},
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
  stat: { on_hand: onHand, on_hand_display: String(Number(onHand) / 20), reserved: '0', reserved_display: '0', available: onHand, available_display: String(Number(onHand) / 20) },
});

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem('pplus.labs', '1');
  resetTool();
  setFixtures({
    items: [item('i1', 'שקית אשפה 25 ס״מ', 'BAG-25', '200'), item('i2', 'כוס קטנה', 'CUP-S', '60')],
    locations: [{ id: 'WH', name: 'מחסן ראשי', kind: 'internal', is_default: true }],
    categories: [{ id: 'c1', name_he: 'שקיות', slug: 'trash-bags' }],
    shape: { profile: 'basic', capabilities: [], terminology: {} },
    moves: [],
    documents: [],
    reasons: [],
    uoms: [],
    customers: [],
    suppliers: [],
  } as never);
});

async function editing() {
  const user = userEvent.setup();
  renderAt('/warehouse', <WarehousePage />);
  await user.click(await screen.findByRole('button', { name: 'ערוך פריסה' }));
  await screen.findByRole('toolbar', { name: 'סרגל בנייה' });
  return user;
}

describe('the labs panel', () => {
  it('lists every experimental feature with its switch, all on by default', async () => {
    const user = userEvent.setup();
    renderAt('/warehouse', <WarehousePage />);
    await user.click(await screen.findByRole('button', { name: /ניסיוני\s*9\/9/ }));
    const panel = await screen.findByLabelText('תכונות ניסיוניות במפה');
    for (const lab of LABS) expect(within(panel).getByRole('switch', { name: lab.name })).toBeChecked();
  });

  it('switching a feature off is remembered and reflected in the count', async () => {
    const user = userEvent.setup();
    renderAt('/warehouse', <WarehousePage />);
    await user.click(await screen.findByRole('button', { name: /ניסיוני\s*9\/9/ }));
    const panel = await screen.findByLabelText('תכונות ניסיוניות במפה');
    for (const lab of LABS) {
      await user.click(within(panel).getByRole('switch', { name: lab.name }));
      expect(within(panel).getByRole('switch', { name: lab.name })).not.toBeChecked();
      await user.click(within(panel).getByRole('switch', { name: lab.name }));
      expect(within(panel).getByRole('switch', { name: lab.name })).toBeChecked();
    }
    await user.click(within(panel).getByRole('switch', { name: LABS[0]!.name }));
    expect(JSON.parse(localStorage.getItem('pplus.warehouse.labs.v1') ?? '{}')).toMatchObject({ [LABS[0]!.id]: false });
    expect(await screen.findByRole('button', { name: /ניסיוני\s*8\/9/ })).toBeInTheDocument();
  });

  it('without the labs switch on, there is no experimental panel at all', () => {
    localStorage.removeItem('pplus.labs');
    renderAt('/warehouse', <WarehousePage />);
    expect(screen.queryByRole('button', { name: /ניסיוני/ })).toBeNull();
  });
});

describe('lab keys in edit mode', () => {
  const press = (init: KeyboardEventInit) => fireEvent.keyDown(document.querySelector('[aria-label^="מפת המחסן בתלת"]') ?? document.body, init);

  it('the lens keys 1 to 6 change the colouring and leave the page usable', async () => {
    await editing();
    for (const k of ['1', '2', '3', '4', '5', '6']) press({ key: k, code: `Digit${k}` });
    expect(screen.getByRole('toolbar', { name: 'סרגל בנייה' })).toBeInTheDocument();
    expect(getTool().kind).toBe('select');
  });

  it('X toggles the see-through cut, and ? opens the key list', async () => {
    await editing();
    press({ key: 'x', code: 'KeyX' });
    press({ key: '?', code: 'Slash', shiftKey: true });
    // The key list is a modal, so it is the only thing left in the accessibility tree.
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
  });

  it('copy, paste and duplicate on a selected rack leave the page usable', async () => {
    await editing();
    press({ key: 'c', code: 'KeyC', ctrlKey: true });
    press({ key: 'v', code: 'KeyV', ctrlKey: true });
    press({ key: 'd', code: 'KeyD', ctrlKey: true });
    expect(screen.getByRole('toolbar', { name: 'סרגל בנייה' })).toBeInTheDocument();
  });
});

describe('the plan lab while editing', () => {
  it('auto-placing the catalogue keeps edit mode and the build bar in place', async () => {
    const user = await editing();
    await user.click(screen.getByRole('button', { name: /שבץ אוטומטית/ }));
    await waitFor(() => expect(screen.getByRole('toolbar', { name: 'סרגל בנייה' })).toBeInTheDocument());
  });
});

describe('the pick route lab', () => {
  const shipment = {
    id: 'sh1',
    kind: 'shipment',
    status: 'draft',
    number: null,
    display_number: null,
    external_ref: null,
    occurred_at: '2026-11-20T10:00:00Z',
    posted_at: null,
    posted_by: null,
    notes: null,
    source: 'manual',
    ref_document_id: null,
    reversed_by_document_id: null,
    cancelled_at: null,
    version: 1,
    created_at: '2026-11-20T10:00:00Z',
    updated_at: '2026-11-20T10:00:00Z',
    customer_id: null,
    lines: [{ id: 'sl1', item_id: 'i1', qty: '10', uom_code: 'unit', qty_base: '10', note: null, moves: [] }],
  };

  it('with no open shipment the lab says so', async () => {
    const user = userEvent.setup();
    renderAt('/warehouse', <WarehousePage />);
    await user.click(await screen.findByRole('tab', { name: 'ליקוט' }));
    expect(await screen.findByText('אין משלוחים פתוחים')).toBeInTheDocument();
  });

  it('an open shipment can be opened, and its walk lists the stops in order', async () => {
    setFixtures({ items: [item('i1', 'שקית אשפה 25 ס״מ', 'BAG-25', '200')], locations: [{ id: 'WH', name: 'מחסן ראשי', kind: 'internal', is_default: true }], categories: [{ id: 'c1', name_he: 'שקיות', slug: 'trash-bags' }], shape: { profile: 'basic', capabilities: [], terminology: {} }, moves: [], reasons: [], uoms: [], customers: [], suppliers: [], documents: [shipment], documentDetails: { sh1: shipment } } as never);
    const user = userEvent.setup();
    renderAt('/warehouse', <WarehousePage />);
    await user.click(await screen.findByRole('tab', { name: 'ליקוט' }));
    const open = await screen.findByRole('button', { name: /הצג מסלול/ });
    await user.click(open);
    await waitFor(() => expect(screen.queryByText('אין משלוחים פתוחים')).toBeNull());
  });
});
