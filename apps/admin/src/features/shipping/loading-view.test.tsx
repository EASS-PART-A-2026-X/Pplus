import { act, configure, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { useSearchParams } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fake, fakeApiClient, setFixtures } from '@/test/fakeApi';
import { ApiError } from '@/api/client';
import type { Line } from '@/features/documents/lines';
import type { ShipmentDraftApi } from '@/features/documents/use-shipment-draft';
import type { Layout } from '@/features/warehouse/model';
import type { WarehouseScene } from '@/features/warehouse/scene';
import { renderAt } from '@/test/render';
import { toast } from 'sonner';
import { LoadingView, TAKEN_MSG, type LoadingViewProps } from './loading-view';

configure({ asyncUtilTimeout: 10_000, defaultHidden: true });
vi.setConfig({ testTimeout: 30_000 });

vi.mock('@/api/client', async (orig) => ({ ...(await orig<typeof import('@/api/client')>()), api: fakeApiClient }));

/* ── the scene extensions, the docks and the draft are stood in for: this tests the glue ── */

const h = vi.hoisted(() => ({
  loading: undefined as never as Record<string, any>,
  forklift: undefined as never as Record<string, any>,
  cb: undefined as never as { onEmptyDockTap: (id: string, at: { x: number; y: number }) => void; onTruckTap: (id: string) => void },
  rows: [] as Record<string, unknown>[],
  assign: undefined as never as ReturnType<typeof vi.fn>,
  unassign: undefined as never as ReturnType<typeof vi.fn>,
  trucks: [] as string[],
  addTruck: undefined as never as ReturnType<typeof vi.fn>,
  removeTruck: undefined as never as ReturnType<typeof vi.fn>,
  refetch: undefined as never as ReturnType<typeof vi.fn>,
  lines: [] as Line[],
  docLines: 0,
  status: 'draft',
}));

vi.mock('sonner', () => ({ toast: { error: vi.fn(), message: vi.fn(), success: vi.fn() } }));
vi.mock('./loading-ext', () => ({
  createLoadingExt: (_s: unknown, cb: typeof h.cb) => {
    h.cb = cb;
    h.loading = {
      setTrucks: vi.fn(),
      enter: vi.fn(),
      leave: vi.fn(),
      setFocusRacks: vi.fn(),
      pulseSlots: vi.fn(() => ({ offscreen: [] })),
      glance: vi.fn(),
      truckAt: vi.fn(() => ({ setReserved: vi.fn(), driveOff: vi.fn() })),
    };
    return h.loading;
  },
}));
vi.mock('./forklift-ext', () => ({
  createForkliftExt: () => {
    h.forklift = { load: vi.fn(), cancel: vi.fn(), finishAll: vi.fn() };
    return h.forklift;
  },
}));
vi.mock('./use-docks', async (orig) => ({
  ...(await orig<typeof import('./use-docks')>()),
  useDocks: () => ({ data: h.rows, isSuccess: true, isPending: false, refetch: h.refetch }),
  useAssignDock: () => ({ mutateAsync: h.assign, isPending: false }),
  useUnassignDock: () => ({ mutate: h.unassign, isPending: false }),
}));
vi.mock('@/features/documents/use-shipment-draft', () => ({
  useShipmentDraft: (): ShipmentDraftApi => ({
    doc: { id: 'd1', status: h.status, version: 1, number: 7, display_number: 'SHP-7', lines: Array.from({ length: h.docLines }) } as never,
    lines: h.lines,
    add: vi.fn(() => 'k'),
    setQty: vi.fn(),
    remove: vi.fn(),
    move: vi.fn(),
    replace: vi.fn(),
    trucks: h.trucks,
    addTruck: h.addTruck as never,
    removeTruck: h.removeTruck as never,
    post: vi.fn(async () => undefined),
    status: 'idle' as never,
    conflict: false,
    needsApproval: false,
    approve: vi.fn(async () => undefined),
  }),
}));

/* ── fixtures ── */

