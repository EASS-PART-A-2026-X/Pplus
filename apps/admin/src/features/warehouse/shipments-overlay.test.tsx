import { cleanup, configure, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeApiClient, setFixtures } from '@/test/fakeApi';
import { renderAt } from '@/test/render';
import type { DocSummary } from '@/api/client';
import type { DockRow } from '@/features/shipping/use-docks';
import { NewShipmentPopover, ShipmentsList, rampLabel } from './shipments-overlay';

configure({ asyncUtilTimeout: 10_000, defaultHidden: true });
vi.mock('@/api/client', async (orig) => ({ ...(await orig<typeof import('@/api/client')>()), api: fakeApiClient }));

const veh = (id: string, name: string, active = true) => ({ id, name, plate: '1', kind: 'medium' as const, payloadKg: 1000, length: 6, width: 2.4, height: 2.5, driver: null, active });
const doc = (id: string, partner: string | null, occurred: string, over: Partial<DocSummary> = {}): DocSummary =>
  ({ id, kind: 'shipment', status: 'draft', partner_id: partner, line_count: 2, occurred_at: occurred, display_number: null, number: null, external_ref: null, version: 1, ...over }) as DocSummary;
const row = (documentId: string, vehicleId: string): DockRow => ({ document_id: documentId, vehicle_id: vehicleId, location_id: 'loc', dock_id: 'd1', document_number: null, partner_name: null, document_date: '2026-11-24' });

beforeEach(() => {
  setFixtures({ customers: [{ id: 'c1', name: 'עיריית חולון', is_active: true }, { id: 'c2', name: 'שבע', is_active: true }, { id: 'c3', name: 'ישן', is_active: false }] } as never);
});

describe('rampLabel', () => {
  it('drops the word so the caption reads right for D2 and for "רמפה 1"', () => {
    expect(rampLabel('D2')).toBe('D2');
    expect(rampLabel('רמפה 1')).toBe('1');
  });
});

describe('ShipmentsList', () => {
  const today = new Date().toISOString();
  const old = '2020-01-01T08:00:00Z';
  const open = [doc('old', 'c2', old), doc('now', 'c1', today), doc('none', 'c1', today, { id: 'none' })];

  function mount(over: Partial<Parameters<typeof ShipmentsList>[0]> = {}) {
    const onPick = vi.fn();
    renderAt(
      '/',
      <ShipmentsList open={open} rows={[row('now', 'v1')]} vehicles={[veh('v1', 'משאית 1')]} fillOf={(id) => (id === 'now' ? { pallets: 3, spots: 8 } : null)} onPick={onPick} {...over} />,
    );
    return onPick;
  }

  it('lists today first, with the customer, the truck and its fill', async () => {
    mount();
    expect(screen.getByRole('button', { name: /משלוחים/ })).toHaveTextContent('3');
    await userEvent.click(screen.getByRole('button', { name: /משלוחים/ }));
    const list = await screen.findByRole('dialog', { name: 'משלוחים פתוחים' });
    const rows = within(list).getAllByRole('button');
    expect(rows[0]).toHaveTextContent('היום');
    expect(rows[rows.length - 1]).toHaveTextContent('שבע');
    const now = rows.find((r) => r.textContent?.includes('משאית 1'))!;
    expect(now).toHaveTextContent('3/8');
    expect(within(list).getAllByText('אין עדיין משאית').length).toBe(2);
  });

  it('picking one reports it and closes the list', async () => {
    const onPick = mount();
    await userEvent.click(screen.getByRole('button', { name: /משלוחים/ }));
    const list = await screen.findByRole('dialog', { name: 'משלוחים פתוחים' });
    await userEvent.click(within(list).getAllByRole('button').find((r) => r.textContent?.includes('משאית 1'))!);
    expect(onPick).toHaveBeenCalledWith('now');
    expect(screen.queryByRole('dialog', { name: 'משלוחים פתוחים' })).toBeNull();
  });

  it('says so when nothing is open', async () => {
    mount({ open: [] });
    await userEvent.click(screen.getByRole('button', { name: /משלוחים/ }));
    expect(await screen.findByText(/אין משלוחים פתוחים/, { selector: 'p' })).toBeInTheDocument();
  });
});

