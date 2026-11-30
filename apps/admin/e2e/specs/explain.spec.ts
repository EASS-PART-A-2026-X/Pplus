import { expect, ID, test } from '../fixtures';

/* "Every number has a why": any stock figure opens the explain drawer (02 §5). */
test.describe('explain drawer', () => {
  test('shows the arithmetic, the unit breakdown and the moves behind a figure', async ({ app, page }) => {
    await app.goto(`/items/${ID.bag7590}`);
    await page.getByRole('button', { name: /^זמין: 30 קרטונים/ }).first().click();
    const drawer = app.dialog();
    await expect(drawer.getByRole('heading', { level: 2 })).toHaveText('שקית אשפה 75×90 ס״מ');
    const sums = drawer.getByRole('region', { name: 'החשבון' });
    await expect(sums).toContainText('במלאי');
    await expect(sums).toContainText('משוריין');
    await expect(sums).toContainText('זמין');
    await expect(sums).toContainText('במחסן ראשי');
    await expect(sums).toContainText('30 קרטונים במלאי = 300 גלילים = 7,500 יח׳');
    await expect(drawer).toContainText('אין שריונים פתוחים');
    const moves = drawer.getByRole('region', { name: /תנועות שהובילו ל-30 במלאי/ }).getByRole('listitem');
    await expect(moves).toHaveCount(3);
    await expect(moves.first()).toContainText('SHP-000002');
    await expect(moves.first()).toContainText('−4');
    await expect(moves.last()).toContainText('+40');
  });

  test('"E" on a focused figure opens it, Escape closes it', async ({ app, page }) => {
    await app.goto(`/items/${ID.bag7590}`);
    const fig = page.getByRole('button', { name: /^זמין: 30 קרטונים/ }).first();
    await fig.focus();
    await page.keyboard.press('e');
    await expect(app.dialog()).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(app.dialog()).toHaveCount(0);
  });

  test('the X button closes it', async ({ app, page }) => {
    await app.goto(`/items/${ID.bag7590}`);
    await page.getByRole('button', { name: /^זמין: 30 קרטונים/ }).first().click();
    await app.dialog().getByRole('button', { name: 'סגור' }).click();
    await expect(app.dialog()).toHaveCount(0);
  });

  test('"תקן יתרה" navigates to an adjustment for the item', async ({ app, page }) => {
    await app.goto('/items');
    await page.getByRole('button', { name: /^זמין: 50 גלילים/ }).click();
    await app.dialog().getByRole('button', { name: 'תקן יתרה' }).click();
    await expect(page).toHaveURL(new RegExp(`/adjustments/new\\?items=${ID.bag5060}$`));
  });

  test('"תקן יתרה" closes the drawer so the adjustment form is usable', async ({ app, page }) => {
    await app.goto('/items');
    await page.getByRole('button', { name: /^זמין: 50 גלילים/ }).click();
    await app.dialog().getByRole('button', { name: 'תקן יתרה' }).click();
    await expect(app.dialog()).toHaveCount(0, { timeout: 3_000 });
    await expect(page.getByRole('button', { name: /^מוצר: שקית אשפה 50×60/ })).toBeVisible();
  });

  test('"כל התנועות לפריט" opens the ledger filtered to the item', async ({ app, page }) => {
    await app.goto(`/items/${ID.bag7590}`);
    await page.getByRole('button', { name: /^זמין: 30 קרטונים/ }).first().click();
    await app.dialog().getByRole('link', { name: 'כל התנועות לפריט' }).click();
    await expect(page).toHaveURL(new RegExp(`/moves\\?item=${ID.bag7590}$`));
  });

  test('"כל התנועות לפריט" closes the drawer', async ({ app, page }) => {
    await app.goto(`/items/${ID.bag7590}`);
    await page.getByRole('button', { name: /^זמין: 30 קרטונים/ }).first().click();
    await app.dialog().getByRole('link', { name: 'כל התנועות לפריט' }).click();
    await expect(app.dialog()).toHaveCount(0, { timeout: 3_000 });
  });

  test('a move links to its document and closes the drawer', async ({ app, api, page }) => {
    await app.goto(`/items/${ID.bag7590}`);
    await page.getByRole('button', { name: /^זמין: 30 קרטונים/ }).first().click();
    await app.dialog().getByRole('link', { name: /משלוח SHP-000002/ }).click();
    const id = api.db.docs.find((d) => d.display_number === 'SHP-000002')!.id;
    await expect(page).toHaveURL(new RegExp(`/documents/${id}$`));
    await expect(app.dialog()).toHaveCount(0);
  });

  test('"הצג עוד" pages through long histories 25 at a time', async ({ app, api, page }) => {
    for (let i = 0; i < 30; i++) {
      const d = api.db.draft('adjustment', { reason: 'count_error', occurred_at: new Date(Date.now() - (i + 1) * 3_600_000).toISOString(), lines: [{ item_id: ID.vest2, qty: 1, uom_code: 'unit' }] });
      api.db.post(d, d.occurred_at);
    }
    await app.goto(`/items/${ID.vest2}`);
    await page.getByRole('button', { name: /^זמין: 1,030 יח׳/ }).first().click();
    const list = app.dialog().getByRole('region', { name: /תנועות שהובילו/ }).getByRole('listitem');
    await expect(list).toHaveCount(25);
    await app.dialog().getByRole('button', { name: 'הצג עוד 8 תנועות' }).click();
    await expect(list).toHaveCount(33);
  });
});
