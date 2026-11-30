import { screen, waitFor, within, configure } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeApiClient, setFixtures } from '@/test/fakeApi';
import { renderAt } from '@/test/render';
import { HandledError, type ShipmentDraftApi } from '@/features/documents/use-shipment-draft';
import { toast } from 'sonner';
import type { Line } from '@/features/documents/lines';
import { LoadingPanel } from './loading-panel';

configure({ asyncUtilTimeout: 10_000, defaultHidden: true });
vi.setConfig({ testTimeout: 30_000 });

vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn(), message: vi.fn() } }));
vi.mock('@/api/client', async (orig) => ({ ...(await orig<typeof import('@/api/client')>()), api: fakeApiClient }));

const truck = (id: string, name: string, over: Record<string, unknown> = {}) => ({
  id,
  name,
  plate: '12-345-67',
  kind: 'medium',
  payload_kg: '1000',
  cargo_length_m: '6',
  cargo_width_m: '2.4',
  cargo_height_m: '2.5',
  driver_name: null,
  is_active: true,
  pallet_spots: 6,
  created_at: '2026-01-01T00:00:00Z',
  ...over,
});

const item = (id: string, name: string, over: Record<string, unknown> = {}) => ({
  id,
  name_he: name,
  name_en: null,
  sku: `SKU-${id}`,
  barcode: null,
  is_active: true,
  display_uom_code: 'unit',
  base_uom_code: 'unit',
  category_id: 'c1',
  reorder_point: '0',
  is_published: false,
  units: [{ uom_code: 'unit', factor_to_base: '1' }],
  spec: { net_weight_g: '1000' },
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
  stat: { on_hand: '500', on_hand_display: '500', reserved: '0', reserved_display: '0', available: '500', available_display: '500' },
  ...over,
});

const line = (key: string, itemId: string, qty: string, vehicleId: string): Line => ({ key, item_id: itemId, qty, uom_code: 'unit', sign: 1, expected: '', note: '', vehicle_id: vehicleId });

beforeEach(() => {
  vi.mocked(toast.error).mockClear();
  setFixtures({
    vehicles: [truck('t1', 'משאית 1'), truck('t2', 'משאית 2')],
    items: [item('i1', 'שקית אשפה'), item('i2', 'שקית קטנה')],
    shape: { profile: 'basic', capabilities: [], terminology: {} },
    locations: [],
  } as never);
});

function fakeDraft(lines: Line[], over: Partial<ShipmentDraftApi> = {}): ShipmentDraftApi {
  return {
    doc: { id: 'd1', status: 'draft', version: 1, lines: [] } as never,
    lines,
    add: vi.fn(() => 'k'),
    setQty: vi.fn(),
    remove: vi.fn(),
    move: vi.fn(),
    replace: vi.fn(),
    trucks: [],
    addTruck: vi.fn(),
    removeTruck: vi.fn(),
    post: vi.fn(async () => undefined),
    status: 'idle' as never,
    conflict: false,
    needsApproval: false,
    approve: vi.fn(async () => undefined),
    ...over,
  };
}

function panel(draft: ShipmentDraftApi, over: Partial<Parameters<typeof LoadingPanel>[0]> = {}) {
  const props = {
    draft,
    truckId: 't1',
    trucks: ['t1', 't2'],
    mode: 'side' as const,
    queued: 0,
    overflow: 0,
    selectedPallet: null,
    shortOnShelves: new Set<string>(),
    onSelectTruck: vi.fn(),
    onAddTruck: vi.fn(),
    onRemoveTruck: vi.fn(),
    onHoverItem: vi.fn(),
    onFinishTrips: vi.fn(),
    onBack: vi.fn(),
    onDispatch: vi.fn(),
    onClearPallet: vi.fn(),
    ...over,
  };
  const utils = renderAt('/warehouse', <LoadingPanel {...props} />);
  return { ...utils, props, draft };
}

