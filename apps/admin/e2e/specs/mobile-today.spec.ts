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

  for (const width of [360, 412]) {
    test(`top-bar search and attention rows fit at ${width}px (ADM-P1-10, ADM-P1-11)`, async ({ app, page }) => {
      await page.setViewportSize({ width, height: 800 });
      await app.goto('/today');
      const search = page.getByRole('button', { name: /^חיפוש מוצר/ });
      const box = await search.boundingBox();
      expect(box!.height).toBeGreaterThanOrEqual(44);
      // The short placeholder is shown whole: nothing clipped.
      const label = search.getByText(width < 400 ? 'חיפוש מוצר' : 'חיפוש מוצר או מק״ט', { exact: true });
      await expect(label).toBeVisible();
      expect(await label.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
      const queue = page.getByRole('region', { name: 'דורש טיפול' });
      // The queue has loaded (read too early, the loop below checks nothing).
      await expect(queue.getByRole('listitem')).toHaveCount(4);
      for (const row of await queue.getByRole('listitem').all()) {
        const primary = row.locator('[class*="min-[480px]:contents"] > *').first();
        const b = await primary.boundingBox();
        expect(b!.height).toBeGreaterThanOrEqual(44);
      }
    });
  }

  test('quick actions take the full width under the title, labels unclipped, the date on one line', async ({ app, page }) => {
    await app.goto('/today');
    const header = page.locator('main header').first();
    const actions = page.getByRole('navigation', { name: 'פעולות מהירות' });
    const h = (await header.boundingBox())!;
    const a = (await actions.boundingBox())!;
    // Under the header, not squeezed beside "היום".
    expect(a.y).toBeGreaterThanOrEqual(h.y + h.height - 1);
    const main = (await page.locator('main .page').first().boundingBox())!;
    expect(a.width).toBeGreaterThan(main.width * 0.85);
    for (const link of await actions.getByRole('link').all()) {
      const b = (await link.boundingBox())!;
      expect(b.height).toBeGreaterThanOrEqual(48);
      // The label has room on both sides (≥ 8 px), not touching the edges.
      const room = await link.evaluate((el) => {
        const r = document.createRange();
        r.selectNodeContents(el);
        const t = [...r.getClientRects()].reduce((w, x) => Math.max(w, x.width), 0);
        return el.getBoundingClientRect().width - t;
      });
      expect(room).toBeGreaterThanOrEqual(16);
    }
    const date = header.getByText(/^יום /);
    const oneLine = await date.evaluate((el) => el.getBoundingClientRect().height < 1.9 * parseFloat(getComputedStyle(el).fontSize));
    expect(oneLine).toBe(true);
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
