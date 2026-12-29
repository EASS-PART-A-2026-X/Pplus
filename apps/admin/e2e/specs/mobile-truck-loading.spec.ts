import { expect, test } from '../fixtures';

// Drives the 3D map, which GPU-less CI runners draw on the CPU: these tests get three times the timeout.
test.slow();

/* The loading flow on a phone: the same world, with the panel as a bottom sheet. */
test('pick a shipment on a phone: the loading sheet opens and a pallet goes on the truck', async ({ app, api, page }) => {
  api.db.vehicles.push({
    id: 'veh-1',
    name: 'משאית 1',
    plate: '12-345-67',
    kind: 'medium',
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
  await app.goto('/warehouse');
  await page.getByRole('button', { name: 'משלוחים' }).click();
  await page.getByRole('dialog', { name: 'משלוחים פתוחים' }).getByRole('button').first().click();
  await expect(page).toHaveURL(/load=/);
  const sheet = page.getByRole('complementary', { name: 'העמסה' });
  await expect(sheet).toBeVisible();
  await page.getByRole('button', { name: /^העמס .* על משאית 1$/ }).first().click();
  await expect(page.getByTestId('truck-pallets')).toHaveAttribute('data-total', '1');
  await sheet.getByRole('button', { name: 'חזרה למחסן' }).click();
  await expect(page).not.toHaveURL(/load=/);
});
