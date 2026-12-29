import type { Page } from '@playwright/test';
import { expect, test } from '../fixtures';

// Drives the 3D map, which GPU-less CI runners draw on the CPU: these tests get three times the timeout.
test.slow();

// Labs are hidden behind a flag (WH-2); these specs exercise them.
test.use({ labs: true });

/*
 * Lab "copy" (src/features/warehouse/labs/copy.tsx): Ctrl+C / Ctrl+V / Ctrl+D copy the selected
 * rack in edit mode, and the rack panel repeats a rack as a row. The seed plan has one rack in the
 * receiving zone, D-01, with nothing assigned to it.
 */
test.describe('warehouse lab: copy', () => {
  const panel = (page: Page) => page.getByRole('complementary', { name: 'פרטים' });

  async function editD01(page: Page) {
    await page.getByRole('button', { name: 'ערוך פריסה' }).click();
    await panel(page).getByRole('button', { name: 'D-01', exact: true }).click();
    await expect(panel(page).getByRole('heading', { level: 2 })).toHaveText('D-01');
  }

  test('Ctrl+D duplicates the selected rack and selects the copy; undo is available', async ({ app, page }) => {
    await app.goto('/warehouse');
    await editD01(page);
    await page.locator('.wh-stage').focus();
    await page.keyboard.press('Control+d');
    await expect(panel(page).getByRole('heading', { level: 2 })).toHaveText('D-02');
    await expect(page.getByRole('button', { name: 'בטל פעולה' })).toBeEnabled();
    await panel(page).getByRole('button', { name: 'סגור וחזור לסקירה' }).click();
    await expect(panel(page).getByRole('button', { name: 'D-02', exact: true })).toBeVisible();
  });

  test('Ctrl+C then Ctrl+V pastes a copy', async ({ app, page }) => {
    await app.goto('/warehouse');
    await editD01(page);
    await page.locator('.wh-stage').focus();
    await page.keyboard.press('Control+c');
    await expect(app.toast('המדף הועתק')).toBeVisible();
    await page.keyboard.press('Control+v');
    await expect(panel(page).getByRole('heading', { level: 2 })).toHaveText('D-02');
  });

  test('the row form repeats a rack N times and selects the last one', async ({ app, page }) => {
    await app.goto('/warehouse');
    await editD01(page);
    const form = panel(page).getByRole('region', { name: 'שורת מדפים' });
    await form.getByRole('radio', { name: 'שמאלה' }).click();
    await form.getByLabel('כמה מדפים').fill('2');
    await expect(form).toContainText('2 מדפים (D-02–D-03)');
    await form.getByRole('button', { name: 'צור שורה' }).click();
    await expect(panel(page).getByRole('heading', { level: 2 })).toHaveText('D-03');
    await panel(page).getByRole('button', { name: 'סגור וחזור לסקירה' }).click();
    await expect(panel(page).getByRole('button', { name: 'D-02', exact: true })).toBeVisible();
    await expect(panel(page).getByRole('button', { name: 'D-03', exact: true })).toBeVisible();
  });

  test('a row that does not fit is refused up front', async ({ app, page }) => {
    await app.goto('/warehouse');
    await editD01(page);
    const form = panel(page).getByRole('region', { name: 'שורת מדפים' });
    await form.getByRole('radio', { name: 'קדימה' }).click();
    await form.getByLabel('כמה מדפים').fill('20');
    await expect(form.getByRole('button', { name: 'צור שורה' })).toBeDisabled();
  });

  test('with the lab off, Ctrl+D does nothing', async ({ app, page }) => {
    await page.addInitScript(() => localStorage.setItem('pplus.warehouse.labs.v1', JSON.stringify({ copy: false })));
    await app.goto('/warehouse');
    await editD01(page);
    await expect(panel(page).getByRole('region', { name: 'שורת מדפים' })).toHaveCount(0);
    await page.locator('.wh-stage').focus();
    await page.keyboard.press('Control+d');
    await expect(panel(page).getByRole('heading', { level: 2 })).toHaveText('D-01');
    await expect(page.getByRole('button', { name: 'בטל פעולה' })).toBeDisabled();
  });
});