const truck = (id: string) => ({ id, name: `משאית ${id}`, plate: '12-345-67', kind: 'medium', payload_kg: '5000', cargo_length_m: '6', cargo_width_m: '2.4', cargo_height_m: '2.5', driver_name: null, is_active: true, pallet_spots: 6, created_at: '2026-01-01T00:00:00Z' });
const item = (id: string) => ({
  id,
  name_he: `מוצר ${id}`,
  sku: `SKU-${id}`,
  barcode: null,
  is_active: true,
  display_uom_code: 'unit',
  base_uom_code: 'unit',
  category_id: 'c1',
  reorder_point: '0',
  is_published: false,
  units: [
    { uom_code: 'unit', factor_to_base: '1' },
    { uom_code: 'pallet', factor_to_base: '10' },
  ],
  spec: { net_weight_g: '1000' },
  stat: { on_hand: '500', on_hand_display: '500', reserved: '0', reserved_display: '0', available: '500', available_display: '500' },
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
});
const line = (key: string, qty: string, vehicle = 'v1'): Line => ({ key, item_id: 'i1', qty, uom_code: 'pallet', sign: 1, expected: '', note: '', vehicle_id: vehicle });
const row = (over: Record<string, unknown> = {}) => ({ document_id: 'd1', document_number: 'SHP-7', document_date: '2026-11-24', partner_name: 'לקוח', vehicle_id: 'v1', location_id: 'loc', dock_id: 'dk1', ...over });

const layout = {
  width: 40,
  depth: 20,
  zones: [],
  racks: [{ id: 'r1', zoneId: 'z', code: 'A-01', x: 5, z: 5, bays: 2, levels: 2, rot: 0, kind: 'rack' }],
  docks: [
    { id: 'dk1', label: 'D1', x: 5 },
    { id: 'dk2', label: 'D2', x: 10 },
    { id: 'dk3', label: 'D3', x: 15 },
  ],
  assign: { 'r1/1/1': 'i1' },
  slotCapacity: 40,
} as unknown as Layout;

let sc: WarehouseScene;
const makeScene = (): WarehouseScene =>
  ({
    three: { host: document.createElement('div') },
    use: () => () => {},
    setInsets: vi.fn(),
    setHomeYard: vi.fn(),
    uncoveredAspect: 1,
    covered: { left: 0, right: 0, top: 0, bottom: 0 },
    current: { layout },
  }) as never;

beforeEach(() => {
  sc = makeScene();
  h.rows = [row()];
  h.lines = [];
  h.docLines = 0;
  h.status = 'draft';
  h.assign = vi.fn(async (a: { documentId: string; vehicleId: string; locationId: string; dockId: string | null }) => ({ document_id: a.documentId, vehicle_id: a.vehicleId, location_id: a.locationId, dock_id: a.dockId }));
  h.refetch = vi.fn();
  h.unassign = vi.fn();
  h.addTruck = vi.fn();
  h.removeTruck = vi.fn();
  setFixtures({
    vehicles: [truck('v1'), truck('v2')],
    items: [item('i1'), item('i2')],
    customers: [{ id: 'c1', name: 'עיריית חולון', is_active: true }],
    locations: [{ id: 'loc', name: 'מחסן ראשי', is_default: true }],
    shape: { profile: 'basic', capabilities: [], terminology: {} },
    documents: [{ id: 'd1', kind: 'shipment', status: 'draft', partner_id: 'c1', line_count: 0, occurred_at: '2026-11-24T08:00:00Z', display_number: 'SHP-7' }],
    documentDetails: { d1: { id: 'd1', kind: 'shipment', status: 'draft', version: 1, lines: [], customer_id: 'c1' } },
  } as never);
});

type Over = Partial<LoadingViewProps>;
const props = (over: Over = {}): LoadingViewProps => ({
  scene: sc,
  documentId: 'd1',
  vehicleId: 'v1',
  layout,
  locationId: 'loc',
  stock: { 'r1/1/1': { itemId: 'i1', qty: 100, capacity: 40 } },
  mode: 'warehouse',
  onLeave: vi.fn(),
  onOpen: vi.fn(),
  ...over,
});

const mount = (over: Over = {}) => {
  const p = props(over);
  return { p, ...renderAt('/warehouse', <LoadingView {...p} />) };
};

