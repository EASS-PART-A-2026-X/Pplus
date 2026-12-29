import type { Page } from '@playwright/test';
import { expect, test } from '../fixtures';

// Drives the 3D map, which GPU-less CI runners draw on the CPU: these tests get three times the timeout.
test.slow();

// Labs are hidden behind a flag (WH-2); these specs exercise them.
test.use({ labs: true });

/*
 * Lab "placement": magnet, guide lines and aisle bands while dragging a rack. The drawing itself
 * is WebGL; these tests check the lab attaches cleanly, keeps the keyboard path working, and that
 * a real pointer drag with the lab's dragMove in the loop still moves a rack.
 * The geometry rules (magnet, aisleGaps, aisleWarning) are unit-tested in e2e/unit/.
 */
const panel = (page: Page) => page.getByRole('complementary', { name: 'פרטים' });

function collectErrors(page: Page) {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  return errors;
}

test.describe('warehouse lab: placement aids', () => {
  test('attaches in edit mode without errors; arrow keys still nudge', async ({ app, page }) => {
    const errors = collectErrors(page);
    await app.goto('/warehouse');
    await expect(page.locator('canvas.wh-canvas')).toBeVisible();
    await page.getByRole('button', { name: 'ערוך פריסה' }).click();
    await panel(page).getByRole('button', { name: 'D-01', exact: true }).click();
    const undo = page.getByRole('button', { name: 'בטל פעולה' });
    await page.locator('.wh-stage').focus();
    await page.keyboard.press('ArrowLeft');
    await expect(undo).toBeEnabled();
    await page.getByRole('button', { name: 'צא בלי לשמור' }).click();
    await app.dialog('לצאת בלי לשמור?').getByRole('button', { name: 'צא בלי לשמור' }).click();
    await expect(page.getByRole('button', { name: 'ערוך פריסה' })).toBeVisible();
    expect(errors).toEqual([]);
  });

  test('a pointer drag runs through the magnet and still moves the rack', async ({ app, page }) => {
    const errors = collectErrors(page);
    await app.goto('/warehouse');
    await page.getByRole('radio', { name: 'מבט־על' }).click();
    await page.getByRole('button', { name: 'ערוך פריסה' }).click();
    // From above, a rack's label sits over the middle of the rack.
    const label = page.locator('.wh-rack', { hasText: 'A-03' });
    await expect(label).toBeVisible();
    let box = (await label.boundingBox())!;
    await expect
      .poll(async () => {
        const prev = box;
        await page.waitForTimeout(150);
        box = (await label.boundingBox())!;
        return Math.abs(box.x - prev.x) + Math.abs(box.y - prev.y);
      })
      .toBeLessThan(0.5); // the camera flight has settled
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    const status = page.locator('.wh-stage').getByRole('status').filter({ hasText: 'A-03' });

    await page.mouse.move(x, y);
    await page.mouse.down();
    // Across the aisle, about a metre: A-03 has ~2.9 m of clear floor on either long face.
    for (let i = 1; i <= 10; i++) await page.mouse.move(x, y + i * 3, { steps: 2 });
    await expect(status).toBeVisible();
    await page.mouse.up();
    await expect(status).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'בטל פעולה' })).toBeEnabled();
    expect(errors).toEqual([]);
  });
});
