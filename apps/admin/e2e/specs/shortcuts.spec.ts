import { expect, test } from '../fixtures';

test.describe('keyboard shortcuts (G-6)', () => {
  test('"?" opens the shortcut sheet; Escape closes it', async ({ app, page }) => {
    await app.goto('/today');
    await page.keyboard.press('Shift+Slash');
    const sheet = app.dialog('קיצורי מקלדת');
    await expect(sheet).toBeVisible();
    for (const g of ['כללי', 'מעבר למסך', 'יצירה', 'ברשימות']) await expect(sheet.getByRole('region', { name: g })).toBeVisible();
    await expect(sheet.getByRole('region', { name: 'מעבר למסך' }).getByRole('listitem').filter({ hasText: 'מוצרים' })).toContainText('G');
    await page.keyboard.press('Escape');
    await expect(sheet).toHaveCount(0);
  });

  test('"?" is ignored while typing in a field', async ({ app, page }) => {
    await app.goto('/items');
    const filter = page.getByLabel('סינון מוצרים');
    await filter.click();
    await page.keyboard.type('?');
    await expect(filter).toHaveValue('?');
    await expect(app.dialog('קיצורי מקלדת')).toHaveCount(0);
  });

  const go: [string, RegExp, string][] = [
    ['t', /\/today$/, 'היום'],
    ['i', /\/items$/, 'מוצרים'],
    ['r', /\/receipts$/, 'קבלות'],
    ['s', /\/shipments$/, 'משלוחים'],
    ['a', /\/adjustments$/, 'התאמות'],
    ['m', /\/moves$/, 'תנועות מלאי'],
    ['c', /\/customers$/, 'לקוחות'],
    ['p', /\/suppliers$/, 'ספקים'],
    ['h', /\/settings$/, 'הגדרות'],
  ];
  for (const [key, url, title] of go) {
    test(`G then ${key.toUpperCase()} goes to ${title}`, async ({ app, page }) => {
      await app.goto(key === 't' ? '/moves' : '/today');
      await page.keyboard.press('g');
      await page.keyboard.press(key);
      await expect(page).toHaveURL(url);
      await expect(app.heading()).toHaveText(title);
    });
  }

  test('G then W opens the warehouse map', async ({ app, page }) => {
    await app.goto('/today');
    await page.keyboard.press('g');
    await page.keyboard.press('w');
    await expect(page).toHaveURL(/\/warehouse$/);
  });

  test('sequences need both keys in time, and G alone does nothing', async ({ app, page }) => {
    await app.goto('/today');
    await page.keyboard.press('g');
    await page.keyboard.press('x');
    await page.keyboard.press('i');
    await expect(page).toHaveURL(/\/today$/);
    await page.keyboard.press('g');
    await page.waitForTimeout(1300);
    await page.keyboard.press('i');
    await expect(page).toHaveURL(/\/today$/);
  });

  test('the sheet opens from the user menu too', async ({ app, page }) => {
    await app.goto('/today');
    await page.getByRole('button', { name: 'תפריט משתמש' }).click();
    await page.getByRole('menuitem', { name: /קיצורי מקלדת/ }).click();
    await expect(app.dialog('קיצורי מקלדת')).toBeVisible();
  });
});
