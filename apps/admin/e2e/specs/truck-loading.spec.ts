import type { Page } from '@playwright/test';
import { expect, test } from '../fixtures';
import type { MockApi } from '../mock/server';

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
