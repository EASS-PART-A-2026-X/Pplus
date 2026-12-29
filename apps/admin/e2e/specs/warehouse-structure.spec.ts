import { expect, test } from '../fixtures';

// Drives the 3D map, which GPU-less CI runners draw on the CPU: these tests get three times the timeout.
test.slow();

/*
 * Editing the building (floor size, zones, docks) and keeping shelves for a product that may have
 * no stock. Template: 48 × 30 m, zones שקיות ושקים / גלילים וניילון / אחסון רצפה / קבלה ומשלוח,
 * docks רמפה 1–3; rack D-01 is a 3-bay floor block in קבלה ומשלוח. BAG-100x120-40 has no stock.
 */
test.describe('warehouse structure', () => {
  const panel = (page: import('@playwright/test').Page) => page.getByRole('complementary', { name: 'פרטים' });

  test.beforeEach(async ({ page }) => {
    // Only the core map: the plan lab would put a summary dialog in front of save.
    await page.addInitScript(() => localStorage.setItem('pplus.warehouse.labs.v1', JSON.stringify({ plan: false })));
  });

  test('edit mode shows the building editor; rename a zone, add a zone and a dock, save', async ({ app, page }) => {
    await app.goto('/warehouse');
    await expect(panel(page).getByRole('tab', { name: 'אזורים' })).toHaveCount(0);
    await page.getByRole('button', { name: 'ערוך פריסה' }).click();
    await panel(page).getByRole('tab', { name: 'אזורים' }).click();
    const editor = panel(page).getByRole('region', { name: 'אזורים' });
    await expect(editor).toBeVisible();

    const zone = editor.getByRole('listitem', { name: 'אזור קבלה ומשלוח' });
    await zone.getByLabel('שם האזור').fill('רציף');
    await zone.getByLabel('שם האזור').press('Enter');
    await expect(page.locator('.wh-zone', { hasText: 'רציף' })).toBeVisible();
    await expect(editor.getByRole('listitem', { name: 'אזור רציף' })).toBeVisible();

    await editor.getByRole('button', { name: 'הוסף אזור' }).click();
    await expect(editor.getByRole('listitem', { name: 'אזור אזור E' })).toBeVisible();

    await panel(page).getByRole('tab', { name: 'רמפות' }).click();
    await panel(page).getByRole('region', { name: 'רמפות' }).getByRole('button', { name: 'הוסף רמפה' }).click();
    await expect(page.locator('.wh-dock', { hasText: 'רמפה 4' })).toBeVisible();

    await page.getByRole('button', { name: 'שמור פריסה' }).click();
    await expect(app.toast('הפריסה נשמרה במכשיר הזה')).toBeVisible();
    await page.reload();
    await expect(page.locator('.wh-zone', { hasText: 'רציף' })).toBeVisible();
    await expect(page.locator('.wh-dock', { hasText: 'רמפה 4' })).toBeVisible();
  });

  test('refused edits explain why and snap the field back', async ({ app, page }) => {
    await app.goto('/warehouse');
    await page.getByRole('button', { name: 'ערוך פריסה' }).click();
    await panel(page).getByRole('tab', { name: 'מבנה' }).click();
    const editor = panel(page).getByRole('region', { name: 'מבנה המחסן' });
    const width = editor.getByLabel('רוחב (מ׳)');
    await width.fill('20');
    await width.press('Enter');
    await expect(app.toast('מחוץ לקירות')).toBeVisible();
    await expect(width).toHaveValue('48');

    await panel(page).getByRole('tab', { name: 'אזורים' }).click();
    const zones = panel(page).getByRole('region', { name: 'אזורים' });
    await zones.getByRole('listitem', { name: 'אזור שקיות ושקים' }).getByRole('button', { name: 'הסר את שקיות ושקים' }).click();
    await expect(app.toast('מדפים')).toBeVisible();

    await panel(page).getByRole('tab', { name: 'מבנה' }).click();
    await width.fill('52');
    await width.press('Enter');
    await expect(width).toHaveValue('52');
    await expect(page.getByRole('button', { name: 'בטל פעולה' })).toBeEnabled();
  });

  test('keep a whole rack for a product that is out of stock', async ({ app, page }) => {
    await app.goto('/warehouse');
    await page.getByRole('button', { name: 'ערוך פריסה' }).click();
    await panel(page).getByRole('button', { name: 'D-01', exact: true }).click();
    const reserve = panel(page).getByRole('group', { name: 'שמירת מקום למוצר' });
    await app.pickItem(reserve.getByRole('button', { name: 'בחר מוצר לשמירה' }), 'BAG-100', 'BAG-100x120-40');
    await reserve.getByRole('button', { name: 'שמור את כל המדף D-01' }).click();
    for (const bay of ['01', '02', '03'])
      await expect(panel(page).getByRole('button', { name: `תא D-01-1-${bay}: שמור למוצר, אין במלאי` })).toBeVisible();

    // Nothing left to take; then clear it again.
    await reserve.getByRole('button', { name: 'שמור את כל המדף D-01' }).click();
    await expect(app.toast('אין תאים פנויים')).toBeVisible();
    await reserve.getByRole('button', { name: 'נקה את השמירה למוצר הזה' }).click();
    await expect(panel(page).getByRole('button', { name: 'תא D-01-1-01: פנוי' })).toBeVisible();
  });
});
