import { expect, test } from '../fixtures';

/*
 * Lab "multiselect" (src/features/warehouse/labs/multiselect.tsx): Ctrl+A takes every rack of the
 * template (12), the group moves as one and Ctrl+Z takes the move back.
 */
const LABS_KEY = 'pplus.warehouse.labs.v1';

test.describe('warehouse lab: multiselect', () => {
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

  test('switched off: Ctrl+A does nothing', async ({ app, page }) => {
    await page.addInitScript((k) => localStorage.setItem(k, JSON.stringify({ multiselect: false })), LABS_KEY);
    await app.goto('/warehouse');
    await expect(page.locator('.wh-rack', { hasText: 'A-01' })).toBeVisible();
    await page.getByRole('button', { name: 'ערוך פריסה' }).click();
    await page.locator('.wh-stage').focus();
    await page.keyboard.press('Control+a');
    await expect(page.getByText('מדפים נבחרו')).toHaveCount(0);
  });
});
