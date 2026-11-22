import { expect, ID, test } from '../fixtures';

/* Below 768 px the sidebar is replaced by four bottom tabs and an "עוד" sheet (02 §3). */
test.describe('mobile navigation', () => {
  test('sidebar is hidden; bottom tabs are shown', async ({ app, page }) => {
    await app.goto('/today');
    await expect(app.sidebar()).toBeHidden();
    const tabs = page.getByRole('navigation', { name: 'ניווט', exact: true });
    await expect(tabs.getByRole('link')).toHaveText(['היום', 'מוצרים', 'קבלה']);
    await expect(tabs.getByRole('button', { name: 'עוד' })).toBeVisible();
  });

  const tabs: [string, RegExp][] = [
    ['מוצרים', /\/items$/],
    ['קבלה', /\/receipts\/new$/],
    ['היום', /\/today$/],
  ];
  for (const [label, url] of tabs) {
    test(`tab "${label}" navigates`, async ({ app, page }) => {
      await app.goto('/moves');
      await page.getByRole('navigation', { name: 'ניווט', exact: true }).getByRole('link', { name: label }).click();
      await expect(page).toHaveURL(url);
    });
  }

  test('"עוד" opens every screen; choosing one navigates and closes the sheet', async ({ app, page }) => {
    await app.goto('/today');
    await page.getByRole('button', { name: 'עוד' }).click();
    const sheet = app.dialog('עוד');
    await expect(sheet).toBeVisible();
    await expect(sheet.getByRole('link')).toHaveCount(10);
    await expect(sheet.getByRole('link', { name: /מוצרים/ })).toContainText('2');
    await sheet.getByRole('link', { name: 'לקוחות' }).click();
    await expect(page).toHaveURL(/\/customers$/);
    await expect(sheet).toHaveCount(0);
  });

  test('the sheet closes with its X and with the backdrop', async ({ app, page }) => {
    await app.goto('/today');
    await page.getByRole('button', { name: 'עוד' }).click();
    const sheet = app.dialog('עוד');
    await sheet.getByRole('button', { name: 'סגור' }).last().click();
    await expect(sheet).toHaveCount(0);
    await page.getByRole('button', { name: 'עוד' }).click();
    await sheet.getByRole('button', { name: 'סגור' }).first().click({ position: { x: 20, y: 20 } });
    await expect(sheet).toHaveCount(0);
  });

  test('"חדש" keeps an accessible name when its label is hidden', async ({ app, page }) => {
    await app.goto('/today');
    await page.getByRole('button', { name: 'צור מסמך חדש' }).click();
    await page.getByRole('menuitem', { name: /משלוח ללקוח/ }).click();
    await expect(page).toHaveURL(/\/shipments\/new$/);
  });

  test('document lines render as cards and the editor still posts', async ({ app, api, page }) => {
    await app.goto(`/receipts/new?items=${ID.bag7590}`);
    await page.getByRole('combobox', { name: /^ספק/ }).selectOption(ID.alfa);
    await page.getByLabel('כמות בשורה 1').fill('2');
    await page.getByRole('button', { name: 'רשום קבלה' }).click();
    await app.dialog('רשום קבלה?').getByRole('button', { name: 'רשום קבלה: שורה אחת' }).click();
    await expect(app.toast(/קבלה RCT-000004 נרשמה/)).toBeVisible();
    expect(api.db.items.find((i) => i.id === ID.bag7590)!.on_hand).toBe(8000);
  });
});