describe('NewShipmentPopover', () => {
  const vehicles = [veh('v1', 'משאית 1'), veh('v2', 'משאית 2'), veh('v3', 'ישנה', false)];
  function mount(over: Partial<Parameters<typeof NewShipmentPopover>[0]> = {}) {
    const onConfirm = vi.fn();
    const onClose = vi.fn();
    renderAt(
      '/',
      <NewShipmentPopover dockLabel="D2" at={{ x: 100, y: 100 }} stage={{ width: 800, height: 600 }} vehicles={vehicles} busyVehicles={new Set(['v1'])} onConfirm={onConfirm} onClose={onClose} {...over} />,
    );
    return { onConfirm, onClose };
  }

  it('names the ramp, defaults to the first free active truck and lists only active ones', async () => {
    mount();
    const form = screen.getByRole('dialog', { name: 'משלוח חדש ברמפה D2' });
    expect(within(form).getByLabelText('משאית')).toHaveValue('v2');
    expect(within(form).getAllByRole('option', { name: /משאית|ישנה/ }).map((o) => o.textContent)).toEqual(['משאית 1 (במשלוח אחר)', 'משאית 2']);
  });

  it('asks for a customer before it opens anything', async () => {
    const { onConfirm } = mount();
    const form = screen.getByRole('dialog');
    await userEvent.click(within(form).getByRole('button', { name: 'פתח משלוח' }));
    expect(onConfirm).not.toHaveBeenCalled();
    expect(within(form).getByText('בחרו לקוח')).toBeInTheDocument();
  });

  it('confirms with the chosen customer and truck; inactive customers are not offered', async () => {
    const { onConfirm } = mount();
    const form = screen.getByRole('dialog');
    await within(form).findByRole('option', { name: 'שבע' });
    expect(within(form).queryByRole('option', { name: 'ישן' })).toBeNull();
    await userEvent.selectOptions(within(form).getByLabelText(/לקוח/), 'c2');
    await userEvent.selectOptions(within(form).getByLabelText('משאית'), 'v1');
    await userEvent.click(within(form).getByRole('button', { name: 'פתח משלוח' }));
    expect(onConfirm).toHaveBeenCalledWith({ customerId: 'c2', vehicleId: 'v1' });
  });

  it('keeps clear of the floating panels when it fits beside them, and stays on the stage when it does not', () => {
    // A tap under a 380px side panel on the left: the card moves into the uncovered part.
    mount({ at: { x: 100, y: 500 }, avoid: { left: 392, right: 0, top: 60, bottom: 0 } });
    const card = screen.getByRole('dialog');
    expect(card.style.left).toBe('400px');
    expect(card.style.top).toBe('186px'); // no room below the tap: above it
    cleanup();
    // No room beside the panel: it stays inside the stage, as before.
    mount({ at: { x: 100, y: 100 }, avoid: { left: 600, right: 0, top: 0, bottom: 0 } });
    expect(screen.getByRole('dialog').style.left).toBe('8px');
  });

  it('opens above the tap when there is no room below it (a phone: ramps sit over the sheet)', () => {
    mount({ at: { x: 200, y: 540 }, stage: { width: 375, height: 760 }, avoid: { left: 0, right: 0, top: 120, bottom: 90 } });
    expect(screen.getByRole('dialog').style.top).toBe('226px');
  });

  it('Esc closes it', async () => {
    const { onClose } = mount();
    await userEvent.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalled();
  });

  it('shows what went wrong', () => {
    mount({ error: 'הרמפה נתפסה' });
    expect(screen.getByRole('alert')).toHaveTextContent('הרמפה נתפסה');
  });
});
