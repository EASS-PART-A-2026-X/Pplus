import { expect, test } from '../fixtures';

// Drives the 3D map, which GPU-less CI runners draw on the CPU: these tests get three times the timeout.
test.slow();

/*
 * The map's view mode (roadmap WH-1, WH-3, WH-4, WH-5): looking is search, one lens, a legend and
 * the figures; building tools appear only after "ערוך פריסה". Seed plan as in warehouse.spec.ts:
 * BAG-50x60 (50 rolls) sits in A-01-1-01 (40) and A-01-1-02 (10).
 */
test.describe('warehouse map: view mode', () => {
  const panel = (page: import('@playwright/test').Page) => page.getByRole('complementary', { name: 'פרטים' });

  test('view mode: prominent search, one lens behind a dropdown, no building tools', async ({ app, page }, info) => {
    await app.goto('/warehouse');
    await expect(page.locator('.wh-rack', { hasText: 'A-01' })).toBeVisible();
    await expect(page.getByRole('combobox', { name: /איפה המוצר/ })).toBeVisible();
    // One active lens; the others in its menu.
    const lens = page.getByRole('button', { name: 'צביעה: מוצר' });
    await expect(lens).toBeVisible();
    await expect(page.getByRole('radiogroup', { name: 'צביעה' })).toHaveCount(0);
    await lens.click();
    await page.getByRole('menuitemradio', { name: 'מילוי' }).click();
    await expect(page.getByRole('button', { name: 'צביעה: מילוי' })).toBeVisible();
    await expect(page.locator('.wh-stage')).toContainText('מתחת לנקודת הזמנה'); // the fill legend
    // Building tools wait for the editor; the figures and alerts share one overview.
    for (const name of ['הוסף מדף', 'שבץ אוטומטית', 'התקרב', 'התרחק'])
      await expect(page.getByRole('button', { name, exact: true })).toHaveCount(0);
    await expect(panel(page).getByRole('tab')).toHaveCount(0);
    await expect(panel(page)).toContainText('תפוסה');
    await expect(panel(page)).toContainText('מתחת לנקודת הזמנה');
    await page.screenshot({ path: info.outputPath('view-mode.png') });

    await page.getByRole('button', { name: 'ערוך פריסה' }).click();
    await expect(page.getByRole('button', { name: 'הוסף מדף' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'התקרב' })).toBeVisible();
    await expect(panel(page).getByRole('tab', { name: 'מבנה' })).toBeVisible();
  });

  test('opens from above by default and remembers the chosen angle', async ({ app, page }) => {
    await app.goto('/warehouse');
    await expect(page.getByRole('radio', { name: 'מבט־על' })).toHaveAttribute('aria-checked', 'true');
    await page.getByRole('radio', { name: 'תלת־ממד' }).click();
    await page.reload();
    await expect(page.getByRole('radio', { name: 'תלת־ממד' })).toHaveAttribute('aria-checked', 'true');
  });

  test('search: the found cells and their quantity, and a cell opens with its contents and actions', async ({ app, page }) => {
    await app.goto('/warehouse');
    await page.getByRole('combobox', { name: /איפה המוצר/ }).fill('bag-50');
    await page.getByRole('option').filter({ hasText: 'BAG-50x60' }).click();
    await expect(page.locator('.wh-stage').getByRole('status')).toContainText('2 תאים · ≈ 50');
    const cells = panel(page).getByRole('list', { name: 'התאים של המוצר' });
    await expect(cells.getByRole('button')).toHaveCount(2);
    await expect(cells).toContainText('A-01-1-01');
    await expect(cells).toContainText('≈ 40');
    await cells.getByRole('button', { name: /A-01-1-02/ }).click();
    await expect(panel(page).getByRole('heading', { level: 2 })).toHaveText('A-01-1-02');
    const actions = panel(page).getByRole('group', { name: 'פעולות על התכולה' });
    await expect(actions.getByRole('link', { name: 'התאמת מלאי' })).toHaveAttribute('href', /\/adjustments\/new\?item=/);
    await expect(actions.getByRole('link', { name: 'תנועות המוצר' })).toHaveAttribute('href', /\/moves\?item=/);
    // Closing the cell goes back to the found list; closing that clears the search.
    await panel(page).getByRole('button', { name: 'סגור וחזור לסקירה' }).click();
    await panel(page).getByRole('button', { name: 'סגור את תוצאת החיפוש' }).click();
    await expect(page).not.toHaveURL(/item=/);
  });

  test('first visit: the sample line opens the editor on the building, fitting the sample or from empty', async ({ app, page }) => {
    await app.goto('/warehouse');
    const card = page.getByRole('region', { name: 'זו פריסה לדוגמה, עוד לא שמורה' });
    await expect(card).toContainText('שובצו בה אוטומטית');
    await card.getByRole('button', { name: 'התחל ריק' }).click();
    await expect(panel(page).getByRole('tab', { name: 'מבנה' })).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator('.wh-rack', { hasText: 'A-01' })).toHaveCount(0);
    await page.getByRole('button', { name: 'צא בלי לשמור' }).click();
    // Leaving brings the proposal back, and the card with it.
    await expect(page.locator('.wh-rack', { hasText: 'A-01' })).toBeVisible();
    await card.getByRole('button', { name: 'התאם למחסן שלי' }).click();
    await expect(page.getByRole('button', { name: 'שמור פריסה' })).toBeVisible();
    await expect(card).toHaveCount(0);
  });

  test('first visit: the card can be hidden, and is gone for good after the first save', async ({ app, page }) => {
    await app.goto('/warehouse');
    const card = page.getByRole('region', { name: 'זו פריסה לדוגמה, עוד לא שמורה' });
    await card.getByRole('button', { name: 'שמור כמו שהיא' }).click();
    await expect(app.toast('הפריסה נשמרה במכשיר הזה')).toBeVisible();
    await expect(card).toHaveCount(0);
    await page.reload();
    await expect(page.locator('.wh-rack', { hasText: 'A-01' })).toBeVisible();
    await expect(card).toHaveCount(0);
  });

  test('dark mode: the floating map chrome follows the theme (and the scene repaints its floor)', async ({ app, page }, info) => {
    await page.addInitScript(() => localStorage.setItem('pplus.theme.v1', 'dark'));
    await app.goto('/warehouse');
    await expect(page.locator('.wh-rack', { hasText: 'A-01' })).toBeVisible();
    const bg = await page.locator('.wh-search').first().evaluate((el) => getComputedStyle(el).backgroundColor);
    // A dark card, not the light theme's white.
    const scale = bg.startsWith('color(') ? 255 : 1; // color-mix() computes to color(srgb r g b / a), 0–1
    const rgb = (bg.match(/[\d.]+/g) ?? []).slice(0, 3).map((v) => Number(v) * scale);
    expect(rgb).toHaveLength(3);
    expect(Math.max(...rgb)).toBeLessThan(80);
    await page.waitForTimeout(500);
    await page.locator('.wh-stage').screenshot({ path: info.outputPath('dark.png') });
  });
});
