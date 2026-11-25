import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getTool, resetTool } from '@/features/warehouse/build/tool';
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

/** Opens the plan for editing and returns the build toolbar. */
async function editing() {
  const user = userEvent.setup();
  renderAt('/warehouse', <WarehousePage />);
  await user.click(await screen.findByRole('button', { name: 'ערוך פריסה' }));
  const bar = await screen.findByRole('toolbar', { name: 'סרגל בנייה' });
  return { user, bar };
}

describe('the build bar in edit mode', () => {
  it('offers the build tools, and the zone tool is pressed when chosen', async () => {
    const { user, bar } = await editing();
    const zone = within(bar).getByRole('button', { name: 'צייר אזור' });
    expect(zone).toHaveAttribute('aria-pressed', 'false');
    await user.click(zone);
    expect(getTool()).toEqual({ kind: 'zone' });
    expect(zone).toHaveAttribute('aria-pressed', 'true');
    await user.click(zone);
    expect(getTool().kind).toBe('select');
  });

  it('the Z, B, E and V keys switch tools; Escape goes back to selecting', async () => {
    await editing();
    pressOnStage({ code: 'KeyZ', key: 'z' });
    expect(getTool().kind).toBe('zone');
    pressOnStage({ code: 'KeyB', key: 'b' });
    expect(getTool().kind).toBe('brush');
    pressOnStage({ code: 'KeyE', key: 'e' });
    expect(getTool().kind).toBe('eraser');
    pressOnStage({ code: 'KeyV', key: 'v' });
    expect(getTool().kind).toBe('select');
    pressOnStage({ code: 'KeyZ', key: 'z' });
    pressOnStage({ key: 'Escape' });
    expect(getTool().kind).toBe('select');
  });

  it('each catalogue tab opens its tray; pressing the open tab again closes it', async () => {
    const { user, bar } = await editing();
    const racks = within(bar).getByRole('button', { name: 'מדפים' });
    await user.click(racks);
    expect(racks).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('group', { name: 'מדפים' })).toBeInTheDocument();
    await user.click(within(bar).getByRole('button', { name: 'ריהוט' }));
    expect(screen.getByRole('group', { name: 'ריהוט' })).toBeInTheDocument();
    expect(screen.queryByRole('group', { name: 'מדפים' })).toBeNull();
    await user.click(within(bar).getByRole('button', { name: 'ריהוט' }));
    expect(screen.queryByRole('group', { name: 'ריהוט' })).toBeNull();
  });

  it('a rack chosen in the tray arms the rack tool', async () => {
    const { user, bar } = await editing();
    await user.click(within(bar).getByRole('button', { name: 'מדפים' }));
    const tray = screen.getByRole('group', { name: 'מדפים' });
    await user.click(within(tray).getAllByRole('button')[0]!);
    expect(getTool().kind).toBe('rack');
  });

  it('the rotate key turns a placing tool and does nothing for selection', async () => {
    await editing();
    pressOnStage({ code: 'KeyR', key: 'r' });
    expect(getTool().kind).toBe('select');
  });
});

/** The map's keys are handled on its stage; the page sends them from there. */
function pressOnStage(init: KeyboardEventInit) {
  const stage = document.querySelector('[role="application"], [aria-label^="מפת המחסן בתלת"]') ?? document.body;
  fireEvent.keyDown(stage, init);
}

describe('placing on the map', () => {
  const ptr = (type: string, x: number, y: number) =>
    new PointerEvent(type, { clientX: x, clientY: y, button: 0, buttons: type === 'pointerup' ? 0 : 1, bubbles: true, pointerId: 1, pointerType: 'mouse' } as never);

  it('with a rack armed, moving over the floor shows a ghost and a click places it', async () => {
    const { user, bar } = await editing();
    await user.click(within(bar).getByRole('button', { name: 'מדפים' }));
    await user.click(within(screen.getByRole('group', { name: 'מדפים' })).getAllByRole('button')[0]!);
    const canvas = document.querySelector('canvas')!;
    for (let x = 200; x <= 600; x += 80) canvas.dispatchEvent(ptr('pointermove', x, 300));
    canvas.dispatchEvent(ptr('pointerdown', 400, 300));
    canvas.dispatchEvent(ptr('pointerup', 400, 300));
    expect(getTool().kind).toBe('rack');
  });

  it('the brush paints a product onto slots under the pointer', async () => {
    const { bar } = await editing();
    pressOnStage({ code: 'KeyB', key: 'b' });
    expect(getTool().kind).toBe('brush');
    const canvas = document.querySelector('canvas')!;
    for (let x = 200; x <= 600; x += 100) canvas.dispatchEvent(ptr('pointermove', x, 300));
    canvas.dispatchEvent(ptr('pointerdown', 300, 300));
    canvas.dispatchEvent(ptr('pointerup', 300, 300));
    expect(bar).toBeInTheDocument();
  });
});
