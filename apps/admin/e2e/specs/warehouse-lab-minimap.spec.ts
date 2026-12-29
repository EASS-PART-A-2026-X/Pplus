import { expect, test } from '../fixtures';

// Drives the 3D map, which GPU-less CI runners draw on the CPU: these tests get three times the timeout.
test.slow();

// Labs are hidden behind a flag (WH-2); these specs exercise them.
test.use({ labs: true });

/*
 * Lab "minimap" (src/features/warehouse/labs/minimap.tsx): a plan of the floor in the stage corner,
 * and camera views saved in this browser.
 */
const LABS_KEY = 'pplus.warehouse.labs.v1';

test.describe('warehouse lab: minimap', () => {
  test('shows the plan, saves a view that survives a reload, Alt+digit recalls', async ({ app, page }, info) => {
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await app.goto('/warehouse');
    const map = page.getByRole('region', { name: 'מפה מוקטנת' });
    await expect(map).toBeVisible();
    await expect(map.locator('svg[role=img]')).toBeVisible();
    // The camera footprint is drawn from the scene loop.
    await expect.poll(async () => (await map.locator('polygon').getAttribute('points'))?.trim().split(/\s+/).length ?? 0).toBeGreaterThanOrEqual(3);

    // It sits beside the map's control column (zoom steps are edit-only now), inside the stage, not over it.
    const mm = (await map.boundingBox())!;
    const zoom = (await page.getByRole('button', { name: 'הצג את כל המחסן' }).boundingBox())!;
    const stage = (await page.locator('.wh-stage').boundingBox())!;
    expect(mm.x).toBeGreaterThanOrEqual(zoom.x + zoom.width);
    expect(mm.y + mm.height).toBeLessThanOrEqual(stage.y + stage.height);

    // Clicking the map moves the view.
    await map.locator('svg[role=img]').click({ position: { x: 20, y: 20 } });

    await map.getByRole('button', { name: 'שמור מבט נוכחי' }).click();
    await expect(app.toast(/המבט נשמר/)).toBeVisible();
    await expect(map.getByRole('button', { name: 'מבט שמור 1' })).toBeVisible();
    await page.screenshot({ path: info.outputPath('minimap.png') });

    await page.reload();
    await expect(page.getByRole('region', { name: 'מפה מוקטנת' }).getByRole('button', { name: 'מבט שמור 1' })).toBeVisible();
    await page.locator('.wh-stage').focus();
    await page.keyboard.press('Alt+1');
    await page.keyboard.press('Alt+2'); // empty slot: a hint, not an error
    await expect(app.toast(/אין מבט שמור במקום 2/)).toBeVisible();
    expect(errors).toEqual([]);
  });

  test('switched off: no minimap', async ({ app, page }) => {
    await page.addInitScript((k) => localStorage.setItem(k, JSON.stringify({ minimap: false })), LABS_KEY);
    await app.goto('/warehouse');
    await expect(page.locator('.wh-rack', { hasText: 'A-01' })).toBeVisible();
    await expect(page.getByRole('region', { name: 'מפה מוקטנת' })).toHaveCount(0);
  });
});
