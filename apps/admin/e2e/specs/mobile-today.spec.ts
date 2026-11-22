import { expect, ID, test } from '../fixtures';

/* Today and the moves ledger on a phone (TDY-6, MOV-2). */
test.describe('mobile: Today', () => {
  test('the stock table becomes cards: name, available, days of cover (TDY-6)', async ({ app, page }) => {
    await app.goto('/today');
    const stock = page.getByRole('region', { name: 'מלאי: המוצרים שזזים הכי הרבה' });
    await expect(stock.locator('table')).toHaveCount(0);
    const cards = stock.getByTestId('stock-cards').getByRole('listitem');
    await expect(cards).toHaveCount(3);
    await expect(cards.nth(0)).toContainText('שקית אשפה 100×120 ס״מ');
    await expect(cards.nth(0)).toContainText('0 ימים');
    await expect(cards.nth(2)).toContainText('90 ימים');
    await expect(cards.nth(2)).toContainText('זמין');
    // Nothing scrolls sideways.
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBeLessThanOrEqual(1);
    await cards.nth(2).getByRole('link', { name: 'שקית אשפה 75×90 ס״מ' }).click();
    await expect(page).toHaveURL(new RegExp(`/items/${ID.bag7590}$`));
  });

  test('queue cards keep their ⋯ menu on a phone', async ({ app, page }) => {
    await app.goto('/today');
    const queue = page.getByRole('region', { name: 'דורש טיפול' });
    await queue.getByRole('listitem').first().getByRole('button', { name: 'אפשרויות לכרטיס' }).click();
    await page.getByRole('menuitem', { name: 'דחה למחר' }).click();
    await expect(queue.getByRole('listitem')).toHaveCount(3);
  });
});

test.describe('mobile: moves', () => {
  test('the filter bar sits on top and the grouped ledger scrolls inside its frame', async ({ app, page }) => {
    await app.goto('/moves');
    await expect(page.getByRole('searchbox', { name: 'חיפוש בתנועות' })).toBeVisible();
    await expect(page.getByRole('group', { name: 'סוג מסמך' })).toBeVisible();
    await expect(app.rows()).toHaveCount(6);
    const header = await page.locator('main header').first().boundingBox();
    expect(header!.height).toBeLessThanOrEqual(120);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBeLessThanOrEqual(1);
  });
});
