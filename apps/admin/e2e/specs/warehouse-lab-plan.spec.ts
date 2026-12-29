import type { Page } from '@playwright/test';
import { expect, test } from '../fixtures';

// Drives the 3D map, which GPU-less CI runners draw on the CPU: these tests get three times the timeout.
test.slow();

// Labs are hidden behind a flag (WH-2); these specs exercise them.
test.use({ labs: true });

/*
 * Lab "plan": the edit session's changes on the map (toolbar toggle with a count) and a summary
 * dialog before saving. With the lab switched off, save goes straight through.
 */
const panel = (page: Page) => page.getByRole('complementary', { name: 'פרטים' });

async function nudgeD01(page: Page) {
  await page.getByRole('button', { name: 'ערוך פריסה' }).click();
  await panel(page).getByRole('button', { name: 'D-01', exact: true }).click();
  await page.locator('.wh-stage').focus();
  await page.keyboard.press('ArrowLeft');
}

test.describe('warehouse lab: plan mode', () => {
  test('counts the change, summarises it before saving, then saves', async ({ app, page }) => {
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await app.goto('/warehouse');
    await page.getByRole('button', { name: 'ערוך פריסה' }).click();
    const toggle = page.getByRole('button', { name: 'הצג שינויים' });
    await expect(toggle).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByTestId('plan-count')).toHaveText('אין שינויים');

    await panel(page).getByRole('button', { name: 'D-01', exact: true }).click();
    await page.locator('.wh-stage').focus();
    await page.keyboard.press('ArrowLeft');
    await expect(page.getByTestId('plan-count')).toHaveText('שינוי אחד');

    // The overlay can be hidden and shown again without touching the count.
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-pressed', 'false');
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-pressed', 'true');

    // "Back to editing" keeps the session open.
    await page.getByRole('button', { name: 'שמור פריסה' }).click();
    const dialog = app.dialog('סיכום שינויים בפריסה');
    await expect(dialog).toContainText('הוזזו');
    await expect(dialog).toContainText('מדף אחד');
    await expect(dialog).not.toContainText('יצטרכו לזוז'); // D-01 is empty
    await dialog.getByRole('button', { name: 'חזרה לעריכה' }).click();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByTestId('plan-count')).toHaveText('שינוי אחד');

    await page.getByRole('button', { name: 'שמור פריסה' }).click();
    await dialog.getByRole('button', { name: 'שמור פריסה' }).click();
    await expect(app.toast('הפריסה נשמרה במכשיר הזה')).toBeVisible();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'הצג שינויים' })).toHaveCount(0);
    expect(errors).toEqual([]);
  });

  test('warns when stocked pallets would have to move', async ({ app, page }) => {
    await app.goto('/warehouse');
    await page.getByRole('button', { name: 'ערוך פריסה' }).click();
    // A-01 holds stock in its first three slots (seed + first proposal).
    await panel(page).getByRole('button', { name: 'A-01', exact: true }).click();
    await page.locator('.wh-stage').focus();
    await page.keyboard.press('ArrowDown');
    await expect(page.getByTestId('plan-count')).toHaveText('שינוי אחד');
    await page.getByRole('button', { name: 'שמור פריסה' }).click();
    await expect(app.dialog('סיכום שינויים בפריסה')).toContainText(/\d+ משטחים עם סחורה יצטרכו לזוז פיזית/);
  });

  test('no changes: save does not ask', async ({ app, page }) => {
    await app.goto('/warehouse');
    await page.getByRole('button', { name: 'ערוך פריסה' }).click();
    await page.getByRole('button', { name: 'שמור פריסה' }).click();
    await expect(app.toast('הפריסה נשמרה במכשיר הזה')).toBeVisible();
    await expect(app.dialog()).toHaveCount(0);
  });

  test('with the lab switched off, save goes straight through', async ({ app, page }) => {
    await app.goto('/warehouse');
    await page.getByRole('button', { name: /ניסיוני/ }).click();
    await page.getByRole('switch', { name: 'מצב תוכנית' }).click();
    await expect(page.getByRole('switch', { name: 'מצב תוכנית' })).toHaveAttribute('aria-checked', 'false');
    await page.keyboard.press('Escape');
    await nudgeD01(page);
    await expect(page.getByRole('button', { name: 'בטל פעולה' })).toBeEnabled();
    await expect(page.getByRole('button', { name: 'הצג שינויים' })).toHaveCount(0);
    await page.getByRole('button', { name: 'שמור פריסה' }).click();
    await expect(app.toast('הפריסה נשמרה במכשיר הזה')).toBeVisible();
    await expect(app.dialog()).toHaveCount(0);
  });
});
