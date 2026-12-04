import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderAt } from '@/test/render';
import type { ShipmentDraftApi } from './use-shipment-draft';
import { ShipmentWorld, type ShipmentWorldProps } from './shipment-world';

/* The scene, the world and the loading view are stood in for: this tests the frame the editor puts around them. */

const h = vi.hoisted(() => ({
  containers: [] as HTMLElement[],
  released: [] as HTMLElement[],
  view: undefined as never as Record<string, any>,
  scene: undefined as never as Record<string, any>,
  openShipment: undefined as never as ReturnType<typeof vi.fn>,
  rows: [] as unknown[],
}));

vi.mock('@/features/warehouse/scene-host', async () => {
  const React = await import('react');
  return {
    useHostedScene: (ref: { current: HTMLElement | null }) => {
      const [scene, setScene] = React.useState<unknown>(null);
      React.useEffect(() => {
        const container = ref.current!;
        h.containers.push(container);
        h.scene = { setData: vi.fn() };
        container.append(document.createElement('canvas'));
        setScene(h.scene);
        return () => {
          h.released.push(container);
          setScene(null);
        };
      }, [ref]);
      return scene;
    },
  };
});
vi.mock('@/features/warehouse/use-world', () => ({
  useWorld: () => ({ layout: { docks: [{ id: 'dk1', label: 'D1', x: 1 }], racks: [], assign: {} }, stock: {}, items: [], lowIds: new Set(), locationId: 'loc' }),
}));
vi.mock('@/features/shipping/yard-trucks', () => ({
  useYardData: () => ({ ready: true, rows: h.rows }),
}));
vi.mock('@/features/shipping/loading-view', () => ({
  useOpenShipment: () => h.openShipment,
  LoadingView: (props: Record<string, unknown>) => {
    h.view = props;
    return (
      <div
        data-testid="loading-view"
        data-mode={String(props.mode)}
        data-doc={String(props.documentId)}
        data-own={String(props.ownDocumentId)}
        data-compact={String(props.compact)}
        data-preview={String(props.preview)}
      />
    );
  },
}));

const draftApi = (status = 'draft'): ShipmentDraftApi => ({
  doc: { id: 'd1', status, version: 1, lines: [] } as never,
  lines: [],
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
});

const mount = (over: Partial<ShipmentWorldProps> = {}) =>
  renderAt(
    '/documents/d1',
    <ShipmentWorld documentId="d1" draft={draftApi()} truckId="v1" onTruck={vi.fn()} phone={false} {...over} />,
    [{ path: '/documents/:id', element: <p>משלוח אחר</p> }],
    undefined,
    '/documents/d1',
  );

beforeEach(() => {
  h.containers = [];
  h.released = [];
  h.openShipment = vi.fn();
  h.rows = [{ document_id: 'd1', vehicle_id: 'v1', dock_id: 'dk1' }];
});

