import { expect, test } from '../fixtures';

// Drives the 3D map, which GPU-less CI runners draw on the CPU: these tests get three times the timeout.
test.slow();

/*
 * Cell multi-select on the map (src/features/warehouse/labs/cells.ts): Ctrl+click on cells of the
 * 3D map adds them to the same set the side panel's front view shows, and the two stay in step.
 */

test.describe('warehouse: choosing cells on the map', () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem('pplus.warehouse.view.v1', '3d'));
  });

  test('Ctrl+click on cells of the map builds the same group the panel shows', async ({ app, page }, info) => {
    await app.goto('/warehouse');
    await expect(page.locator('.wh-rack', { hasText: 'A-06' })).toBeVisible();
    await page.waitForTimeout(800); // the first framing flight
    const lab = (await page.locator('.wh-rack', { hasText: 'A-06' }).boundingBox())!;
    const at = (dy: number) => ({ x: lab.x + lab.width / 2, y: lab.y + lab.height + dy });

    // A plain click opens one cell; Ctrl+click on other cells of the rack adds them.
    await page.mouse.click(at(16).x, at(16).y);
    const bar = page.getByRole('group', { name: 'התאים שנבחרו' });
    await expect(bar).toHaveCount(0);
    await page.keyboard.down('Control');
    await page.mouse.click(at(32).x, at(32).y);
    await page.mouse.click(at(50).x, at(50).y);
    await page.keyboard.up('Control');
    await expect(bar).toContainText(/\d+ תאים נבחרו/);
    await page.screenshot({ path: info.outputPath('cells-map-picked.png') });

    // The panel's own picks join the same set: ticking one more cell there raises the count.
    const count = async () => Number(/(\d+) תאים נבחרו/.exec((await bar.textContent()) ?? '')?.[1] ?? 0);
    const n = await count();
    const free = page.locator('table[aria-label^="תאי המדף"] button[data-cell][aria-pressed="false"]');
    await page.keyboard.down('Shift');
    await free.first().click();
    await page.keyboard.up('Shift');
    await expect.poll(count).toBe(n + 1);

    // Clearing the bar clears the set; a plain click on the map starts over.
    await bar.getByRole('button', { name: 'בטל את בחירת התאים' }).click();
    await expect(bar).toHaveCount(0);
  });
});
