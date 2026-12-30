import type { Page } from '@playwright/test';
import { expect, test } from '../fixtures';
import type { MockApi } from '../mock/server';

// Drives the 3D map, which GPU-less CI runners draw on the CPU: these tests get three times the timeout.
test.slow();

/*
 * Loading a truck from the warehouse map: pick an open shipment (or tap its ramp), the camera flies
 * into the truck, the panel lists the products, and a pallet added is on the shipment at once
 * while its forklift is still on the way. The seed has one open shipment draft (Holon, 2 cartons).
 */
const truck = (id: string, name: string) => ({
  id,
  name,
  plate: '12-345-67',
  kind: 'medium' as const,
  payload_kg: '3000',
  cargo_length_m: '4.8',
  cargo_width_m: '2.36',
  cargo_height_m: '2.24',
  driver_name: null,
  is_active: true,
  pallet_spots: 6,
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
});

function fleet(api: MockApi) {
  api.db.vehicles.push(truck('veh-1', 'משאית 1'), truck('veh-2', 'משאית 2'));
}

const pallets = (page: Page) => page.getByTestId('truck-pallets');

async function openFirstShipment(page: Page) {
  await page.getByRole('button', { name: 'משלוחים' }).click();
  await page.getByRole('dialog', { name: 'משלוחים פתוחים' }).getByRole('button').first().click();
  await expect(page).toHaveURL(/load=/);
  await expect(page).toHaveURL(/truck=veh-1/);
  await expect(page.getByRole('complementary', { name: 'העמסה' })).toBeVisible();
}

test.describe('loading a truck from the warehouse map', () => {
  test('pick a shipment, add a pallet, go back to the warehouse', async ({ app, api, page }) => {
    fleet(api);
    await app.goto('/warehouse');
    await openFirstShipment(page);
    await expect(pallets(page)).toHaveAttribute('data-total', '0');

    await page.getByRole('button', { name: /^העמס .* על משאית 1$/ }).first().click();
    // The line is on the truck the moment it is tapped; the forklift is only decoration on top.
    await expect(pallets(page)).toHaveAttribute('data-total', '1');
    await expect(page.getByRole('list', { name: 'מוצרים' }).locator('li').first()).toContainText('1');
    expect(api.db.docks).toEqual([expect.objectContaining({ vehicle_id: 'veh-1', dock_id: 'd1' })]);

    await page.getByRole('button', { name: 'חזרה למחסן' }).click();
    await expect(page).not.toHaveURL(/load=/);
    await expect(page.getByRole('complementary', { name: 'העמסה' })).toHaveCount(0);
    // The draft kept the line, and the truck still stands at its ramp.
    await expect.poll(() => api.db.docs.find((d) => d.kind === 'shipment' && d.status === 'draft')!.lines.filter((l) => l.vehicle_id === 'veh-1').length).toBe(1);
  });

  test('Esc leaves the truck, and the link lands inside it again', async ({ app, api, page }) => {
    fleet(api);
    await app.goto('/warehouse');
    await openFirstShipment(page);
    const url = page.url();
    await page.keyboard.press('Escape');
    await expect(page).not.toHaveURL(/load=/);
    await page.goto(url);
    await expect(page.getByRole('complementary', { name: 'העמסה' })).toBeVisible();
    await expect(pallets(page)).toHaveAttribute('data-total', '0');
  });

  test('with the forklift animation off the pallet is in the truck at once', async ({ app, api, page }) => {
    fleet(api);
    await page.addInitScript(() => localStorage.setItem('pplus.motion.forklift.v1', 'off'));
    await app.goto('/warehouse');
    await openFirstShipment(page);
    await page.getByRole('button', { name: /^העמס .* על משאית 1$/ }).first().click();
    await expect(pallets(page)).toHaveAttribute('data-total', '1');
    await expect(pallets(page)).toHaveAttribute('data-landed', '1');
  });

  test('with the animation on the pallet lands after the forklift has been', async ({ app, api, page }) => {
    fleet(api);
    await page.addInitScript(() => localStorage.setItem('pplus.motion.forklift.v1', 'on'));
    await app.goto('/warehouse');
    await openFirstShipment(page);
    await page.getByRole('button', { name: /^העמס .* על משאית 1$/ }).first().click();
    await expect(pallets(page)).toHaveAttribute('data-total', '1');
    // Never the other way round: the line is there before the pallet is set down.
    await expect(page.getByRole('button', { name: /בדרך/ })).toBeVisible();
    await expect(pallets(page)).toHaveAttribute('data-landed', '1', { timeout: 15_000 });
  });

  test('a second truck joins the shipment at the first free ramp, and leaves again with its ramp freed', async ({ app, api, page }) => {
    // Two trucks, two fly-ins and a fly-out of the 3D scene: on a runner with no GPU this outgrows 30 s.
    test.slow();
    fleet(api);
    await app.goto('/warehouse');
    await openFirstShipment(page);
    await page.getByRole('button', { name: /^העמס .* על משאית 1$/ }).first().click();
    await expect(pallets(page)).toHaveAttribute('data-total', '1');

    await page.getByRole('button', { name: 'הוסף משאית' }).click();
    await page.getByRole('menuitem', { name: /משאית 2/ }).click();
    await expect(page).toHaveURL(/truck=veh-2/);
    expect(api.db.docks.map((d) => [d.vehicle_id, d.dock_id])).toEqual([
      ['veh-1', 'd1'],
      ['veh-2', 'd2'],
    ]);

    await page.getByRole('button', { name: 'הסר את משאית 2 מהמשלוח' }).click();
    await expect(page).toHaveURL(/truck=veh-1/);
    await expect.poll(() => api.db.docks.map((d) => d.vehicle_id)).toEqual(['veh-1']);
    await expect(page.getByRole('button', { name: /הסר את/ })).toHaveCount(0); // the last truck stays
  });

  test('an empty ramp opens a new shipment for a customer', async ({ app, api, page }) => {
    fleet(api);
    await app.goto('/warehouse');
    // Ramp 3 is empty: its "+" marker on the floor. The 3D scene has no DOM for the bay, so ask the label.
    const plus = page.locator('.wh-dock-add').nth(2);
    await expect(plus).toBeVisible();
    // Wait for the camera to come to rest (the marker stops moving) before aiming at it.
    let last = '';
    await expect
      .poll(async () => {
        const b = await plus.boundingBox();
        const now = JSON.stringify(b);
        const still = now === last;
        last = now;
        return still;
      })
      .toBe(true);
    const at = (await plus.boundingBox())!;
    await page.mouse.click(at.x + at.width / 2, at.y + at.height / 2);
    const form = page.getByRole('dialog', { name: /משלוח חדש ברמפה/ });
    await expect(form).toBeVisible();
    await form.getByLabel('לקוח').selectOption({ label: 'עיריית חולון' });
    await form.getByRole('button', { name: 'פתח משלוח' }).click();
    await expect(page).toHaveURL(/load=/);
    expect(api.db.docks.at(-1)).toEqual(expect.objectContaining({ dock_id: 'd3' }));
  });
});

