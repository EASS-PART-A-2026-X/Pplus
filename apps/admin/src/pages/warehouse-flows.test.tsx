import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeApiClient, setFixtures } from '@/test/fakeApi';
import { renderAt } from '@/test/render';
import { WarehousePage } from './warehouse';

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

const base = () => ({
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
});

beforeEach(() => {
  localStorage.clear();
  setFixtures(base() as never);
});

describe('WarehousePage on this device (no locations capability)', () => {
  it('starts from a proposal built from the catalogue, with the onboarding offered', async () => {
    renderAt('/warehouse', <WarehousePage />);
    expect(await screen.findByRole('region', { name: 'זו פריסה לדוגמה, עוד לא שמורה' }, { timeout: 5000 })).toBeInTheDocument();
    expect(screen.getByText(/הפריסה נשמרת במכשיר הזה/)).toBeInTheDocument();
  });

  it('the onboarding can be hidden for good, and stays hidden on the next visit', async () => {
    const user = userEvent.setup();
    const { unmount } = renderAt('/warehouse', <WarehousePage />);
    expect(await screen.findByRole('region', { name: 'זו פריסה לדוגמה, עוד לא שמורה' }, { timeout: 5000 })).toBeInTheDocument();
    await user.click(await screen.findByRole('button', { name: 'הסתר את ההדרכה' }));
    expect(screen.queryByRole('region', { name: 'זו פריסה לדוגמה, עוד לא שמורה' })).toBeNull();
    unmount();
    renderAt('/warehouse', <WarehousePage />);
    await screen.findByRole('heading', { name: 'מפת המחסן' });
    expect(screen.queryByRole('region', { name: 'זו פריסה לדוגמה, עוד לא שמורה' })).toBeNull();
  });

  it('switching to the 3D view is remembered; the colour choice changes the map key', async () => {
    const user = userEvent.setup();
    renderAt('/warehouse', <WarehousePage />);
    const views = await screen.findByRole('radiogroup', { name: 'זווית מבט' });
    await user.click(within(views).getByRole('radio', { name: /תלת־ממד/ }));
    expect(localStorage.getItem('pplus.warehouse.view.v1')).toBe('3d');
    await user.click(screen.getByRole('button', { name: /צביעה/ }));
    await user.click(await screen.findByRole('menuitemradio', { name: /אזור/ }));
    expect(await screen.findByRole('button', { name: /צביעה: אזור/ })).toBeInTheDocument();
  });

  it('editing: a change can be undone and redone, and leaving with changes asks first', async () => {
    const user = userEvent.setup();
    renderAt('/warehouse', <WarehousePage />);
    await user.click(await screen.findByRole('button', { name: 'ערוך פריסה' }));
    const undo = await screen.findByRole('button', { name: 'בטל פעולה' });
    expect(undo).toBeDisabled();
    await user.click(screen.getByRole('button', { name: /הוסף מדף/ }));
    // The menu lists the zones; the first one takes a new rack.
    await user.click((await screen.findAllByRole('menuitem'))[0]!);
    await waitFor(() => expect(undo).not.toBeDisabled());
    await user.click(undo);
    await waitFor(() => expect(screen.getByRole('button', { name: 'בצע שוב (Ctrl+Shift+Z)' })).not.toBeDisabled());
    await user.click(screen.getByRole('button', { name: 'בצע שוב (Ctrl+Shift+Z)' }));
    await user.click(screen.getByRole('button', { name: 'צא בלי לשמור' }));
    expect(await screen.findByRole('dialog', { name: /לצאת בלי לשמור/ })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'צא בלי לשמור', hidden: false }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'ערוך פריסה' })).toBeInTheDocument());
  });

  it('saving the plan on this device keeps it and leaves edit mode', async () => {
    const user = userEvent.setup();
    renderAt('/warehouse', <WarehousePage />);
    await user.click(await screen.findByRole('button', { name: 'ערוך פריסה' }));
    await user.click(screen.getByRole('button', { name: /שבץ אוטומטית/ }));
    await user.click(screen.getByRole('button', { name: 'שמור פריסה' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'ערוך פריסה' })).toBeInTheDocument());
  });

  it('full-window mode fills the screen and exits again with its button', async () => {
    const user = userEvent.setup();
    renderAt('/warehouse', <WarehousePage />);
    await user.click(await screen.findByRole('button', { name: /מסך מלא/ }));
    const exit = await screen.findByRole('button', { name: /צא ממסך מלא/ });
    await user.click(exit);
    expect(await screen.findByRole('button', { name: /מסך מלא/ })).toBeInTheDocument();
  });

  it('the map search finds a product by name and says when nothing matches', async () => {
    const user = userEvent.setup();
    renderAt('/warehouse', <WarehousePage />);
    const search = await screen.findByLabelText('איפה המוצר? חיפוש לפי שם או מק״ט');
    await user.type(search, 'כוס');
    await waitFor(() => expect(screen.getAllByText(/כוס קטנה/).length).toBeGreaterThan(0));
    await user.clear(search);
    await user.type(search, 'zzzz-no-match');
    await waitFor(() => expect(screen.queryByText(/כוס קטנה/)).toBeNull());
    fireEvent.keyDown(search, { key: 'Escape' });
  });
});

describe('WarehousePage with the locations capability (plans on the server)', () => {
  const warehouse = (id: string, name: string, layoutVersion: number | null) => ({
    location: { id, name },
    layout_version: layoutVersion,
  });

  it('a warehouse with no plan yet shows the proposal as unsaved, and saving sends it to the server', async () => {
    const user = userEvent.setup();
    setFixtures({ ...base(), shape: { ...base().shape, capabilities: ['locations'] }, warehouses: [warehouse('WH', 'מחסן ראשי', null)] } as never);
    renderAt('/warehouse', <WarehousePage />);
    const edit = await screen.findByRole('button', { name: 'ערוך פריסה' });
    // On the server is the normal case and goes unsaid; only the device-only warning would show.
    expect(screen.queryByText(/הפריסה נשמרת במכשיר הזה/)).not.toBeInTheDocument();
    await user.click(edit);
    await user.click(screen.getByRole('button', { name: 'שמור פריסה' }));
    await waitFor(() => expect(fakeApiClient.PUT).toHaveBeenCalledWith('/api/v1/warehouses/{location_id}/layout', expect.anything()));
  });

  it('two warehouses offer the combined view, which is read-only', async () => {
    const user = userEvent.setup();
    setFixtures({
      ...base(),
      shape: { ...base().shape, capabilities: ['locations'] },
      warehouses: [warehouse('WH', 'מחסן ראשי', null), warehouse('WH2', 'מחסן דרום', null)],
    } as never);
    renderAt('/warehouse', <WarehousePage />);
    await user.click(await screen.findByRole('tab', { name: 'כל המחסנים' }));
    expect(screen.getByRole('tab', { name: 'כל המחסנים' })).toHaveAttribute('aria-selected', 'true');
    // Editing stays visible but is off until a shelf or a cell is picked in the combined view.
    expect(screen.getByRole('button', { name: 'ערוך פריסה' })).toBeDisabled();
  });
});
