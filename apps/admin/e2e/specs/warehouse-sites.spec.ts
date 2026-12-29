import { expect, test } from '../fixtures';

// Drives the 3D map, which GPU-less CI runners draw on the CPU: these tests get three times the timeout.
test.slow();

/*
 * Several warehouses: add, switch, rename, delete, the combined view, and finding an item that
 * lives in another warehouse. The first warehouse is the proposal built from the template
 * (rack A-01 holds BAG-50x60 and BAG-75x90).
 */
test.describe('warehouses', () => {
  const panel = (page: import('@playwright/test').Page) => page.getByRole('complementary', { name: 'פרטים' });
  const tabs = (page: import('@playwright/test').Page) => page.getByRole('tablist', { name: 'בחירת מחסן' });

  test.beforeEach(async ({ page }) => {
    // Only the core map: the plan lab would put a summary dialog in front of save.
    await page.addInitScript(() => localStorage.setItem('pplus.warehouse.labs.v1', JSON.stringify({ plan: false })));
  });

  async function addEmpty(page: import('@playwright/test').Page) {
    await page.getByRole('button', { name: 'מחסן חדש' }).click();
    await page.getByRole('menuitem', { name: 'רצפה ריקה' }).click();
    // Let the menu close and hand focus back before the next step types anywhere.
    await expect(page.getByRole('menu')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'מחסן חדש' })).toBeFocused();
  }

  test('add an empty warehouse, switch between them, and both survive a reload', async ({ app, page }) => {
    await app.goto('/warehouse');
    await expect(tabs(page).getByRole('tab')).toHaveCount(1);
    await expect(tabs(page).getByRole('tab', { name: 'כל המחסנים' })).toHaveCount(0);

    await addEmpty(page);
    await expect(app.toast('נוסף "מחסן 2"')).toBeVisible();
    await expect(tabs(page).getByRole('tab', { name: 'מחסן 2' })).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator('main header p').first()).toContainText('מחסן 2');
    await expect(panel(page).getByRole('button', { name: 'A-01', exact: true })).toHaveCount(0);
    await expect(page.locator('main')).not.toContainText('זו הצעה ראשונית');

    await page.reload();
    await expect(tabs(page).getByRole('tab')).toHaveCount(3); // two warehouses + "all"
    await expect(tabs(page).getByRole('tab', { name: 'מחסן 2' })).toHaveAttribute('aria-selected', 'true');
    await tabs(page).getByRole('tab').first().click();
    await expect(panel(page).getByRole('button', { name: 'A-01', exact: true })).toBeVisible();
  });

  test('the combined view shows every warehouse read-only; editing opens the right one', async ({ app, page }) => {
    await app.goto('/warehouse');
    await addEmpty(page);
    await tabs(page).getByRole('tab', { name: 'כל המחסנים' }).click();
    await expect(page.locator('main header p').first()).toContainText('כל המחסנים (2)');
    await expect(panel(page)).toContainText('מחסן 2 · אזור A');
    await expect(page.locator('.wh-site')).toHaveCount(2);
    await page.waitForTimeout(900); // the camera's re-framing flight
    await page.locator('.wh-stage').screenshot({ path: test.info().outputPath('all-warehouses.png') });
    const edit = page.getByRole('button', { name: 'ערוך פריסה' });
    await expect(edit).toBeDisabled();

    await panel(page).getByRole('button', { name: 'A-01', exact: true }).click();
    await expect(edit).toBeEnabled();
    await edit.click();
    await expect(page.getByRole('button', { name: 'שמור פריסה' })).toBeVisible();
    await expect(panel(page).getByRole('heading', { level: 2 })).toHaveText('A-01');
    await expect(tabs(page).getByRole('tab').first()).toHaveAttribute('aria-selected', 'true');
    // While editing, the other warehouse and the combined view are locked.
    await expect(tabs(page).getByRole('tab', { name: 'מחסן 2' })).toBeDisabled();
    await expect(page.getByRole('button', { name: 'מחסן חדש' })).toBeDisabled();
  });

  test('rename and delete the current warehouse', async ({ app, page }) => {
    await app.goto('/warehouse');
    await addEmpty(page);
    await page.getByRole('button', { name: 'פעולות על מחסן 2' }).click();
    await page.getByRole('menuitem', { name: 'שנה שם' }).click();
    const dialog = app.dialog('שם המחסן');
    await dialog.getByLabel('שם').fill('מחסן דרום');
    await dialog.getByRole('button', { name: 'שמור שם' }).click();
    await expect(tabs(page).getByRole('tab', { name: 'מחסן דרום' })).toBeVisible();

    await page.getByRole('button', { name: 'פעולות על מחסן דרום' }).click();
    await page.getByRole('menuitem', { name: 'מחק את המחסן' }).click();
    await app.dialog('למחוק את "מחסן דרום"?').getByRole('button', { name: 'מחק מחסן' }).click();
    await expect(tabs(page).getByRole('tab')).toHaveCount(1);
    await expect(panel(page).getByRole('button', { name: 'A-01', exact: true })).toBeVisible();
  });

  test('an item that lives in another warehouse: search offers to go there', async ({ app, page }) => {
    await app.goto('/warehouse');
    const first = await tabs(page).getByRole('tab').first().innerText();
    await addEmpty(page);
    await page.getByRole('combobox', { name: /איפה המוצר/ }).fill('bag-75');
    await page.getByRole('option').filter({ hasText: 'BAG-75x90-28-LD' }).click();
    const go = page.locator('.wh-stage').getByRole('button', { name: /— עבור$/ });
    await expect(go).toHaveText(`נמצא ב${first.trim()} — עבור`);
    await go.click();
    await expect(tabs(page).getByRole('tab').first()).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator('.wh-stage').getByRole('status')).toContainText('תא אחד');
  });
});
