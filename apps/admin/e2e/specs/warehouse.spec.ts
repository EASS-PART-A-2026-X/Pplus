import { expect, test } from '../fixtures';

/*
 * The warehouse map. Seed stock (mock/db.ts): BAG-50x60 = 50 rolls, BAG-75x90 = 30 cartons,
 * VEST-1 = 990, VEST-2 = 1000, everything else 0. With no saved plan the page proposes one:
 * items by SKU into rack A-01 onwards, 40 per slot — so A-01-1-01/02 hold BAG-50x60 (40 + 10)
 * and A-01-1-03 holds BAG-75x90.
 */
test.describe('warehouse map', () => {
  const panel = (page: import('@playwright/test').Page) => page.getByRole('complementary', { name: 'פרטים' });

  test('opens from the sidebar and draws the floor in 3D', async ({ app, page }, info) => {
    await app.goto('/today');
    await app.sidebar().getByRole('link', { name: 'מפת המחסן' }).click();
    await expect(page).toHaveURL(/\/warehouse$/);
    await expect(app.heading()).toHaveText('מפת המחסן');
    await expect(page.locator('main')).toContainText('זו הצעה ראשונית');
    await expect(page.locator('canvas.wh-canvas')).toBeVisible();
    await expect(page.locator('.wh-rack', { hasText: 'A-01' })).toBeVisible(); // a label three.js placed
    await expect(page.locator('main')).not.toContainText('WebGL');
    await expect(panel(page)).toContainText('תפוסה');
    // Labels must land inside the stage (an RTL page once pushed them all off its right edge).
    const stage = (await page.locator('.wh-stage').boundingBox())!;
    const label = (await page.locator('.wh-rack', { hasText: 'A-01' }).boundingBox())!;
    expect(label.x).toBeGreaterThan(stage.x);
    expect(label.x + label.width).toBeLessThan(stage.x + stage.width);
    // The page is the window: no vertical scroll, the map runs to the bottom edge.
    const fits = await page.evaluate(() => document.documentElement.scrollHeight <= window.innerHeight);
    expect(fits).toBe(true);
    expect(stage.y + stage.height).toBeGreaterThan(page.viewportSize()!.height - 40);
    await page.screenshot({ path: info.outputPath('warehouse.png') });
  });

  test('rack → slot drill-down shows the item, its share and its other slots', async ({ app, page }) => {
    await app.goto('/warehouse');
    await panel(page).getByRole('button', { name: 'A-01', exact: true }).click();
    await expect(panel(page).getByRole('heading', { level: 2 })).toHaveText('A-01');
    await panel(page).getByRole('button', { name: 'תא A-01-1-01: ≈ 40' }).click();
    await expect(panel(page).getByRole('heading', { level: 2 })).toHaveText('A-01-1-01');
    await expect(panel(page)).toContainText('שקית אשפה 50×60');
    await expect(panel(page)).toContainText('≈ 40');
    await expect(panel(page)).toContainText('מלאי נמוך');
    // The neighbouring slot of the same item is one click away.
    await panel(page).getByRole('button', { name: 'A-01-1-02', exact: true }).click();
    await expect(panel(page).getByRole('heading', { level: 2 })).toHaveText('A-01-1-02');
    await expect(panel(page)).toContainText('≈ 10');
  });

  test('every stock figure in the slot panel opens "why this number"', async ({ app, page }) => {
    await app.goto('/warehouse');
    await panel(page).getByRole('button', { name: 'A-01', exact: true }).click();
    await panel(page).getByRole('button', { name: 'תא A-01-1-03: ≈ 30' }).click();
    await panel(page).getByRole('button', { name: /^במלאי: 30/ }).click();
    await expect(app.dialog()).toBeVisible();
  });

  test('search marks an item on the map and keeps it in the URL', async ({ app, page }) => {
    await app.goto('/warehouse');
    await page.getByRole('combobox', { name: /איפה המוצר/ }).fill('bag-75');
    await page.getByRole('option').filter({ hasText: 'BAG-75x90-28-LD' }).click();
    await expect(page).toHaveURL(/item=/);
    await expect(page.locator('.wh-stage').getByRole('status')).toContainText('1 תאים');
    await page.reload();
    await expect(page.locator('.wh-stage').getByRole('status')).toContainText('שקית אשפה 75×90');
    await page.getByRole('button', { name: 'נקה סימון' }).click();
    await expect(page).not.toHaveURL(/item=/);
  });

  test('edit: grow a rack, give a slot an item, save — and it is still there after a reload', async ({ app, page }) => {
    await app.goto('/warehouse');
    await page.getByRole('button', { name: 'ערוך פריסה' }).click();
    await panel(page).getByRole('button', { name: 'D-01', exact: true }).click();
    await panel(page).getByRole('button', { name: 'עוד תאים לרוחב' }).click();
    await panel(page).getByRole('button', { name: 'תא D-01-1-04: פנוי' }).click();
    await app.pickItem(panel(page).getByRole('button', { name: 'בחר מוצר לתא' }), 'BAG-100', 'BAG-100x120-40');
    await expect(panel(page)).toContainText('שקית אשפה 100×120');
    await page.getByRole('button', { name: 'שמור פריסה' }).click();
    // Lab "plan" (on by default) sums up the edit before saving.
    const summary = app.dialog('סיכום שינויים בפריסה');
    await expect(summary).toContainText('שונה גודל');
    await expect(summary).toContainText('שיבוצים שהשתנו');
    await summary.getByRole('button', { name: 'שמור פריסה' }).click();
    await expect(app.toast('הפריסה נשמרה במכשיר הזה')).toBeVisible();

    await page.reload();
    await expect(app.heading()).toHaveText('מפת המחסן');
    await expect(page.locator('main')).not.toContainText('זו הצעה ראשונית');
    await panel(page).getByRole('button', { name: 'D-01', exact: true }).click();
    await expect(panel(page).getByRole('button', { name: 'תא D-01-1-04: שמור למוצר, אין במלאי' })).toBeVisible();
  });

  test('edit: a rack with assigned slots cannot be removed; leaving discards changes', async ({ app, page }) => {
    await app.goto('/warehouse');
    await page.getByRole('button', { name: 'ערוך פריסה' }).click();
    await panel(page).getByRole('button', { name: 'A-01', exact: true }).click();
    await panel(page).getByRole('button', { name: 'הסר מדף' }).click();
    await expect(app.toast('יש מוצרים משובצים במדף')).toBeVisible();

    await panel(page).getByRole('button', { name: 'סגור וחזור לסקירה' }).click();
    await panel(page).getByRole('button', { name: 'D-01', exact: true }).click();
    await panel(page).getByRole('button', { name: 'הסר מדף' }).click();
    await expect(panel(page).getByRole('button', { name: 'D-01', exact: true })).toHaveCount(0);
    await page.getByRole('button', { name: 'צא בלי לשמור' }).click();
    await app.dialog('לצאת בלי לשמור?').getByRole('button', { name: 'צא בלי לשמור' }).click();
    await expect(panel(page).getByRole('button', { name: 'D-01', exact: true })).toBeVisible();
  });

  test('keyboard: arrows nudge the selected rack one grid step, Ctrl+Z takes it back', async ({ app, page }) => {
    await app.goto('/warehouse');
    await page.getByRole('button', { name: 'ערוך פריסה' }).click();
    await panel(page).getByRole('button', { name: 'D-01', exact: true }).click();
    const undo = page.getByRole('button', { name: 'בטל פעולה' });
    await expect(undo).toBeDisabled();
    await page.locator('.wh-stage').focus();
    await page.keyboard.press('ArrowLeft');
    await expect(undo).toBeEnabled();
    await page.keyboard.press('Control+z');
    await expect(undo).toBeDisabled();
    // Redo (Ctrl+Shift+Z or Ctrl+Y) brings the nudge back.
    const redo = page.getByRole('button', { name: /^בצע שוב/ });
    await expect(redo).toBeEnabled();
    await page.keyboard.press('Control+Shift+z');
    await expect(undo).toBeEnabled();
    await expect(redo).toBeDisabled();
    await page.keyboard.press('Control+z');
    await page.keyboard.press('Control+y');
    await expect(redo).toBeDisabled();
  });

  test('full-window mode floats the toolbar and the panel over the map, and Esc leaves it', async ({ app, page }, info) => {
    await app.goto('/warehouse');
    await expect(page.locator('.wh-rack', { hasText: 'A-01' })).toBeVisible();
    await page.getByRole('button', { name: 'מסך מלא', exact: true }).click();
    const stage = page.locator('.wh-stage');
    const vp = page.viewportSize()!;
    await expect(page.locator('.wh-full')).toBeVisible();
    const box = (await stage.boundingBox())!;
    expect(box.width).toBe(vp.width);
    expect(box.height).toBe(vp.height);
    // The tools are still there, as floating widgets, and still work.
    const tools = page.getByRole('toolbar', { name: 'כלי המפה' });
    await expect(tools.getByRole('button', { name: 'ערוך פריסה' })).toBeVisible();
    await page.waitForTimeout(700); // the camera's re-framing flight
    await page.screenshot({ path: info.outputPath('warehouse-full-home.png') });
    await panel(page).getByRole('button', { name: 'A-01', exact: true }).click();
    await expect(panel(page).getByRole('heading', { level: 2 })).toHaveText('A-01');
    // The map's own chrome steps aside: the search sits below the toolbar, not under it.
    const bar = (await page.locator('.wh-widget-top').boundingBox())!;
    const search = (await page.getByRole('combobox', { name: /איפה המוצר/ }).boundingBox())!;
    expect(search.y).toBeGreaterThanOrEqual(bar.y + bar.height);
    await page.screenshot({ path: info.outputPath('warehouse-full.png') });
    // The panel folds away and comes back.
    await panel(page).getByRole('button', { name: 'מזער את לוח הפרטים' }).click();
    await expect(panel(page).getByRole('heading', { level: 2 })).toBeHidden();
    await panel(page).getByRole('button', { name: 'פתח את לוח הפרטים' }).click();
    await expect(panel(page).getByRole('heading', { level: 2 })).toHaveText('A-01');
    // Esc first clears the selection, then leaves full-window mode; the scene survives both ways.
    await stage.focus();
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await expect(page.locator('.wh-full')).toHaveCount(0);
    await expect(app.heading()).toHaveText('מפת המחסן');
    await expect(page.locator('canvas.wh-canvas')).toHaveCount(1);
    await expect(page.locator('.wh-rack', { hasText: 'A-01' })).toBeVisible();
  });
});
