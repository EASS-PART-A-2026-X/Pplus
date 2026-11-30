import { expect, ID, test, type App } from '../fixtures';

test.describe('404 page (NF-1)', () => {
  // The 404 page has no search box of its own: its "חיפוש" opens the shell's search (one search, not two).
  const search = async (app: App) => {
    await app.page.locator('main').getByRole('button', { name: 'חיפוש', exact: true }).click();
    const dlg = app.dialog('חיפוש ופעולות');
    await expect(dlg).toBeVisible();
    return dlg;
  };

  test('search on the 404 page finds items, documents, partners and screens', async ({ app, page }) => {
    await app.goto('/nope');
    await expect(app.heading()).toHaveText('הדף לא נמצא');
    const dlg = await search(app);
    const box = dlg.getByRole('combobox');
    await box.fill('75x90');
    await expect(dlg.getByRole('group', { name: 'מוצרים' }).getByRole('option')).toHaveCount(1);
    await box.fill('RCT-000002');
    await expect(dlg.getByRole('group', { name: 'מסמכים' }).getByRole('option')).toHaveCount(1);
    await box.fill('שיבא');
    await expect(dlg.getByRole('group', { name: 'לקוחות וספקים' })).toContainText('מרכז רפואי שיבא');
    await box.fill('ledger');
    const screens = dlg.getByRole('group', { name: 'פעולות ומסכים' }).getByRole('option');
    await expect(screens).toHaveCount(1);
    await expect(screens.first()).toContainText('תנועות מלאי');
    await screens.first().click();
    await expect(page).toHaveURL(/\/moves$/);
  });

  test('a mistyped screen address offers the screen it most likely meant', async ({ app, page }) => {
    await app.goto('/reciepts');
    await expect(app.heading()).toHaveText('הדף לא נמצא');
    await page.getByRole('link', { name: /התכוונת למסך קבלות/ }).click();
    await expect(page).toHaveURL(/\/receipts$/);
  });

  test('no match says so', async ({ app }) => {
    await app.goto('/nope');
    const dlg = await search(app);
    await dlg.getByRole('combobox').fill('zzzzqq');
    await expect(dlg).toContainText('לא נמצא דבר עבור „zzzzqq”');
  });

  test('recent pages are listed, named, and the dead address is not one of them', async ({ app, page }) => {
    await app.goto('/items');
    await page.goto(`/items/${ID.bag7590}`);
    await expect(app.heading()).toContainText('שקית אשפה 75×90');
    await page.goto('/moves');
    await expect(app.heading()).toHaveText('תנועות מלאי');
    await page.goto('/nope/nothing');
    const recent = page.getByRole('region', { name: 'עמודים אחרונים' }).getByRole('link');
    await expect(recent).toHaveText([/תנועות מלאי/, /שקית אשפה 75×90.*מוצר/, /מוצרים/]);
    expect(await page.evaluate(() => localStorage.getItem('pplus.recent.v1'))).not.toContain('/nope');
    await recent.nth(1).click();
    await expect(page).toHaveURL(new RegExp(`/items/${ID.bag7590}$`));
  });

  test('a dead link to a record names the record type and links to its list', async ({ app, page }) => {
    await app.goto(`/items/${ID.bag7590}/nothing`);
    await expect(app.heading()).toHaveText('המוצר לא נמצא');
    await expect(page.locator('main')).toContainText('המוצר נמחק או לא קיים');
    await page.getByRole('link', { name: 'לכל המוצרים' }).click();
    await expect(page).toHaveURL(/\/items$/);

    await app.goto('/customers/x/y');
    await expect(app.heading()).toHaveText('הלקוח לא נמצא');
    await expect(page.getByRole('link', { name: 'לכל הלקוחות' })).toBeVisible();
  });

  test('a record the API does not know (404) gets the same page, per record type', async ({ app, page }) => {
    const missing = '01890000-0000-7000-8000-00000000dead';
    const cases: [string, string, string][] = [
      [`/items/${missing}`, 'המוצר לא נמצא', 'לכל המוצרים'],
      [`/documents/${missing}`, 'המסמך לא נמצא', 'לרשימת הקבלות'],
      [`/customers/${missing}`, 'הלקוח לא נמצא', 'לכל הלקוחות'],
      [`/suppliers/${missing}`, 'הספק לא נמצא', 'לכל הספקים'],
    ];
    for (const [path, title, link] of cases) {
      await app.goto(path);
      await expect(app.heading(), path).toHaveText(title);
      await expect(page.getByRole('link', { name: link })).toBeVisible();
    }
  });
});
