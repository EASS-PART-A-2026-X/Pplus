import type { Page } from '@playwright/test';
import { expect, test } from '../fixtures';

// Drives the 3D map, which GPU-less CI runners draw on the CPU: these tests get three times the timeout.
test.slow();

// Labs are hidden behind a flag (WH-2); these specs exercise them.
test.use({ labs: true });

/*
 * Lab "radial" (src/features/warehouse/labs/radial.tsx): a right click on a rack or slot opens a
 * ring of actions; "?" opens the shortcut sheet.
 */
test.describe('warehouse lab: radial menu and shortcut sheet', () => {
  const panel = (page: Page) => page.getByRole('complementary', { name: 'פרטים' });

  /** Right-clicks the canvas just below rack A-01's label (on the rack's top level). */
  async function rightClickA01(page: Page) {
    const label = page.locator('.wh-rack', { hasText: 'A-01' });
    await expect(label).toBeVisible({ timeout: 15_000 });
    // Let the camera's opening flight settle so the label stays where we measured it.
    await page.waitForTimeout(900);
    const box = (await label.boundingBox())!;
    await page.mouse.click(box.x + box.width / 2, box.y + box.height + 14, { button: 'right' });
  }

  test('a right click on a rack opens the ring; arrows move focus, Escape closes it', async ({ app, page }) => {
    await app.goto('/warehouse');
    await rightClickA01(page);
    const menu = page.getByRole('menu', { name: /A-01/ });
    await expect(menu).toBeVisible();
    const items = menu.getByRole('menuitem');
    expect(await items.count()).toBeGreaterThanOrEqual(3);
    await expect(items.first()).toBeFocused();
    await page.keyboard.press('ArrowRight');
    await expect(items.nth(1)).toBeFocused();
    await page.keyboard.press('ArrowLeft');
    await expect(items.first()).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(menu).toHaveCount(0);
  });

  test('the first action opens the details of what was clicked', async ({ app, page }) => {
    await app.goto('/warehouse');
    await rightClickA01(page);
    const menu = page.getByRole('menu', { name: /A-01/ });
    await menu.getByRole('menuitem').first().click();
    await expect(menu).toHaveCount(0);
    await expect(panel(page).getByRole('heading', { level: 2 })).toContainText('A-01');
  });

  test('in edit mode the ring offers rack actions with their keys', async ({ app, page }) => {
    await app.goto('/warehouse');
    await page.getByRole('button', { name: 'ערוך פריסה' }).click();
    await rightClickA01(page);
    const menu = page.getByRole('menu', { name: 'פעולות עבור A-01' });
    await expect(menu.getByRole('menuitem', { name: 'סובב (R)' })).toBeVisible();
    await expect(menu.getByRole('menuitem', { name: 'שכפל (Ctrl+D)' })).toBeVisible();
    await expect(menu.getByRole('menuitem', { name: 'הסר (Del)' })).toBeVisible();
    // A click outside closes it.
    await page.getByRole('heading', { level: 1 }).click();
    await expect(menu).toHaveCount(0);
  });

  test('? opens the shortcut sheet, grouped, and Escape closes it', async ({ app, page }) => {
    await app.goto('/warehouse');
    await page.locator('.wh-stage').focus();
    await page.keyboard.press('Shift+?');
    const sheet = app.dialog('מקשי קיצור');
    await expect(sheet).toBeVisible();
    await expect(sheet.getByRole('heading', { name: 'ניווט' })).toBeVisible();
    await expect(sheet.getByRole('heading', { name: /^עריכה/ })).toBeVisible();
    await expect(sheet.getByRole('heading', { name: 'העתקה ושורת מדפים' })).toBeVisible();
    await expect(sheet).toContainText('Ctrl+D');
    await page.keyboard.press('Escape');
    await expect(sheet).toHaveCount(0);
    await expect(page.locator('.wh-stage')).toBeFocused();
  });

  test('with the lab off, ? and right click do nothing', async ({ app, page }) => {
    await page.addInitScript(() => localStorage.setItem('pplus.warehouse.labs.v1', JSON.stringify({ radial: false })));
    await app.goto('/warehouse');
    await page.locator('.wh-stage').focus();
    await page.keyboard.press('Shift+?');
    await expect(app.dialog()).toHaveCount(0);
    await rightClickA01(page);
    await expect(page.getByRole('menu')).toHaveCount(0);
  });
});
