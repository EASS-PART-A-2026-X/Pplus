import { expect, test } from '../fixtures';

// Drives the 3D map, which GPU-less CI runners draw on the CPU: these tests get three times the timeout.
test.slow();

/* WH-2: the map's experimental features ("ניסיוני") are hidden from customers behind a flag. */
test.describe('warehouse labs flag', () => {
  test('hidden by default', async ({ app, page }) => {
    await app.goto('/warehouse');
    await expect(page.locator('canvas.wh-canvas')).toBeVisible();
    await expect(page.getByRole('button', { name: /ניסיוני/ })).toHaveCount(0);
  });

  test('?labs=1 shows the labs button', async ({ app, page }) => {
    await app.goto('/warehouse?labs=1');
    await expect(page.getByRole('button', { name: /ניסיוני/ })).toBeVisible();
  });

  test('localStorage pplus.labs = 1 shows the labs button', async ({ app, page }) => {
    await page.addInitScript(() => localStorage.setItem('pplus.labs', '1'));
    await app.goto('/warehouse');
    await expect(page.getByRole('button', { name: /ניסיוני/ })).toBeVisible();
  });
});
