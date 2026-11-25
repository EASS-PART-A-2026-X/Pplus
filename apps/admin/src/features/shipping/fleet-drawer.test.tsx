import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeApiClient, setFixtures } from '@/test/fakeApi';
import { renderAt } from '@/test/render';
import { FleetDrawer } from './fleet-drawer';
import { KIND_LABEL } from './fleet-parts';

vi.mock('@/api/client', async (orig) => ({ ...(await orig<typeof import('@/api/client')>()), api: fakeApiClient }));

const truck = (over: Record<string, unknown> = {}) => ({
  id: 'v1',
  name: 'משאית 1',
  plate: '12-345-67',
  kind: 'medium',
  payload_kg: '1000',
  cargo_length_m: '6',
  cargo_width_m: '2.4',
  cargo_height_m: '2.5',
  driver_name: 'יוסי',
  is_active: true,
  pallet_spots: 6,
  ...over,
});

beforeEach(() => {
  setFixtures({ vehicles: [truck()] } as never);
});

const drawer = (props: { startNew?: boolean } = {}) =>
  renderAt('/shipments', <FleetDrawer open onOpenChange={() => {}} {...props} />);

describe('FleetDrawer: the fleet list', () => {
  it('lists each truck with its plate, payload, box size and driver', async () => {
    drawer();
    expect(await screen.findByText('משאית 1')).toBeInTheDocument();
    expect(screen.getByText('יוסי')).toBeInTheDocument();
    expect(screen.getByText('6×2.4×2.5')).toBeInTheDocument();
  });

  it('an empty fleet invites the first truck', async () => {
    setFixtures({ vehicles: [] } as never);
    drawer();
    expect(await screen.findByText(/עוד אין משאיות בצי/)).toBeInTheDocument();
  });

  it('a retired truck is marked as not in use, and can be brought back', async () => {
    setFixtures({ vehicles: [truck({ is_active: false })] } as never);
    const user = userEvent.setup();
    drawer();
    expect(await screen.findByText('לא בשימוש')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'החזר לשימוש' }));
    await waitFor(() => expect(fakeApiClient.PATCH).toHaveBeenCalledWith('/api/v1/vehicles/{vehicle_id}', expect.objectContaining({ body: { is_active: true } })));
  });
});

describe('FleetDrawer: adding and editing a truck', () => {
  it('a new truck needs a name, a valid plate and a size before it is saved', async () => {
    const user = userEvent.setup();
    drawer({ startNew: true });
    await user.click(await screen.findByRole('button', { name: 'הוסף לצי' }));
    expect(await screen.findByText(/תן למשאית שם/)).toBeInTheDocument();
    expect(fakeApiClient.POST).not.toHaveBeenCalled();
  });

  it('a complete new truck is added with its plate and dimensions', async () => {
    const user = userEvent.setup();
    drawer({ startNew: true });
    await user.type(await screen.findByRole('textbox', { name: /^שם/ }), 'משאית 2');
    await user.type(screen.getByRole('textbox', { name: /^מספר רישוי/ }), '987-65-432');
    await user.click(screen.getAllByRole('radio')[2]!);
    await user.click(screen.getByRole('button', { name: 'הוסף לצי' }));
    await waitFor(() => expect(fakeApiClient.POST).toHaveBeenCalledWith('/api/v1/vehicles', expect.objectContaining({ body: expect.objectContaining({ name: 'משאית 2', plate: '987-65-432', is_active: true }) })));
  });

  it('a plate that is not in the right shape is flagged', async () => {
    const user = userEvent.setup();
    drawer({ startNew: true });
    await user.type(await screen.findByRole('textbox', { name: /^שם/ }), 'משאית 3');
    await user.type(screen.getByRole('textbox', { name: /^מספר רישוי/ }), '12');
    await user.click(screen.getByRole('button', { name: 'הוסף לצי' }));
    expect(await screen.findByText(/מספר רישוי בפורמט/)).toBeInTheDocument();
    expect(fakeApiClient.POST).not.toHaveBeenCalled();
  });

  it('a plate already in the fleet is refused on the spot', async () => {
    const user = userEvent.setup();
    drawer({ startNew: true });
    await user.type(await screen.findByRole('textbox', { name: /^שם/ }), 'כפולה');
    await user.type(screen.getByRole('textbox', { name: /^מספר רישוי/ }), '12-345-67');
    await user.click(screen.getByRole('button', { name: 'הוסף לצי' }));
    expect(await screen.findByText(/כבר בצי/)).toBeInTheDocument();
  });

  it('editing a truck opens its values, and saving sends the changes', async () => {
    const user = userEvent.setup();
    drawer();
    await user.click(await screen.findByRole('button', { name: 'ערוך את משאית 1' }));
    const name = await screen.findByRole('textbox', { name: /^שם/ });
    expect(name).toHaveValue('משאית 1');
    await user.clear(name);
    await user.type(name, 'משאית ראשית');
    await user.click(screen.getByRole('button', { name: 'שמור שינויים' }));
    await waitFor(() => expect(fakeApiClient.PATCH).toHaveBeenCalledWith('/api/v1/vehicles/{vehicle_id}', expect.objectContaining({ body: expect.objectContaining({ name: 'משאית ראשית' }) })));
  });

  it('a cancelled edit goes back to the list without saving', async () => {
    const user = userEvent.setup();
    drawer();
    await user.click(await screen.findByRole('button', { name: 'ערוך את משאית 1' }));
    await user.click(screen.getByRole('button', { name: 'ביטול' }));
    expect(await screen.findByText('משאית 1')).toBeInTheDocument();
    expect(fakeApiClient.PATCH).not.toHaveBeenCalled();
  });

  it('choosing a kind of truck fills in its usual payload and box size', async () => {
    const user = userEvent.setup();
    drawer({ startNew: true });
    const radios = await screen.findAllByRole('radio');
    await user.click(radios[0]!);
    expect(radios[0]).toHaveAttribute('aria-checked', 'true');
    expect(document.getElementById('v-payload')).toHaveValue(String(KIND_LABEL.light.payload));
  });
});

describe('FleetDrawer: removing a truck', () => {
  it('deleting asks first, then removes the truck', async () => {
    const user = userEvent.setup();
    drawer();
    await user.click(await screen.findByRole('button', { name: 'מחק את משאית 1' }));
    const confirm = screen.getByRole('button', { name: 'למחוק' });
    await user.click(confirm);
    await waitFor(() => expect(fakeApiClient.DELETE).toHaveBeenCalledWith('/api/v1/vehicles/{vehicle_id}', expect.objectContaining({ params: { path: { vehicle_id: 'v1' } } })));
  });

  it('cancelling the delete keeps the truck', async () => {
    const user = userEvent.setup();
    drawer();
    await user.click(await screen.findByRole('button', { name: 'מחק את משאית 1' }));
    await user.click(screen.getByRole('button', { name: 'ביטול' }));
    expect(within(screen.getByRole('list')).getByText('משאית 1')).toBeInTheDocument();
    expect(fakeApiClient.DELETE).not.toHaveBeenCalled();
  });
});
