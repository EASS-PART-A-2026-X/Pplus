import { expect, ID, problem, test } from '../fixtures';

const isoDay = (daysAgo: number) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem' }).format(new Date(Date.now() - daysAgo * 86_400_000));

test.describe('Today', () => {
  test('header shows the weekday and date', async ({ app, page }) => {
    await app.goto('/today');
    const today = new Intl.DateTimeFormat('he-IL', { timeZone: 'Asia/Jerusalem', weekday: 'long' }).format(new Date());
    await expect(page.locator('main header')).toContainText(today);
  });

  test('new documents start from the header menu only: no duplicate quick buttons', async ({ app, page }) => {
    await app.goto('/today');
    await expect(page.getByRole('navigation', { name: 'פעולות מהירות' })).toHaveCount(0);
    await page.getByRole('button', { name: /חדש/ }).click();
    await page.getByRole('menuitem', { name: /משלוח ללקוח/ }).click();
    await expect(page).toHaveURL(/\/shipments\/new$/);
  });

  test('the 30-day calendar has a legend', async ({ app, page }) => {
    await app.goto('/today');
    const legend = page.getByTestId('pulse-legend');
    await expect(legend).toContainText('קבלה');
    await expect(legend).toContainText('יום עם פעילות');
  });

  test('on a wide screen the side column fills the space beside the queue and the table', async ({ app, page }) => {
    await page.setViewportSize({ width: 1600, height: 1000 });
    await app.goto('/today');
    const queue = (await page.getByRole('region', { name: 'דורש טיפול' }).boundingBox())!;
    const pulse = (await page.getByRole('region', { name: /הימים האחרונים/ }).boundingBox())!;
    // Pulse sits beside the queue (same top), not in a third column of its own.
    expect(Math.abs(pulse.y - queue.y)).toBeLessThan(40);
    expect(Math.abs(pulse.x - queue.x)).toBeGreaterThan(300);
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
      const tally = queue.getByTestId('queue-tally');
      await expect(tally).toContainText('1 אזלו');
      await expect(tally).toContainText('1 נמוכים');
      await expect(tally).toContainText('2 טיוטות');
    });

    test('"רשום קבלה" opens a receipt prefilled with the out-of-stock items', async ({ app, page }) => {
      await app.goto('/today');
      const card = page.getByRole('listitem').filter({ hasText: 'מוצר אחד אזל מהמלאי' });
      await card.getByRole('button', { name: 'רשום קבלה' }).click();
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

    test('the low-stock card drafts a receipt for its items', async ({ app, page }) => {
      await app.goto('/today');
      const card = page.getByRole('listitem').filter({ hasText: 'מוצר אחד מתחת לנקודת הזמנה' });
      await card.getByRole('button', { name: 'רשום קבלה' }).click();
      await expect(page).toHaveURL(new RegExp(`/receipts/new\\?items=${ID.bag5060}$`));
      await expect(page.getByRole('button', { name: /^מוצר: שקית אשפה 50×60/ })).toBeVisible();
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
      // In stock for well over a week at its 30-day pace (200 shipped), so not "runs out within a week" either.
      api.db.items.find((i) => i.id === ID.bag100)!.on_hand = 1000;
      await app.goto('/today');
      // The runway card needs the moves history: wait for it (the top movers table) before reading the queue.
      await expect(page.getByRole('region', { name: 'מלאי: המוצרים שזזים הכי הרבה' }).locator('tbody tr')).toHaveCount(3);
      await expect(page.getByRole('region', { name: 'דורש טיפול' })).toContainText('הכול מטופל');
      await expect(page.getByRole('region', { name: 'דורש טיפול' }).getByRole('listitem')).toHaveCount(0);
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
    test('shows only items that shipped, with days of cover (TDY-1)', async ({ app, page }) => {
      await app.goto('/today');
      const stock = page.getByRole('region', { name: 'מלאי: המוצרים שזזים הכי הרבה' });
      const rows = stock.locator('tbody tr');
      // Only three items shipped in the window; items with no outflow are not "top movers".
      await expect(rows).toHaveCount(3);
      await expect(stock).not.toContainText('אין יציאות');
      await expect(stock.getByTestId('few-movers')).toHaveCount(0);
      // Sorted by days of cover, shortest first: out (0) → 60 → 90.
      await expect(rows.nth(0)).toContainText('שקית אשפה 100×120 ס״מ');
      await expect(rows.nth(0)).toContainText('0 ימים');
      await expect(rows.nth(1)).toContainText('שקית אשפה 50×60 ס״מ');
      await expect(rows.nth(1)).toContainText('60 ימים');
      await expect(rows.nth(2)).toContainText('שקית אשפה 75×90 ס״מ');
      await expect(rows.nth(2)).toContainText('90 ימים');
    });

    test('fewer than three movers says there is not enough to rank (TDY-1)', async ({ app, api, page }) => {
      api.db.moves = api.db.moves.filter((m) => m.document_kind !== 'shipment' || m.item_id === ID.bag7590);
      await app.goto('/today');
      const stock = page.getByRole('region', { name: 'מלאי: המוצרים שזזים הכי הרבה' });
      await expect(stock.locator('tbody tr')).toHaveCount(1);
      const note = stock.getByTestId('few-movers');
      await expect(note).toContainText('עוד אין מספיק תנועות כדי לדרג');
      await note.getByRole('link', { name: 'כל המוצרים' }).click();
      await expect(page).toHaveURL(/\/items$/);
    });

    test('"הצג את כל" toggles between the movers and all active items', async ({ app, page }) => {
      await app.goto('/today');
      const stock = page.getByRole('region', { name: 'מלאי: המוצרים שזזים הכי הרבה' });
      await stock.getByRole('button', { name: 'הצג את כל 12 המוצרים' }).click();
      await expect(stock.locator('tbody tr')).toHaveCount(12);
      await expect(stock).toContainText('אין יציאות');
      await stock.getByRole('button', { name: 'הצג רק את המוצרים שזזו' }).click();
      await expect(stock.locator('tbody tr')).toHaveCount(3);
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
    const pulse: [string, string, string][] = [
      ['משלוחים', '2', 'shipment'],
      ['קבלות', '3', 'receipt'],
      ['התאמות', '1', 'adjustment'],
    ];
    for (const [label, total, kind] of pulse) {
      test(`pulse "${label}" shows ${total} and opens the ledger for the 30 days (TDY-4)`, async ({ app, page }) => {
        await app.goto('/today');
        const region = page.getByRole('region', { name: '30 הימים האחרונים' });
        const link = region.getByRole('link', { name: new RegExp(`^${label}:`) });
        await expect(link).toContainText(total);
        // Nothing in the 30 days before: the comparison says "new".
        await expect(link).toContainText('חדש');
        await link.click();
        await expect(page).toHaveURL(new RegExp(`/moves\\?kind=${kind}&from=${isoDay(29)}&to=${isoDay(0)}$`));
        await expect(page.getByRole('group', { name: 'סוג מסמך' }).getByRole('button', { name: label })).toHaveAttribute('aria-pressed', 'true');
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

test.describe('Today: closing the loop (TDY-2…5)', () => {
  test('the stock explanation sits behind (i), with no standing legend (TDY-2)', async ({ app, page }) => {
    await app.goto('/today');
    const stock = page.getByRole('region', { name: 'מלאי: המוצרים שזזים הכי הרבה' });
    await expect(stock).not.toContainText('מחושב מקצב המשלוחים');
    await expect(stock.getByTestId('stock-legend')).toHaveCount(0);
    await stock.getByRole('button', { name: 'איך לקרוא את הטבלה' }).click();
    await expect(page.getByRole('dialog')).toContainText('מחושב מקצב המשלוחים ב־30 הימים האחרונים');
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
  });

  test('"דחה למחר" hides a card until tomorrow, survives reload, and can be undone', async ({ app, page }) => {
    await app.goto('/today');
    const queue = page.getByRole('region', { name: 'דורש טיפול' });
    const card = queue.getByRole('listitem').filter({ hasText: 'טיוטת קבלה' });
    await card.getByRole('button', { name: 'אפשרויות לכרטיס' }).click();
    await page.getByRole('menuitem', { name: 'דחה למחר' }).click();
    await expect(queue.getByRole('listitem')).toHaveCount(3);
    await expect(app.toast('הכרטיס נדחה למחר')).toBeVisible();
    await app.toast('הכרטיס נדחה למחר').getByRole('button', { name: 'בטל' }).click();
    await expect(queue.getByRole('listitem')).toHaveCount(4);

    await card.getByRole('button', { name: 'אפשרויות לכרטיס' }).click();
    await page.getByRole('menuitem', { name: 'דחה למחר' }).click();
    await expect(queue.getByRole('listitem')).toHaveCount(3);
    await page.reload();
    await expect(queue.getByRole('listitem')).toHaveCount(3);
    const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('pplus.today.hidden.v1') ?? '{}'));
    const until = Object.values(stored)[0] as number;
    expect(until).toBeGreaterThan(Date.now());
    expect(until).toBeLessThanOrEqual(Date.now() + 86_400_000);
    await queue.getByRole('button', { name: 'הצג כרטיס מוסתר אחד' }).click();
    await expect(queue.getByRole('listitem')).toHaveCount(4);
  });

  test('"התעלם" on every card leaves the positive empty state with yesterday\'s summary (TDY-3)', async ({ app, page }) => {
    await app.goto('/today');
    const queue = page.getByRole('region', { name: 'דורש טיפול' });
    for (let i = 4; i > 0; i--) {
      await queue.getByRole('listitem').first().getByRole('button', { name: 'אפשרויות לכרטיס' }).click();
      await page.getByRole('menuitem', { name: 'התעלם' }).click();
      await expect(queue.getByRole('listitem')).toHaveCount(i - 1);
    }
    const clear = queue.getByTestId('queue-clear');
    await expect(clear).toContainText('הכול מטופל ✓');
    // RCT-000003 (the reversal) was dated yesterday.
    await expect(clear).toContainText('אתמול נרשמו קבלה אחת.');
    await expect(queue.getByRole('button', { name: 'הצג 4 כרטיסים מוסתרים' })).toBeVisible();
  });

  test('an ignored list comes back when another item runs out', async ({ app, api, page }) => {
    await app.goto('/today');
    const queue = page.getByRole('region', { name: 'דורש טיפול' });
    await queue.getByRole('listitem').first().getByRole('button', { name: 'אפשרויות לכרטיס' }).click();
    await page.getByRole('menuitem', { name: 'התעלם' }).click();
    await expect(queue).not.toContainText('אזל');
    api.db.items.find((i) => i.id === ID.vest1)!.on_hand = 0;
    await page.reload();
    await expect(queue.getByRole('listitem').first()).toContainText('2 מוצרים אזלו מהמלאי');
  });

  test('several out of stock: up to three named and one receipt draft for all of them', async ({ app, api, page }) => {
    for (const id of [ID.vest1, ID.vest2]) api.db.items.find((i) => i.id === id)!.on_hand = 0;
    await app.goto('/today');
    const first = page.getByRole('region', { name: 'דורש טיפול' }).getByRole('listitem').first();
    await expect(first).toContainText('3 מוצרים אזלו מהמלאי');
    await expect(first.getByRole('link')).toHaveCount(3);
    await first.getByRole('button', { name: 'צור טיוטת קבלה לכולם' }).click();
    await expect(page).toHaveURL(/\/receipts\/new\?/);
    const ids = (new URL(page.url()).searchParams.get('items') ?? '').split(',').sort();
    expect(ids).toEqual([ID.bag100, ID.vest1, ID.vest2].sort());
    // End to end: the editor opens with one line per item.
    await expect(app.heading()).toHaveText('קבלת סחורה חדשה');
    await expect(app.rows()).toHaveCount(3);
    await expect(page.locator('main')).toContainText('שקית גופיה מספר 1');
  });

  test('pulse compares with the 30 days before (TDY-4)', async ({ app, api, page }) => {
    const d = api.db.draft('shipment', { partner: ID.holon, occurred_at: new Date(Date.now() - 40 * 86_400_000).toISOString(), lines: [{ item_id: ID.vest1, qty: 1, uom_code: 'unit' }] });
    api.db.post(d, d.occurred_at);
    await app.goto('/today');
    const link = page.getByRole('region', { name: '30 הימים האחרונים' }).getByRole('link', { name: /^משלוחים:/ });
    await expect(link).toContainText('2');
    await expect(link).toContainText('▲100%');
  });

  test('the pulse states its comparison once and a keyboard reader can walk the calendar (ADM-P2-2)', async ({ app, page }) => {
    await app.goto('/today');
    const region = page.getByRole('region', { name: '30 הימים האחרונים' });
    await expect(region.getByTestId('pulse-vs')).toHaveText('השינוי לעומת 30 הימים שלפניהם');
    await expect(region.getByRole('link', { name: /^קבלות: 3 ב־30 הימים האחרונים/ })).toBeVisible();
    const cal = region.getByRole('group', { name: 'פעילות לפי יום' });
    await expect(cal.getByRole('link')).toHaveCount(30);
    // One tab stop: today. Right arrow is the day before (the calendar reads right to left).
    const today = cal.locator(`a[data-day="${isoDay(0)}"]`);
    await expect(today).toHaveAttribute('tabindex', '0');
    await today.focus();
    await page.keyboard.press('ArrowRight');
    await expect(cal.locator(`a[data-day="${isoDay(1)}"]`)).toBeFocused();
    const tip = region.getByRole('tooltip');
    await expect(tip).toContainText('קבלה אחת');
    await expect(tip).toContainText('RCT-000003');
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(new RegExp(`/moves\\?from=${isoDay(1)}&to=${isoDay(1)}$`));
  });

  test('each day has a tooltip and opens that day in the ledger (TDY-4)', async ({ app, page }) => {
    await app.goto('/today');
    const region = page.getByRole('region', { name: '30 הימים האחרונים' });
    const day = region.getByRole('group', { name: 'פעילות לפי יום' }).locator(`a[data-day="${isoDay(1)}"]`);
    await expect(day).toHaveAttribute('data-count', '1');
    await day.hover();
    const tip = region.getByRole('tooltip');
    await expect(tip).toContainText('קבלה אחת');
    await expect(tip).toContainText('RCT-000003');
    await day.click();
    await expect(page).toHaveURL(new RegExp(`/moves\\?from=${isoDay(1)}&to=${isoDay(1)}$`));
    await expect(app.rows()).toHaveCount(1);
    await expect(app.rows().first()).toContainText('RCT-000003');
  });

  test('a new business: the stock and the pulse explain what will appear (TDY-1, TDY-4)', async ({ app, api, page }) => {
    api.db.moves = [];
    api.db.docs = [];
    await app.goto('/today');
    const stock = page.getByRole('region', { name: 'מלאי: המוצרים שזזים הכי הרבה' });
    await expect(stock.getByTestId('no-movers')).toContainText('לא יצאו משלוחים ב־30 הימים האחרונים');
    await expect(stock.locator('table')).toHaveCount(0);
    const pulse = page.getByRole('region', { name: '30 הימים האחרונים' });
    await expect(pulse.getByTestId('pulse-vs')).toContainText('עוד לא נרשמו מסמכים בתקופה');
    await stock.getByRole('button', { name: 'הצג את כל 12 המוצרים' }).click();
    await expect(stock.locator('tbody tr')).toHaveCount(12);
  });

  test('"מאז שהיית כאן" summarises what changed since then (TDY-5)', async ({ app, page }) => {
    // The first open only records the visit.
    await app.goto('/today');
    await expect(page.getByTestId('since-strip')).toHaveCount(0);
    // A visit four days ago: SHP-2 (3 days), RCT-2 (2 days) and RCT-3 (1 day) came after it.
    await page.evaluate((seen) => localStorage.setItem('pplus.today.visit.v1', JSON.stringify({ since: null, seen })), Date.now() - 4 * 86_400_000);
    await page.reload();
    const line = page.getByTestId('since-strip');
    await expect(line).toContainText('מאז שהיית כאן');
    await expect(line).toContainText('2 קבלות, משלוח אחד');
    // A reload a moment later is the same visit: the baseline stays.
    await page.reload();
    await expect(page.getByTestId('since-strip')).toContainText('2 קבלות, משלוח אחד');
  });
});