describe('LoadingView', () => {
  it('URL with load param opens the panel and calls enter', async () => {
    function Harness() {
      const [params] = useSearchParams();
      return <LoadingView {...props({ documentId: params.get('load'), vehicleId: params.get('truck') })} />;
    }
    renderAt('/warehouse?load=d1&truck=v1', <Harness />);
    expect(await screen.findByRole('complementary', { name: 'העמסה' })).toBeInTheDocument();
    await waitFor(() => expect(h.loading.enter).toHaveBeenCalledWith('d1|v1', { instant: true }));
    expect(screen.getByRole('navigation', { name: 'מיקום' })).toHaveTextContent('רמפה D1');
    expect(screen.getByRole('navigation', { name: 'מיקום' })).toHaveTextContent('משלוח #SHP-7');
  });

  it('Esc leaves and clears the param', async () => {
    function Harness() {
      const [params, set] = useSearchParams();
      return <LoadingView {...props({ documentId: params.get('load'), vehicleId: params.get('truck'), onLeave: () => set({}) })} />;
    }
    const { router } = renderAt('/warehouse?load=d1&truck=v1', <Harness />);
    await screen.findByRole('complementary', { name: 'העמסה' });
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(router.state.location.search).toBe(''));
    await waitFor(() => expect(screen.queryByRole('complementary', { name: 'העמסה' })).toBeNull());
    expect(h.forklift.finishAll).toHaveBeenCalled();
    expect(h.loading.leave).toHaveBeenCalled();
  });

  it('draws every truck of the warehouse at the overview', async () => {
    mount({ documentId: null, vehicleId: null });
    await waitFor(() => expect(h.loading.setTrucks).toHaveBeenCalled());
    const trucks = h.loading.setTrucks.mock.calls.at(-1)![0] as { id: string; dockId: string | null; mine: boolean; badge: string }[];
    expect(trucks.map((t) => [t.id, t.dockId, t.mine])).toEqual([['d1|v1', 'dk1', true]]);
    expect(trucks[0]!.badge).toBe('D1 · 0/15 משטחים');
  });

  describe('in the shipment editor', () => {
    const editor = (over: Over = {}) => mount({ mode: 'editor', ownDocumentId: 'd1', ...over });

    it('at the overview only the truck of this shipment is mine; the others are muted', async () => {
      h.rows = [row(), row({ document_id: 'd2', vehicle_id: 'v2', dock_id: 'dk2' })];
      editor({ documentId: null, vehicleId: null });
      await waitFor(() => expect(h.loading.setTrucks).toHaveBeenCalled());
      const trucks = h.loading.setTrucks.mock.calls.at(-1)![0] as { id: string; documentId: string; mine: boolean }[];
      expect(trucks.map((t) => [t.documentId, t.id, t.mine])).toEqual([
        ['d1', 'd1|v1', true],
        ['d2', 'd2|v2', false],
      ]);
    });

    it('tapping the truck of another shipment reports that shipment, not this one', async () => {
      h.rows = [row(), row({ document_id: 'd2', vehicle_id: 'v2', dock_id: 'dk2' })];
      const onOpen = vi.fn();
      editor({ documentId: null, vehicleId: null, onOpen });
      await waitFor(() => expect(h.cb).toBeDefined());
      act(() => h.cb.onTruckTap('d2|v2'));
      expect(onOpen).toHaveBeenCalledWith('d2', 'v2');
    });

    it('an empty ramp offers no new shipment', async () => {
      editor({ documentId: null, vehicleId: null });
      await waitFor(() => expect(h.cb).toBeDefined());
      act(() => h.cb.onEmptyDockTap('dk2', { x: 200, y: 120 }));
      expect(screen.queryByRole('dialog', { name: /משלוח חדש/ })).toBeNull();
    });

    it('takes the lines from the draft it is given, not from the shipment hook', async () => {
      const mine: ShipmentDraftApi = {
        doc: { id: 'd1', status: 'draft', version: 1, number: 7, display_number: 'SHP-7', lines: [{}, {}] } as never,
        lines: [line('k1', '2')],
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
      };
      editor({ draft: mine });
      await waitFor(() => expect(screen.getByTestId('truck-pallets')).toHaveAttribute('data-total', '2'));
    });

    it('a preview shows only the scene: no panel, no way back', async () => {
      editor({ preview: true });
      await waitFor(() => expect(screen.getByTestId('truck-pallets')).toBeInTheDocument());
      expect(screen.queryByRole('complementary', { name: 'העמסה' })).toBeNull();
      expect(screen.queryByRole('navigation', { name: 'מיקום' })).toBeNull();
    });
  });

  describe('an empty ramp', () => {
    const tap = async () => {
      mount({ documentId: null, vehicleId: null });
      await waitFor(() => expect(h.cb).toBeDefined());
      act(() => h.cb.onEmptyDockTap('dk2', { x: 200, y: 120 }));
      return screen.findByRole('dialog', { name: 'משלוח חדש ברמפה D2' });
    };
    const fill = async (form: HTMLElement) => {
      await within(form).findByRole('option', { name: 'עיריית חולון' });
      await userEvent.selectOptions(within(form).getByLabelText(/לקוח/), 'c1');
      await userEvent.click(within(form).getByRole('button', { name: 'פתח משלוח' }));
    };

    it('empty dock popover creates a draft at that dock', async () => {
      const onOpen = vi.fn();
      mount({ documentId: null, vehicleId: null, onOpen });
      await waitFor(() => expect(h.cb).toBeDefined());
      act(() => h.cb.onEmptyDockTap('dk2', { x: 200, y: 120 }));
      const form = await screen.findByRole('dialog', { name: 'משלוח חדש ברמפה D2' });
      // Nothing is created by the tap itself.
      expect(fake.calls.filter((c) => c.method === 'POST')).toEqual([]);
      await fill(form);
      await waitFor(() => expect(onOpen).toHaveBeenCalledWith('new-sh', 'v2'));
      expect(fake.calls.find((c) => c.method === 'POST')?.body).toMatchObject({ customer_id: 'c1' });
      expect(h.assign).toHaveBeenCalledWith(expect.objectContaining({ documentId: 'new-sh', vehicleId: 'v2', locationId: 'loc', dockId: 'dk2' }));
    });

    it('cancel leaves nothing behind', async () => {
      const form = await tap();
      await userEvent.click(within(form).getByRole('button', { name: 'ביטול' }));
      expect(screen.queryByRole('dialog', { name: /משלוח חדש/ })).toBeNull();
      expect(fake.calls.filter((c) => c.method === 'POST')).toEqual([]);
    });

    it('dock.taken shows the message and refreshes', async () => {
      h.assign.mockRejectedValueOnce(new ApiError(409, { code: 'dock.taken', message_he: 'תפוס' }));
      const form = await tap();
      await fill(form);
      expect(await within(form).findByText(TAKEN_MSG)).toBeInTheDocument();
      expect(h.refetch).toHaveBeenCalled();
      // The draft made for the ramp went with it.
      expect(fake.calls.some((c) => c.method === 'DELETE' && c.path === '/api/v1/documents/{document_id}')).toBe(true);
    });
  });

  it('move to ramp lists only free docks', async () => {
    mount();
    const menu = await screen.findByRole('button', { name: /רמפה D1, העבר לרמפה אחרת/ });
    menu.focus();
    await userEvent.keyboard('{Enter}');
    const items = await screen.findAllByRole('menuitem');
    // D1 is this truck's own; D2 and D3 are free.
    expect(items.map((i) => i.textContent)).toEqual(['רמפה D2', 'רמפה D3']);
    await userEvent.click(items[0]!);
    await waitFor(() => expect(h.assign).toHaveBeenCalledWith(expect.objectContaining({ documentId: 'd1', vehicleId: 'v1', dockId: 'dk2' })));
  });

  it('a ramp taken meanwhile says so and refreshes the list', async () => {
    h.assign.mockRejectedValueOnce(new ApiError(409, { code: 'dock.taken', message_he: 'תפוס' }));
    mount();
    const menu = await screen.findByRole('button', { name: /העבר לרמפה אחרת/ });
    menu.focus();
    await userEvent.keyboard('{Enter}');
    await userEvent.click((await screen.findAllByRole('menuitem'))[0]!);
    await waitFor(() => expect(h.refetch).toHaveBeenCalled());
    expect(toast.error).toHaveBeenCalledWith(TAKEN_MSG);
  });

  it('an approved shipment is read-only: no move to ramp, no add controls', async () => {
    h.status = 'approved';
    h.lines = [line('k1', '1')];
    h.docLines = 1;
    mount();
    expect(await screen.findByText('המשלוח הזה כבר לא ניתן לעריכה.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /העמס/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /העבר לרמפה אחרת/ })).toBeNull();
  });

  describe('trucks of the shipment', () => {
    function Harness() {
      const [, bump] = useState(0);
      (globalThis as { bump?: () => void }).bump = () => bump((n) => n + 1);
      return <LoadingView {...props({ onOpen })} />;
    }
    const onOpen = vi.fn();
    const change = (lines: Line[]) => {
      h.lines = lines;
      act(() => (globalThis as unknown as { bump: () => void }).bump());
    };
    const two = async () => {
      onOpen.mockClear();
      h.rows = [row(), row({ vehicle_id: 'v2', dock_id: 'dk2' })];
      h.lines = [line('k1', '1', 'v1'), line('k2', '1', 'v2')];
      h.docLines = 2;
      renderAt('/warehouse', <Harness />);
      await screen.findByRole('complementary', { name: 'העמסה' });
    };

    it('"הוסף משאית" lists the free active trucks and gives the new one the first free ramp', async () => {
      await (async () => {
        onOpen.mockClear();
        h.lines = [line('k1', '1', 'v1')];
        h.docLines = 1;
        renderAt('/warehouse', <Harness />);
        await screen.findByRole('complementary', { name: 'העמסה' });
      })();
      await userEvent.click(screen.getByRole('button', { name: 'הוסף משאית' }));
      const items = await screen.findAllByRole('menuitem');
      expect(items).toHaveLength(1); // v1 is on the shipment already
      expect(items[0]).toHaveTextContent('משאית v2');
      await userEvent.click(items[0]!);
      await waitFor(() => expect(h.assign).toHaveBeenCalledWith({ documentId: 'd1', vehicleId: 'v2', locationId: 'loc', dockId: null, candidates: ['dk1', 'dk2', 'dk3'] }));
      expect(h.addTruck).toHaveBeenCalledWith('v2');
      await waitFor(() => expect(onOpen).toHaveBeenCalledWith('d1', 'v2'));
    });

    it('a truck that cannot be added is taken out of the draft again', async () => {
      h.lines = [line('k1', '1', 'v1')];
      h.docLines = 1;
      h.assign.mockRejectedValueOnce(new ApiError(500, { code: 'x', message_he: 'שגיאה' }));
      renderAt('/warehouse', <Harness />);
      await screen.findByRole('complementary', { name: 'העמסה' });
      await userEvent.click(screen.getByRole('button', { name: 'הוסף משאית' }));
      await userEvent.click((await screen.findAllByRole('menuitem'))[0]!);
      await waitFor(() => expect(h.removeTruck).toHaveBeenCalledWith('v2'));
    });

    it('removing a truck moves its lines to the other one, frees its ramp and shows the other', async () => {
      await two();
      await userEvent.click(await screen.findByRole('button', { name: 'הסר את משאית v1 מהמשלוח' }));
      expect(h.removeTruck).toHaveBeenCalledWith('v1', 'v2');
      expect(h.unassign).toHaveBeenCalledWith({ documentId: 'd1', vehicleId: 'v1' }, expect.anything());
      expect(onOpen).toHaveBeenCalledWith('d1', 'v2');
    });

    it('the last truck cannot be removed', async () => {
      h.lines = [line('k1', '1', 'v1')];
      h.docLines = 1;
      renderAt('/warehouse', <Harness />);
      await screen.findByRole('complementary', { name: 'העמסה' });
      expect(screen.queryByRole('button', { name: /הסר את/ })).toBeNull();
    });

    it('a truck whose lines all moved to another one leaves the shipment and frees its ramp', async () => {
      await two();
      change([line('k1', '1', 'v2'), line('k2', '1', 'v2')]);
      await waitFor(() => expect(h.unassign).toHaveBeenCalledWith({ documentId: 'd1', vehicleId: 'v1' }, expect.anything()));
      expect(h.removeTruck).toHaveBeenCalledWith('v1', undefined);
      expect(h.unassign).toHaveBeenCalledTimes(1);
    });

    it('a truck whose pallet was deleted stays: it is only empty', async () => {
      await two();
      change([line('k2', '1', 'v2')]);
      await waitFor(() => expect(h.forklift.cancel).toBeDefined());
      expect(h.unassign).not.toHaveBeenCalled();
    });
  });

  describe('the same vehicle on two open shipments', () => {
    it('is drawn once for each, at its own ramp', async () => {
      h.rows = [row(), row({ document_id: 'd2', vehicle_id: 'v1', dock_id: 'dk2' })];
      mount({ documentId: null, vehicleId: null });
      await waitFor(() => expect(h.loading.setTrucks).toHaveBeenCalled());
      const trucks = h.loading.setTrucks.mock.calls.at(-1)![0] as { id: string; dockId: string | null }[];
      expect(trucks.map((t) => [t.id, t.dockId])).toEqual([
        ['d1|v1', 'dk1'],
        ['d2|v1', 'dk2'],
      ]);
    });

    it('tapping the second one opens the second shipment', async () => {
      h.rows = [row(), row({ document_id: 'd2', vehicle_id: 'v1', dock_id: 'dk2' })];
      const onOpen = vi.fn();
      mount({ documentId: null, vehicleId: null, onOpen });
      await waitFor(() => expect(h.cb).toBeDefined());
      act(() => h.cb.onTruckTap('d2|v1'));
      expect(onOpen).toHaveBeenCalledWith('d2', 'v1');
    });

    it('an occupied ramp offers no new shipment, and the list of ramps is refreshed', async () => {
      mount({ documentId: null, vehicleId: null });
      await waitFor(() => expect(h.cb).toBeDefined());
      act(() => h.cb.onEmptyDockTap('dk1', { x: 200, y: 120 }));
      expect(screen.queryByRole('dialog', { name: /משלוח חדש/ })).toBeNull();
      expect(h.refetch).toHaveBeenCalled();
    });
  });

  describe('pallets', () => {
    function Harness({ extra }: { extra: Over }) {
      const [, bump] = useState(0);
      (globalThis as { bump?: () => void }).bump = () => bump((n) => n + 1);
      return <LoadingView {...props(extra)} />;
    }
    const change = (lines: Line[]) => {
      h.lines = lines;
      act(() => (globalThis as unknown as { bump: () => void }).bump());
    };
    const start = async () => {
      h.lines = [line('k1', '1')];
      h.docLines = 1;
      renderAt('/warehouse', <Harness extra={{}} />);
      await screen.findByRole('complementary', { name: 'העמסה' });
      // The pallets already on the truck are not carried again.
      await waitFor(() => expect(h.loading.enter).toHaveBeenCalled());
      expect(h.forklift.load).not.toHaveBeenCalled();
    };

    it('a pallet added is carried from the shelf that holds the item to the truck\'s ramp', async () => {
      await start();
      change([line('k1', '2')]);
      await waitFor(() => expect(h.forklift.load).toHaveBeenCalledTimes(1));
      expect(h.forklift.load.mock.calls[0]![0]).toMatchObject({ kind: 'load', lineKey: 'k1', spot: 1, vehicleId: 'v1', itemId: 'i1', from: { rackId: 'r1', level: 1, bay: 1 }, to: { dockId: 'dk1' } });
      // The trip names the truck as the 3D yard keys it (shipment|vehicle) and the floor spot it goes to.
      const t = h.forklift.load.mock.calls[0]![0] as { truckId?: string; truckSpot?: number | null };
      expect(t.truckId).toMatch(/\|v1$/);
      expect(t.truckSpot).toEqual(expect.any(Number));
    });

    it('removing a pallet mid-trip cancels its forklift', async () => {
      await start();
      change([line('k1', '2')]);
      await waitFor(() => expect(h.forklift.load).toHaveBeenCalled());
      change([line('k1', '1')]);
      await waitFor(() => expect(h.forklift.cancel).toHaveBeenCalledWith('k1', 1));
    });

    it('a pallet for a truck waiting in the staging lane is simply there', async () => {
      h.rows = [row({ dock_id: null })];
      await start();
      change([line('k1', '2')]);
      await waitFor(() => expect(screen.getByTestId('truck-pallets')).toHaveAttribute('data-total', '2'));
      expect(h.forklift.load).not.toHaveBeenCalled();
      expect(screen.getByTestId('truck-pallets')).toHaveAttribute('data-landed', '2');
    });

    it('the pallet is in the count at once while its forklift is on the way', async () => {
      await start();
      change([line('k1', '2')]);
      await waitFor(() => expect(screen.getByTestId('truck-pallets')).toHaveAttribute('data-total', '2'));
      expect(screen.getByTestId('truck-pallets')).toHaveAttribute('data-landed', '1');
    });
  });
});
