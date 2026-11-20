import { expect, ID, problem, test } from '../fixtures';

test.describe('Today', () => {
  test('header shows the weekday and date', async ({ app, page }) => {
    await app.goto('/today');
    const today = new Intl.DateTimeFormat('he-IL', { timeZone: 'Asia/Jerusalem', weekday: 'long' }).format(new Date());
    await expect(page.locator('main header')).toContainText(today);
  });

  test.describe('queue', () => {
    test('lists out-of-stock, open drafts and low items in that order', async ({ app, page }) => {
      await app.goto('/today');
      const queue = page.getByRole('region', { name: 'דורש טיפול' });
      const rows = queue.getByRole('listitem');
      await expect(rows).toHaveCount(4);
      await expect(rows.nth(0)).toContainText('מוצר אחד אזל מהמלאי');
      await expect(rows.nth(0)).toContainText('שקית אשפה 100×120 ס״מ');
      await expect(rows.nth(1)).toContainText('טיוטת משלוח לעיריית חולון ממתינה לרישום');
      await expect(rows.nth(2)).toContainText('טיוטת קבלה מפלסטופק ממתינה לרישום');
      await expect(rows.nth(2)).toContainText('שורה אחת');
      await expect(rows.nth(2)).toContainText('DN-4471');
      await expect(rows.nth(3)).toContainText('מוצר אחד מתחת לנקודת הזמנה');
      await expect(queue).toContainText('מסודר לפי דחיפות');
    });

    test('"רשום קבלה" opens a receipt prefilled with the out-of-stock items', async ({ app, page }) => {
      await app.goto('/today');
      await page.getByRole('button', { name: 'רשום קבלה' }).click();
      await expect(page).toHaveURL(new RegExp(`/receipts/new\\?items=${ID.bag100}$`));
      await expect(page.getByRole('button', { name: /^מוצר: שקית אשפה 100×120/ })).toBeVisible();
    });

    test('"בדוק ורשום" opens the draft', async ({ app, api, page }) => {
      await app.goto('/today');
      const draft = api.db.docs.find((d) => d.kind === 'receipt' && d.status === 'draft')!;
      await page.getByRole('listitem').filter({ hasText: 'טיוטת קבלה' }).getByRole('button', { name: 'בדוק ורשום' }).click();
      await expect(page).toHaveURL(new RegExp(`/documents/${draft.id}$`));
      await expect(app.heading()).toContainText('טיוטת קבלה');
    });

    test('"פתח רשימה" opens the items list filtered to low stock', async ({ app, page }) => {
      await app.goto('/today');
      await page.getByRole('button', { name: 'פתח רשימה' }).click();
      await expect(page).toHaveURL(/\/items\?filter=low$/);
      await expect(page.getByRole('button', { name: /מתחת לנקודת הזמנה/ })).toHaveAttribute('aria-pressed', 'true');
    });

    test('item names in the queue link to the item', async ({ app, page }) => {
      await app.goto('/today');
      await page.getByRole('region', { name: 'דורש טיפול' }).getByRole('link', { name: 'שקית אשפה 50×60 ס״מ' }).click();
      await expect(page).toHaveURL(new RegExp(`/items/${ID.bag5060}$`));
    });

    test('plural titles and "ועוד N" when more than three items', async ({ app, api, page }) => {
      for (const it of api.db.items.filter((i) => i.id.startsWith('item-vest'))) it.on_hand = 0;
      await app.goto('/today');
      const first = page.getByRole('region', { name: 'דורש טיפול' }).getByRole('listitem').first();
      await expect(first).toContainText('10 מוצרים אזלו מהמלאי');
      await expect(first).toContainText('ועוד 7');
    });

    test('empty queue says everything is handled', async ({ app, api, page }) => {
      api.db.docs = api.db.docs.filter((d) => d.status !== 'draft');
      for (const it of api.db.items) it.reorder_point = '0';
      api.db.items.find((i) => i.id === ID.bag100)!.on_hand = 10;
      await app.goto('/today');
      await expect(page.getByRole('region', { name: 'דורש טיפול' })).toContainText('הכול מטופל');
    });

    test('a failed load shows the error and "נסה שוב" recovers', async ({ app, api, page }) => {
      // Queries retry 5xx twice before surfacing the error.
      api.failNext({
        method: 'GET',
        path: '/items',
        status: 500,
        times: 3,
        when: (c) => !c.query.below_reorder_point, // the catalog query, not the nav badge
        body: problem(500, 'server.error', 'השרת לא זמין כרגע'),
      });
      await app.goto('/today');
      const queue = page.getByRole('region', { name: 'דורש טיפול' });
      await expect(queue.getByRole('alert')).toContainText('השרת לא זמין כרגע', { timeout: 15_000 });
      await queue.getByRole('button', { name: 'נסה שוב' }).click();
      await expect(queue.getByRole('listitem')).toHaveCount(4);
    });
  });

  test.describe('stock table', () => {
    test('shows the ten top movers with days of cover', async ({ app, page }) => {
      await app.goto('/today');
      const stock = page.getByRole('region', { name: 'מלאי: המוצרים שזזים הכי הרבה' });
      const rows = stock.locator('tbody tr');
      await expect(rows).toHaveCount(10);
      // Sorted by days of cover, shortest first: out (0) → 60 → 90 → no shipments.
      await expect(rows.nth(0)).toContainText('שקית אשפה 100×120 ס״מ');
      await expect(rows.nth(0)).toContainText('0 ימים');
      await expect(rows.nth(1)).toContainText('שקית אשפה 50×60 ס״מ');
      await expect(rows.nth(1)).toContainText('60 ימים');
      await expect(rows.nth(2)).toContainText('שקית אשפה 75×90 ס״מ');
      await expect(rows.nth(2)).toContainText('90 ימים');
      await expect(rows.nth(3)).toContainText('אין יציאות');
    });

    test('"הצג את כל" toggles between 10 and all active items', async ({ app, page }) => {
      await app.goto('/today');
      const stock = page.getByRole('region', { name: 'מלאי: המוצרים שזזים הכי הרבה' });
      await stock.getByRole('button', { name: 'הצג את כל 12 המוצרים' }).click();
      await expect(stock.locator('tbody tr')).toHaveCount(12);
      await stock.getByRole('button', { name: 'הצג רק את 10 הפעילים' }).click();
      await expect(stock.locator('tbody tr')).toHaveCount(10);
    });

    test('row click and item link open the item', async ({ app, page }) => {
      await app.goto('/today');
      const stock = page.getByRole('region', { name: 'מלאי: המוצרים שזזים הכי הרבה' });
      // Click a plain cell (days of cover), not the link or a quantity button.
      await stock.locator('tbody tr').nth(2).getByText('90 ימים').click();
      await expect(page).toHaveURL(new RegExp(`/items/${ID.bag7590}$`));
      await page.goBack();
      await stock.getByRole('link', { name: 'שקית אשפה 50×60 ס״מ' }).click();
      await expect(page).toHaveURL(new RegExp(`/items/${ID.bag5060}$`));
    });

    test('a quantity opens the explain drawer instead of the row', async ({ app, page }) => {
      await app.goto('/today');
      await page.getByRole('button', { name: /^זמין: 30 קרטונים/ }).click();
      await expect(app.dialog()).toBeVisible();
      await expect(page).toHaveURL(/\/today$/);
    });

    test('"לכל המוצרים" opens the catalog', async ({ app, page }) => {
      await app.goto('/today');
      await page.getByRole('link', { name: 'לכל המוצרים' }).click();
      await expect(page).toHaveURL(/\/items$/);
    });
  });

  test.describe('pulse and feed', () => {
    const pulse: [string, string, RegExp][] = [
      ['משלוחים', '2', /\/shipments$/],
      ['קבלות', '3', /\/receipts$/],
      ['התאמות', '1', /\/adjustments$/],
    ];
    for (const [label, total, url] of pulse) {
      test(`pulse "${label}" shows ${total} and opens the list`, async ({ app, page }) => {
        await app.goto('/today');
        const region = page.getByRole('region', { name: '30 הימים האחרונים' });
        const link = region.getByRole('link', { name: new RegExp(label) });
        await expect(link).toContainText(total);
        await link.click();
        await expect(page).toHaveURL(url);
      });
    }

    test('feed lists recent postings newest first and opens them', async ({ app, api, page }) => {
      await app.goto('/today');
      const feed = page.getByRole('region', { name: 'נרשם לאחרונה' });
      const items = feed.getByRole('listitem');
      await expect(items).toHaveCount(6);
      await expect(items.first()).toContainText('RCT-000003');
      await expect(items.first()).toContainText('אלפא פלסט');
      await items.first().getByRole('link').click();
      const id = api.db.docs.find((d) => d.display_number === 'RCT-000003')!.id;
      await expect(page).toHaveURL(new RegExp(`/documents/${id}$`));
    });

    test('"כל התנועות" opens the ledger', async ({ app, page }) => {
      await app.goto('/today');
      await page.getByRole('link', { name: 'כל התנועות' }).click();
      await expect(page).toHaveURL(/\/moves$/);
    });

    test('empty feed says nothing was posted yet', async ({ app, api, page }) => {
      api.db.docs = api.db.docs.filter((d) => d.status !== 'posted');
      await app.goto('/today');
      await expect(page.getByRole('region', { name: 'נרשם לאחרונה' })).toContainText('עוד לא נרשם אף מסמך.');
    });
  });
});