describe('LoadingPanel', () => {
  it('plus adds a pallet via draft.add', async () => {
    const user = userEvent.setup();
    const { draft } = panel(fakeDraft([]));
    await user.click(await screen.findByRole('button', { name: /העמס שקית אשפה על משאית 1/ }));
    expect(draft.add).toHaveBeenCalledWith('i1', 't1');
  });

  it('an approved shipment is read-only: no plus, no quantity, move or remove controls', async () => {
    const approved = fakeDraft([line('k1', 'i1', '2', 't1')], { doc: { id: 'd1', status: 'approved', version: 1, lines: [] } as never });
    panel(approved);
    expect(await screen.findByText('המשלוח הזה כבר לא ניתן לעריכה.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /העמס/ })).toBeNull();
    expect(screen.queryByRole('list', { name: 'מוצרים' })).toBeNull();
  });

  it('a pallet of an approved shipment opens with no quantity, move or remove controls', async () => {
    const approved = fakeDraft([line('k1', 'i1', '2', 't1')], { doc: { id: 'd1', status: 'approved', version: 1, lines: [] } as never });
    panel(approved, { selectedPallet: { vehicleId: 't1', itemId: 'i1' }, mode: 'sheet' });
    const details = await screen.findByRole('group', { name: 'פרטי משטח' });
    expect(within(details).queryAllByRole('button')).toHaveLength(0);
  });

  it('hovering a product tells the scene which one to pulse', async () => {
    const user = userEvent.setup();
    const { props } = panel(fakeDraft([]));
    const plus = await screen.findByRole('button', { name: /העמס שקית אשפה/ });
    await user.hover(plus);
    expect(props.onHoverItem).toHaveBeenLastCalledWith('i1');
    await user.unhover(plus);
    expect(props.onHoverItem).toHaveBeenLastCalledWith(null);
  });

  it('says so under a product the shelves cannot supply', async () => {
    panel(fakeDraft([]), { shortOnShelves: new Set(['i2']) });
    expect(await screen.findByText('אין מספיק על המדפים')).toBeInTheDocument();
    expect(screen.getAllByText('אין מספיק על המדפים')).toHaveLength(1);
  });

  it('queue chip finishes trips', async () => {
    const user = userEvent.setup();
    const { props } = panel(fakeDraft([]), { queued: 4 });
    await user.click(await screen.findByRole('button', { name: '4 בדרך' }));
    expect(props.onFinishTrips).toHaveBeenCalledTimes(1);
  });

  it('shows no queue chip when nothing is on the way, and the overflow badge only when something overflows', async () => {
    const { unmount } = panel(fakeDraft([]));
    await screen.findByRole('button', { name: /העמס שקית אשפה/ });
    expect(screen.queryByText(/בדרך/)).toBeNull();
    expect(screen.queryByText(/חורגים/)).toBeNull();
    unmount();
    panel(fakeDraft([]), { overflow: 3 });
    expect(await screen.findByText('+3 חורגים')).toBeInTheDocument();
  });

  it('sheet shows pallet details with back button', async () => {
    const user = userEvent.setup();
    const { props, draft } = panel(fakeDraft([line('l1', 'i1', '2', 't1')]), { mode: 'sheet', selectedPallet: { vehicleId: 't1', itemId: 'i1' } });
    const details = await screen.findByRole('group', { name: 'פרטי משטח' });
    expect(within(details).getByRole('textbox', { name: 'כמות' })).toHaveValue('2');
    expect(screen.queryByRole('button', { name: /העמס שקית אשפה/ })).toBeNull();
    await user.click(within(details).getByRole('button', { name: 'עוד' }));
    expect(draft.setQty).toHaveBeenCalledWith('l1', '3');
    await user.click(screen.getByRole('button', { name: 'חזרה למוצרים' }));
    expect(props.onClearPallet).toHaveBeenCalledTimes(1);
  });

  it('side mode keeps the products list even with a pallet selected (the view draws the popover)', async () => {
    panel(fakeDraft([line('l1', 'i1', '2', 't1')]), { mode: 'side', selectedPallet: { vehicleId: 't1', itemId: 'i1' } });
    expect(await screen.findByRole('button', { name: /העמס שקית אשפה/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'חזרה למוצרים' })).toBeNull();
  });

  it('dispatch asks to confirm then posts', async () => {
    const user = userEvent.setup();
    const { props, draft } = panel(fakeDraft([line('l1', 'i1', '2', 't1')]));
    await user.click(await screen.findByRole('button', { name: 'שגר משאית' }));
    expect(draft.post).not.toHaveBeenCalled();
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'שגר משאית' }));
    await waitFor(() => expect(draft.post).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(props.onDispatch).toHaveBeenCalledTimes(1));
  });

  it('a failed post does not dispatch', async () => {
    const user = userEvent.setup();
    const { props, draft } = panel(fakeDraft([line('l1', 'i1', '2', 't1')], { post: vi.fn(async () => Promise.reject(new Error('save failed'))) }));
    await user.click(await screen.findByRole('button', { name: 'שגר משאית' }));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'שגר משאית' }));
    await waitFor(() => expect(draft.post).toHaveBeenCalled());
    expect(props.onDispatch).not.toHaveBeenCalled();
  });

  it('with approval required it offers to approve, not to dispatch', async () => {
    const user = userEvent.setup();
    const { props, draft } = panel(fakeDraft([line('l1', 'i1', '2', 't1')], { needsApproval: true }));
    expect(screen.queryByRole('button', { name: 'שגר משאית' })).toBeNull();
    await user.click(await screen.findByRole('button', { name: 'אשר לרישום' }));
    await waitFor(() => expect(draft.approve).toHaveBeenCalledTimes(1));
    expect(draft.post).not.toHaveBeenCalled();
    expect(props.onDispatch).not.toHaveBeenCalled();
  });

  it('an approved shipment takes no edits but is still dispatched from here', async () => {
    const user = userEvent.setup();
    const { props, draft } = panel(fakeDraft([line('l1', 'i1', '2', 't1')], { doc: { id: 'd1', status: 'approved', version: 1, lines: [] } as never }));
    expect(screen.queryByRole('button', { name: /העמס/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'הוסף משאית' })).toBeNull();
    const go = await screen.findByRole('button', { name: 'שגר משאית' });
    expect(go).toBeEnabled();
    await user.click(go);
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'שגר משאית' }));
    await waitFor(() => expect(draft.post).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(props.onDispatch).toHaveBeenCalledTimes(1));
  });

  it('a posted shipment cannot be dispatched again', async () => {
    panel(fakeDraft([line('l1', 'i1', '2', 't1')], { doc: { id: 'd1', status: 'posted', version: 1, lines: [] } as never }));
    expect(await screen.findByRole('button', { name: 'שגר משאית' })).toBeDisabled();
  });

  it('a draft that needs approval still offers "אשר לרישום"', async () => {
    panel(fakeDraft([line('l1', 'i1', '2', 't1')], { needsApproval: true }));
    expect(await screen.findByRole('button', { name: 'אשר לרישום' })).toBeEnabled();
  });

  it('"הוסף משאית" lists the free active trucks only', async () => {
    const user = userEvent.setup();
    setFixtures({ vehicles: [truck('t1', 'משאית 1'), truck('t2', 'משאית 2'), truck('t3', 'משאית 3'), truck('t4', 'ישנה', { is_active: false })] } as never);
    const { props } = panel(fakeDraft([]), { trucks: ['t1', 't2'] });
    await user.click(await screen.findByRole('button', { name: 'הוסף משאית' }));
    const items = await screen.findAllByRole('menuitem');
    expect(items).toHaveLength(1);
    expect(items[0]).toHaveTextContent('משאית 3');
    await user.click(items[0]!);
    expect(props.onAddTruck).toHaveBeenCalledWith('t3');
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('says so when every active truck is on the shipment already', async () => {
    const user = userEvent.setup();
    panel(fakeDraft([]));
    await user.click(await screen.findByRole('button', { name: 'הוסף משאית' }));
    expect(await screen.findByText('כל המשאיות הפעילות כבר במשלוח.')).toBeInTheDocument();
  });

  it('removes the truck being loaded, but not the last one', async () => {
    const user = userEvent.setup();
    const { props, unmount } = panel(fakeDraft([]));
    await user.click(await screen.findByRole('button', { name: 'הסר את משאית 1 מהמשלוח' }));
    expect(props.onRemoveTruck).toHaveBeenCalledWith('t1');
    unmount();
    panel(fakeDraft([]), { trucks: ['t1'] });
    await screen.findByRole('tab', { name: /משאית 1/ });
    expect(screen.queryByRole('button', { name: /הסר את/ })).toBeNull();
  });

  it('a failure the screen already reported is not reported again', async () => {
    const user = userEvent.setup();
    const { draft } = panel(fakeDraft([line('l1', 'i1', '2', 't1')], { post: vi.fn(async () => Promise.reject(new HandledError())) }));
    await user.click(await screen.findByRole('button', { name: 'שגר משאית' }));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'שגר משאית' }));
    await waitFor(() => expect(draft.post).toHaveBeenCalled());
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(toast.error).not.toHaveBeenCalled();
  });

  it('a failure nobody reported is reported once', async () => {
    const user = userEvent.setup();
    panel(fakeDraft([line('l1', 'i1', '2', 't1')], { post: vi.fn(async () => Promise.reject(new Error('boom'))) }));
    await user.click(await screen.findByRole('button', { name: 'שגר משאית' }));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'שגר משאית' }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1));
  });

  it('back to the warehouse', async () => {
    const user = userEvent.setup();
    const { props } = panel(fakeDraft([]));
    await user.click(await screen.findByRole('button', { name: 'חזרה למחסן' }));
    expect(props.onBack).toHaveBeenCalledTimes(1);
  });

  it('over-limit meter is red and dispatch is blocked', async () => {
    // 1,500 kg on a 1,000 kg truck
    panel(fakeDraft([line('l1', 'i1', '1500', 't1')]));
    const meter = await screen.findByRole('meter', { name: 'משקל' });
    await waitFor(() => expect(meter.firstElementChild).toHaveClass('bg-danger'));
    expect(screen.getByRole('alert')).toHaveTextContent('עומס יתר');
    expect(screen.getByRole('button', { name: 'שגר משאית' })).toBeDisabled();
  });

  it('auto-split is offered when a truck is over and there is another', async () => {
    const user = userEvent.setup();
    const { draft } = panel(fakeDraft([line('l1', 'i1', '1500', 't1')]));
    await user.click(await screen.findByRole('button', { name: /חלק אוטומטית/ }));
    expect(draft.replace).toHaveBeenCalledTimes(1);
  });

  it('switching trucks', async () => {
    const user = userEvent.setup();
    const { props } = panel(fakeDraft([]));
    await user.click(await screen.findByRole('tab', { name: /משאית 2/ }));
    expect(props.onSelectTruck).toHaveBeenCalledWith('t2');
  });

  it('the search narrows the products', async () => {
    const user = userEvent.setup();
    panel(fakeDraft([]));
    await screen.findByRole('button', { name: /העמס שקית אשפה/ });
    await user.type(screen.getByRole('textbox', { name: 'חיפוש מוצר להעמסה' }), 'קטנה');
    await waitFor(() => expect(screen.queryByRole('button', { name: /העמס שקית אשפה/ })).toBeNull());
    expect(screen.getByRole('button', { name: /העמס שקית קטנה/ })).toBeInTheDocument();
  });

  it('dragging a product onto the stage adds a pallet to the truck being loaded', async () => {
    const user = userEvent.setup();
    const { draft } = panel(fakeDraft([]));
    const stage = document.createElement('div');
    stage.setAttribute('data-loading-stage', '');
    document.body.append(stage);
    const original = document.elementFromPoint;
    document.elementFromPoint = () => stage;
    try {
      const plus = await screen.findByRole('button', { name: /העמס שקית אשפה על משאית 1/ });
      await user.pointer([{ keys: '[MouseLeft>]', target: plus, coords: { clientX: 10, clientY: 10 } }, { coords: { clientX: 60, clientY: 60 } }, { keys: '[/MouseLeft]' }]);
      expect(draft.add).toHaveBeenCalledWith('i1', 't1');
      expect(draft.add).toHaveBeenCalledTimes(1);
    } finally {
      document.elementFromPoint = original;
      stage.remove();
    }
  });
});