test.describe('the shipment editor opens in the same warehouse world', () => {
  const draftId = (api: MockApi) => api.db.docs.find((d) => d.kind === 'shipment' && d.status === 'draft')!.id;

  test('the frame starts inside the truck, flies out with the warehouse button, and the scene is reused by the map', async ({ app, api, page }) => {
    fleet(api);
    await app.goto(`/documents/${draftId(api)}`);
    const world = page.getByTestId('shipment-world');
    await expect(world).toBeVisible();
    await expect(world.getByRole('complementary', { name: 'העמסה' })).toBeVisible();
    const canvas = world.getByTestId('warehouse-canvas');
    await expect(canvas).toBeVisible();
    const before = await canvas.elementHandle();

    await world.getByRole('button', { name: 'מחסן', exact: true }).click();
    await expect(world.getByRole('complementary', { name: 'העמסה' })).toHaveCount(0);

    // Through the app's own navigation (no reload): the map takes the same canvas, with no skeleton.
    await page.getByRole('link', { name: 'מפת המחסן' }).click();
    await expect(page).toHaveURL(/\/warehouse/);
    const after = await page.getByTestId('warehouse-canvas').elementHandle();
    expect(await page.evaluate(([a, b]) => a === b, [before, after])).toBe(true);
  });

  test('a pallet added from the scene is a line of the table of the editor', async ({ app, api, page }) => {
    fleet(api);
    await app.goto(`/documents/${draftId(api)}`);
    const world = page.getByTestId('shipment-world');
    await expect(world.getByRole('complementary', { name: 'העמסה' })).toBeVisible();
    await world.getByRole('button', { name: /^העמס .* על משאית 1$/ }).first().click();
    await expect(pallets(page)).toHaveAttribute('data-total', /[1-9]/);
    // The editor's own autosave carries it to the server: one source of truth, no second draft.
    await expect.poll(() => api.db.docs.find((d) => d.id === draftId(api))!.lines.filter((l) => l.vehicle_id === 'veh-1').length).toBe(1);
  });

  test('on a narrow screen the frame is a 200px preview with a full-screen button', async ({ app, api, page }) => {
    fleet(api);
    await page.setViewportSize({ width: 390, height: 800 });
    await app.goto(`/documents/${draftId(api)}`);
    const world = page.getByTestId('shipment-world');
    await expect(world).toBeVisible();
    expect((await world.boundingBox())!.height).toBeGreaterThanOrEqual(200);
    await expect(world.getByRole('complementary', { name: 'העמסה' })).toHaveCount(0);
    await world.getByRole('button', { name: 'מסך מלא' }).click();
    const full = page.getByRole('dialog', { name: 'המחסן במסך מלא' });
    await expect(full.getByRole('complementary', { name: 'העמסה' })).toBeVisible();
  });
});
