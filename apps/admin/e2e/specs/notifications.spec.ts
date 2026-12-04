import { expect, ID, test } from '../fixtures';
import { daysAgo } from '../mock/db';

test.describe('notifications bell (G-10)', () => {
  test('counts what needs attention and lists it with a link to the fix', async ({ app, page }) => {
    await app.goto('/today');
    const bell = page.getByRole('button', { name: 'התראות · 2 פריטים דורשים תשומת לב' });
    await expect(bell).toBeVisible();
    await bell.click();
    const panel = app.dialog('התראות');
    const list = panel.getByRole('list', { name: 'רשימת התראות' }).getByRole('listitem');
    await expect(list).toHaveCount(2);
    // Out of stock first, then below the reorder point.
    await expect(list.nth(0)).toContainText('אזל מהמלאי');
    await expect(list.nth(1)).toContainText('מתחת לנקודת הזמנה');
    await expect(list.nth(1)).toContainText('שקית');
    await list.nth(1).getByRole('link', { name: 'צור קבלה' }).click();
    await expect(page).toHaveURL(new RegExp(`/receipts/new\\?items=${ID.bag5060}$`));
    await expect(panel).toHaveCount(0);
  });

  test('one button opens a single receipt draft for every low and out-of-stock item', async ({ app, page }) => {
    await app.goto('/today');
    await page.getByRole('button', { name: /^התראות/ }).click();
    await app.dialog('התראות').getByRole('link', { name: 'צור קבלה אחת ל־2 המוצרים החסרים' }).click();
    await expect(page).toHaveURL(new RegExp(`/receipts/new\\?items=${ID.bag100},${ID.bag5060}$`));
    await expect(app.dialog('התראות')).toHaveCount(0);
  });

  test('opening the panel marks everything seen; the count survives a reload as seen', async ({ app, page }) => {
    await app.goto('/today');
    await page.getByRole('button', { name: 'התראות · 2 פריטים דורשים תשומת לב' }).click();
    await expect(app.dialog('התראות').getByLabel('חדש')).toHaveCount(2);
    await page.keyboard.press('Escape');
    await expect(page.getByRole('button', { name: 'התראות', exact: true })).toBeVisible();
    await page.reload();
    await expect(page.getByRole('button', { name: 'התראות', exact: true })).toBeVisible();
  });

  test('the item title links to the item', async ({ app, page }) => {
    await app.goto('/today');
    await page.getByRole('button', { name: /^התראות/ }).click();
    await app.dialog('התראות').getByRole('listitem').filter({ hasText: 'אזל' }).getByRole('link').first().click();
    await expect(page).toHaveURL(new RegExp(`/items/${ID.bag100}$`));
  });

  test('a draft open more than a day and a balance check with drift are listed', async ({ app, api, page }) => {
    api.db.draft('receipt', { partner: ID.alfa, occurred_at: daysAgo(3), lines: [{ item_id: ID.vest1, qty: 5, uom_code: 'unit' }] });
    api.db.checks.push({ id: 'chk-1', run_at: new Date().toISOString(), drift_count: 2, drift: [], triggered_by: 'manual' });
    await app.goto('/today');
    await page.getByRole('button', { name: 'התראות · 4 פריטים דורשים תשומת לב' }).click();
    const list = app.dialog('התראות').getByRole('listitem');
    await expect(list).toHaveCount(4);
    await expect(list.nth(0)).toContainText('בדיקת היתרות מצאה פער');
    await expect(list.nth(0)).toContainText('2 יתרות');
    const draft = list.filter({ hasText: 'טיוטת קבלה' });
    await expect(draft).toContainText('אלפא פלסט');
    await expect(draft).toContainText('פתוחה 3 ימים');
    // Today's two drafts are not old enough to nag about.
    await expect(list.filter({ hasText: 'טיוטת' })).toHaveCount(1);
    await list.nth(0).getByRole('link').click();
    await expect(page).toHaveURL(/\/settings\/ledger$/);
  });

  test('nothing to report: an all-clear message and no count', async ({ app, api, page }) => {
    for (const it of api.db.items) it.reorder_point = '0';
    await app.goto('/today');
    await page.getByRole('button', { name: 'התראות', exact: true }).click();
    await expect(app.dialog('התראות')).toContainText('הכול מטופל');
  });
});
