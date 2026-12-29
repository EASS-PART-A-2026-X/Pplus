import { expect, test } from '../fixtures';

// Drives the 3D map, which GPU-less CI runners draw on the CPU: these tests get three times the timeout.
test.slow();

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
    // Nothing saved yet: one slim "this is a sample" line with the ways on, not a standing warning (WH-3).
    await expect(page.getByRole('region', { name: 'זו פריסה לדוגמה, עוד לא שמורה' })).toBeVisible();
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

  test('calm header: the build banner is dismissible per warehouse, the map starts high, every map tool is named', async ({ app, page }) => {
    await page.addInitScript(() => localStorage.setItem('pplus.warehouse.labs.v1', JSON.stringify({ plan: false })));
    await page.setViewportSize({ width: 1440, height: 900 });
    await app.goto('/warehouse');
    const banner = page.getByRole('region', { name: 'זו פריסה לדוגמה, עוד לא שמורה' });
    await expect(banner).toBeVisible();
    await page.getByRole('button', { name: 'הסתר את ההדרכה' }).click();
    await expect(banner).toHaveCount(0);
    await page.reload();
    await expect(page.locator('.wh-rack', { hasText: 'A-01' })).toBeVisible();
    await expect(banner).toHaveCount(0); // stays dismissed after a reload
    // One summary row (~56 px) instead of three tiles.
    const row = (await panel(page).getByRole('group', { name: 'סיכום המחסן' }).boundingBox())!;
    expect(row.height).toBeLessThanOrEqual(60);
    // Saved (not a proposal any more): the map's top edge is within 240 px of the viewport's.
    await page.getByRole('button', { name: 'ערוך פריסה' }).click();
    await page.getByRole('button', { name: 'שמור פריסה' }).click();
    await page.reload();
    await expect(page.locator('.wh-rack', { hasText: 'A-01' })).toBeVisible();
    expect((await page.locator('.wh-stage').boundingBox())!.y).toBeLessThanOrEqual(240);
    // The map's tools sit in one labelled toolbar, each with a tooltip and an accessible name.
    const tools = page.getByRole('toolbar', { name: 'כלי המפה' });
    await expect(tools.getByRole('button', { name: 'מסך מלא', exact: true })).toBeVisible();
    for (const b of await tools.getByRole('button').all()) {
      expect(await b.getAttribute('aria-label')).toBeTruthy();
      expect(await b.getAttribute('title')).toBeTruthy();
    }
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
    await expect(page.locator('.wh-stage').getByRole('status')).toContainText('תא אחד · ≈ 30');
    await page.reload();
    await expect(page.locator('.wh-stage').getByRole('status')).toContainText('שקית אשפה 75×90');
    await page.getByRole('button', { name: 'נקה סימון' }).click();
    await expect(page).not.toHaveURL(/item=/);
  });

  test('edit: grow a rack, give a slot an item, save — and it is still there after a reload', async ({ app, page }) => {
    await page.addInitScript(() => localStorage.setItem('pplus.labs', '1')); // lab "plan" (WH-2: labs are behind a flag)
    await app.goto('/warehouse');
    await page.getByRole('button', { name: 'ערוך פריסה' }).click();
    await panel(page).getByRole('button', { name: 'D-01', exact: true }).click();
    await panel(page).getByRole('button', { name: 'עוד תאים לרוחב' }).click();
    await panel(page).getByRole('button', { name: 'תא D-01-1-04: פנוי' }).click();
    await app.pickItem(panel(page).getByRole('button', { name: 'בחר מוצר לתא' }), 'BAG-100', 'BAG-100x120-40');
    await expect(panel(page)).toContainText('שקית אשפה 100×120');
    await page.getByRole('button', { name: 'שמור פריסה' }).click();
    // Lab "plan" (on once labs are enabled) sums up the edit before saving.
    const summary = app.dialog('סיכום שינויים בפריסה');
    await expect(summary).toContainText('שונה גודל');
    await expect(summary).toContainText('שיבוצים שהשתנו');
    await summary.getByRole('button', { name: 'שמור פריסה' }).click();
    await expect(app.toast('הפריסה נשמרה במכשיר הזה')).toBeVisible();

    await page.reload();
    await expect(app.heading()).toHaveText('מפת המחסן');
    await expect(page.locator('main')).not.toContainText('בנה את המחסן שלך');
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

  test('choose several cells in a rack and fill them with one product, as one undo step', async ({ app, page }, info) => {
    await app.goto('/warehouse');
    await panel(page).getByRole('button', { name: 'B-03', exact: true }).click();
    const cell = (level: number, bay: number) =>
      panel(page).getByRole('button', { name: new RegExp(`^תא B-03-${level}-0${bay}:`) });
    const mid = async (level: number, bay: number) => {
      const b = (await cell(level, bay).boundingBox())!;
      return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
    };
    const chosen = [[3, 2], [3, 3], [3, 4], [2, 2]] as const;
    const before = await Promise.all(chosen.map(([l, bay]) => cell(l, bay).getAttribute('aria-label')));
    // Drag across three cells of one level: the rectangle between them is chosen.
    const a = await mid(3, 2);
    const b = await mid(3, 4);
    await page.mouse.move(a.x, a.y);
    await page.mouse.down();
    await page.mouse.move(b.x, b.y, { steps: 6 });
    await page.mouse.up();
    const bar = panel(page).getByRole('group', { name: 'התאים שנבחרו' });
    await expect(bar).toContainText('3 תאים נבחרו');
    // Shift+click adds one more cell, from another level.
    await page.keyboard.down('Shift');
    await cell(2, 2).click();
    await page.keyboard.up('Shift');
    await expect(bar).toContainText('4 תאים נבחרו');
    await page.screenshot({ path: info.outputPath('cells-picked.png') });

    // Filling from the map view enters edit mode and applies it as a single edit.
    await app.pickItem(bar.getByRole('button', { name: 'בחר מוצר למילוי התאים' }), 'BAG-100', 'BAG-100x120-40');
    await expect(app.toast('שובץ ב-4 תאים')).toBeVisible();
    for (const [l, bay] of chosen) await expect(cell(l, bay)).toHaveAccessibleName(/שמור למוצר, אין במלאי/);
    await expect(bar).toHaveCount(0);
    // One Ctrl+Z puts every cell back as it was.
    await page.locator('.wh-stage').focus();
    await page.keyboard.press('Control+z');
    for (const [k, [l, bay]] of chosen.entries()) await expect(cell(l, bay)).toHaveAccessibleName(before[k]!);
  });
});