describe('ShipmentWorld', () => {
  it('shows the warehouse frame for a shipment, starting inside its own truck', async () => {
    mount();
    const view = await screen.findByTestId('loading-view');
    expect(view).toHaveAttribute('data-mode', 'editor');
    expect(view).toHaveAttribute('data-doc', 'd1');
    expect(view).toHaveAttribute('data-own', 'd1');
    expect(h.view.vehicleId).toBe('v1');
    expect(h.scene.setData).toHaveBeenCalled();
    expect(screen.getByTestId('shipment-world').querySelector('canvas')).toHaveAttribute('data-testid', 'warehouse-canvas');
  });

  it('the warehouse button flies out to the overview, and a tap on its own truck goes back in', async () => {
    const onTruck = vi.fn();
    mount({ onTruck });
    await screen.findByTestId('loading-view');
    await userEvent.click(screen.getByRole('button', { name: 'מחסן' }));
    await waitFor(() => expect(screen.getByTestId('loading-view')).toHaveAttribute('data-doc', 'null'));
    // Still this shipment's, so its truck stays the one that can be edited.
    expect(screen.getByTestId('loading-view')).toHaveAttribute('data-own', 'd1');
    expect(screen.queryByRole('button', { name: 'מחסן' })).toBeNull();
    act(() => h.view.onOpen('d1', 'v1'));
    await waitFor(() => expect(screen.getByTestId('loading-view')).toHaveAttribute('data-doc', 'd1'));
    expect(onTruck).toHaveBeenCalledWith('v1');
  });

  it('expand moves the same scene to a full-screen overlay and back, and keeps the view', async () => {
    mount();
    await screen.findByTestId('loading-view');
    const inline = h.containers[0]!;
    await userEvent.click(screen.getByRole('button', { name: 'הרחב למסך מלא' }));
    const overlay = await screen.findByRole('dialog', { name: 'המחסן במסך מלא' });
    // Acquired into the overlay, the inline frame released: one scene, two hosts in turn.
    await waitFor(() => expect(overlay.contains(h.containers.at(-1)!)).toBe(true));
    expect(h.released).toContain(inline);
    expect(within(overlay).getByTestId('loading-view')).toHaveAttribute('data-doc', 'd1');
    await userEvent.click(within(overlay).getByRole('button', { name: 'צא ממסך מלא' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'המחסן במסך מלא' })).toBeNull());
    expect(screen.getByTestId('loading-view')).toBeInTheDocument();
  });

  it('on a narrow screen it is a 200px preview card with a full-screen button', async () => {
    const { container } = mount({ phone: true });
    const view = await screen.findByTestId('loading-view');
    expect(view).toHaveAttribute('data-preview', 'true');
    expect(container.querySelector('.h-\\[200px\\].min-h-\\[200px\\]')).not.toBeNull();
    expect(screen.queryByRole('button', { name: 'מחסן' })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'מסך מלא' }));
    const overlay = await screen.findByRole('dialog', { name: 'המחסן במסך מלא' });
    // Full screen on a phone is the whole experience: the sheet, not the preview.
    expect(within(overlay).getByTestId('loading-view')).toHaveAttribute('data-preview', 'false');
    expect(within(overlay).getByTestId('loading-view')).toHaveAttribute('data-compact', 'true');
  });

  it('collapsing the full screen on a phone puts the preview back inside the truck', async () => {
    mount({ phone: true });
    await screen.findByTestId('loading-view');
    await userEvent.click(screen.getByRole('button', { name: 'מסך מלא' }));
    const overlay = await screen.findByRole('dialog', { name: 'המחסן במסך מלא' });
    await userEvent.click(within(overlay).getByRole('button', { name: 'מחסן' })); // fly out to the overview
    await waitFor(() => expect(within(overlay).getByTestId('loading-view')).toHaveAttribute('data-doc', 'null'));
    await userEvent.click(within(overlay).getByRole('button', { name: 'צא ממסך מלא' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'המחסן במסך מלא' })).toBeNull());
    expect(screen.getByTestId('loading-view')).toHaveAttribute('data-preview', 'true');
    expect(screen.getByTestId('loading-view')).toHaveAttribute('data-doc', 'd1');
  });

  it('the truck of another shipment offers to open that shipment', async () => {
    const { router } = mount();
    await screen.findByTestId('loading-view');
    act(() => h.view.onOpen('d2', 'v2'));
    const ask = await screen.findByRole('dialog', { name: 'לפתוח את המשלוח הזה?' });
    await userEvent.click(within(ask).getByRole('button', { name: 'פתח את המשלוח' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/documents/d2'));
  });

  it('a draft with no ramp asks for one, as when it is opened from the map', async () => {
    h.rows = [];
    mount();
    await waitFor(() => expect(h.openShipment).toHaveBeenCalledWith('d1', 'v1'));
  });

  it('a posted shipment does not claim a ramp', async () => {
    h.rows = [];
    mount({ draft: draftApi('posted') });
    await screen.findByTestId('loading-view');
    expect(h.openShipment).not.toHaveBeenCalled();
  });

  it('a shipment not yet saved shows a note instead of the scene', () => {
    mount({ documentId: undefined });
    expect(screen.getByText(/ברגע שהטיוטה תישמר/)).toBeInTheDocument();
    expect(screen.getByTestId('yard-preview')).toBeInTheDocument();
    expect(screen.queryByTestId('loading-view')).toBeNull();
  });
});
