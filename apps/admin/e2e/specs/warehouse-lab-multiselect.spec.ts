import { expect, test } from '../fixtures';

// Drives the 3D map, which GPU-less CI runners draw on the CPU: these tests get three times the timeout.
test.slow();

// Labs are hidden behind a flag (WH-2); these specs exercise them.
test.use({ labs: true });

/*
 * Multi-select (src/features/warehouse/labs/multiselect.tsx, always on): Ctrl+A takes every rack
 * of the template (12), the group moves as one and Ctrl+Z takes the move back; in the map a
 * Shift+click or the select-mode button builds a group the side panel sums up.
 */

test.describe('warehouse: multi-select', () => {
  // The clicks aim at racks as the 3D view draws them (the map opens from above, WH-4).
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem('pplus.warehouse.view.v1', '3d'));
  });
  const group = (page: import('@playwright/test').Page) => page.getByRole('group', { name: 'פעולות על המדפים שנבחרו' });

  test('Ctrl+A selects every rack; arrows move the group; Ctrl+Z undoes it', async ({ app, page }, info) => {
    await app.goto('/warehouse');
    await expect(page.locator('.wh-rack', { hasText: 'A-01' })).toBeVisible();
    await page.getByRole('button', { name: 'ערוך פריסה' }).click();
    await page.locator('.wh-stage').focus();
    await page.keyboard.press('Control+a');
    await expect(group(page)).toContainText('12 מדפים נבחרו');
    await expect(group(page).getByRole('button', { name: 'יישר לשמאל' })).toBeVisible();
    await expect(group(page).getByRole('button', { name: 'פזר במרווחים שווים לרוחב' })).toBeEnabled();

    const undo = page.getByRole('button', { name: 'בטל פעולה' });
    await expect(undo).toBeDisabled();
    await page.keyboard.press('ArrowLeft');
    await expect(undo).toBeEnabled();
    await expect(group(page)).toContainText('12 מדפים נבחרו'); // the group survives the move
    await page.keyboard.press('Control+z');
    await expect(undo).toBeDisabled();
    await page.screenshot({ path: info.outputPath('multiselect.png') });

    await page.keyboard.press('Escape');
    await expect(group(page)).toHaveCount(0);
  });

  test('shift+drag on the floor draws a box and selects the racks inside it', async ({ app, page }) => {
    await app.goto('/warehouse');
    await expect(page.locator('.wh-rack', { hasText: 'A-01' })).toBeVisible();
    await page.getByRole('button', { name: 'ערוך פריסה' }).click();
    const stage = (await page.locator('.wh-stage').boundingBox())!;
    const box = async (name: string) => (await page.locator('.wh-rack', { hasText: name }).boundingBox())!;
    // Box from above-left of A-01's label to below-right of A-04's: covers A-01..A-04 at least.
    const a1 = await box('A-01');
    const a4 = await box('A-04');
    const x0 = Math.max(stage.x + 10, a1.x - 60);
    const y0 = Math.max(stage.y + 70, a1.y - 30);
    const x1 = a4.x + a4.width + 60;
    const y1 = a4.y + 120;
    await page.keyboard.down('Shift');
    await page.mouse.move(x0, y0);
    await page.mouse.down();
    await page.mouse.move((x0 + x1) / 2, (y0 + y1) / 2, { steps: 4 });
    await page.mouse.move(x1, y1, { steps: 4 });
    await page.mouse.up();
    await page.keyboard.up('Shift');
    await expect(group(page)).toContainText(/\d+ מדפים נבחרו/);
  });

  test('in the map: Shift+click builds a group; the panel shows its cells and products', async ({ app, page }, info) => {
    await app.goto('/warehouse');
    const below = async (name: string) => {
      const b = (await page.locator('.wh-rack', { hasText: name }).boundingBox())!;
      return { x: b.x + b.width / 2, y: b.y + b.height + 22 }; // on the rack, just under its label
    };
    await expect(page.locator('.wh-rack', { hasText: 'A-04' })).toBeVisible();
    await page.waitForTimeout(800); // the first framing flight
    const a1 = await below('A-01');
    await page.mouse.click(a1.x, a1.y);
    const a2 = await below('A-02');
    await page.keyboard.down('Shift');
    await page.mouse.click(a2.x, a2.y);
    await page.keyboard.up('Shift');
    const panel = page.getByRole('region', { name: 'המדפים שנבחרו' });
    await expect(panel).toContainText('2 מדפים נבחרו');
    await expect(panel).toContainText('מה יש בהם');
    await expect(panel.getByRole('button', { name: 'ערוך את המדפים' })).toBeVisible();
    await page.screenshot({ path: info.outputPath('multiselect-view.png') });

    // Select mode (the button under the zoom controls): plain clicks add racks.
    await page.getByRole('button', { name: 'בחירה מרובה', exact: true }).click();
    const chip = page.getByRole('status', { name: 'מצב בחירה מרובה' });
    await expect(chip).toContainText('2 מדפים נבחרו');
    const a6 = await below('A-06'); // front row: nothing stands before it
    await page.mouse.click(a6.x, a6.y);
    await expect(panel).toContainText('3 מדפים נבחרו');
    await chip.getByRole('button', { name: 'סיום' }).click();
    await expect(chip).toHaveCount(0);
    await expect(panel).toContainText('3 מדפים נבחרו');

    // "ערוך את המדפים" opens edit mode with the group kept: it moves as one.
    await panel.getByRole('button', { name: 'ערוך את המדפים' }).click();
    await expect(page.getByRole('group', { name: 'פעולות על המדפים שנבחרו' })).toContainText('3 מדפים נבחרו');
    await page.locator('.wh-stage').focus();
    await page.keyboard.press('Escape');
    await expect(panel).toHaveCount(0);
  });
});
