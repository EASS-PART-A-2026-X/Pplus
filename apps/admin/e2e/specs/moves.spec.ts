import { expect, ID, test } from '../fixtures';

const isoDay = (daysAgo: number) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem' }).format(new Date(Date.now() - daysAgo * 86_400_000));

test.describe('moves ledger', () => {
  test('lists every move newest first with route, reason and document', async ({ app, page }) => {
    await app.goto('/moves');
    await expect(app.heading()).toHaveText('תנועות מלאי');
    await expect(app.rows()).toHaveCount(19);
    await expect(page.locator('main')).toContainText('19 תנועות מוצגות');
    await expect(app.rows().first()).toContainText('RCT-000003');
    const fromSupplier = app.rows().filter({ hasText: 'RCT-000001' }).first();
    await expect(fromSupplier).toContainText('פלסטופק ← מחסן ראשי');
    const adj = app.rows().filter({ hasText: 'ADJ-000001' });
    await expect(adj).toContainText('פחת או נזק');
    await expect(adj).toContainText('מחסן ראשי ← התאמות מלאי');
  });

  test('reversal pairs are linked both ways and the undone move is struck through', async ({ app, api, page }) => {
    await app.goto('/moves');
    const reversal = app.rows().first(); // RCT-000003, the newest move
    await expect(reversal).toContainText('RCT-000003');
    await expect(reversal).toContainText('מבטל תנועה קודמת');
    const undone = app.rows().filter({ hasText: 'RCT-000002' });
    await expect(undone.locator('td.line-through')).toHaveCount(1);
    await undone.getByRole('link', { name: 'בוטל ב-RCT-000003' }).click();
    const id = api.db.docs.find((d) => d.display_number === 'RCT-000003')!.id;
    await expect(page).toHaveURL(new RegExp(`/documents/${id}$`));
  });

  test('item and document links', async ({ app, api, page }) => {
    await app.goto('/moves');
    const row = app.rows().filter({ hasText: 'SHP-000002' });
    await row.getByRole('link', { name: 'שקית אשפה 75×90 ס״מ' }).click();
    await expect(page).toHaveURL(new RegExp(`/items/${ID.bag7590}$`));
    await page.goBack();
    await app.rows().filter({ hasText: 'SHP-000002' }).getByRole('link', { name: /משלוח SHP-000002/ }).click();
    const id = api.db.docs.find((d) => d.display_number === 'SHP-000002')!.id;
    await expect(page).toHaveURL(new RegExp(`/documents/${id}$`));
  });

  const kinds: [string, string, number][] = [
    ['קבלות', 'receipt', 14],
    ['משלוחים', 'shipment', 4],
    ['התאמות', 'adjustment', 1],
  ];
  for (const [label, kind, n] of kinds) {
    test(`kind chip "${label}"`, async ({ app, page }) => {
      await app.goto('/moves');
      const group = page.getByRole('group', { name: 'סוג מסמך' });
      await group.getByRole('button', { name: label }).click();
      await expect(page).toHaveURL(new RegExp(`kind=${kind}`));
      await expect(group.getByRole('button', { name: label })).toHaveAttribute('aria-pressed', 'true');
      await expect(app.rows()).toHaveCount(n);
      await group.getByRole('button', { name: 'כל הסוגים' }).click();
      await expect(page).toHaveURL(/\/moves$/);
      await expect(app.rows()).toHaveCount(19);
    });
  }

  test('item filter: picker, totals rail, clear', async ({ app, page }) => {
    await app.goto('/moves');
    await app.pickItem(page.getByRole('button', { name: 'בחר מוצר' }), '75x90', 'BAG-75x90');
    await expect(page).toHaveURL(new RegExp(`item=${ID.bag7590}`));
    await expect(app.rows()).toHaveCount(3);
    const totals = page.getByText('בתנועות שבתצוגה').locator('xpath=..');
    await expect(totals).toContainText('נכנס40 קר׳');
    await expect(totals).toContainText('יצא10 קר׳');
    await expect(totals).toContainText('נטו+30');
    await page.getByRole('button', { name: 'נקה מוצר' }).click();
    await expect(page).toHaveURL(/\/moves$/);
    await expect(app.rows()).toHaveCount(19);
  });

  test('date range filters by Israel calendar day', async ({ app, page }) => {
    await app.goto('/moves');
    await page.getByLabel('מתאריך').fill(isoDay(4));
    await expect(page).toHaveURL(/from=/);
    await expect(app.rows()).toHaveCount(3);
    await page.getByLabel('עד תאריך').fill(isoDay(2));
    await expect(page).toHaveURL(/to=/);
    await expect(app.rows()).toHaveCount(2);
  });

  test('"נקה סינון" clears every filter', async ({ app, page }) => {
    await app.goto(`/moves?kind=shipment&item=${ID.bag7590}&from=${isoDay(4)}`);
    await expect(app.rows()).toHaveCount(1);
    await page.getByRole('button', { name: 'נקה סינון' }).click();
    await expect(page).toHaveURL(/\/moves$/);
    await expect(app.rows()).toHaveCount(19);
    await expect(page.getByRole('button', { name: 'נקה סינון' })).toHaveCount(0);
  });

  test('document filter shows its chip and can be removed', async ({ app, api, page }) => {
    const id = api.db.docs.find((d) => d.display_number === 'SHP-000001')!.id;
    await app.goto(`/moves?document=${id}`);
    await expect(page.getByText('מסנן לפי מסמך אחד')).toBeVisible();
    await expect(app.rows()).toHaveCount(3);
    await page.getByRole('button', { name: 'הסר סינון מסמך' }).click();
    await expect(page).toHaveURL(/\/moves$/);
    await expect(app.rows()).toHaveCount(19);
  });

  test('no match: filtered empty state', async ({ app }) => {
    await app.goto(`/moves?kind=adjustment&item=${ID.bag7590}`);
    await expect(app.page.getByText('אין תנועות שמתאימות לסינון.')).toBeVisible();
    await expect(app.page.getByRole('button', { name: 'ייצוא CSV' })).toBeDisabled();
  });

  test('no moves at all: unfiltered empty state', async ({ app, api }) => {
    api.db.moves = [];
    await app.goto('/moves');
    await expect(app.page.getByText('עוד אין תנועות. הן נוצרות כשרושמים קבלה, משלוח או התאמה.')).toBeVisible();
  });

  test('CSV export: signed base quantities and reversal ids', async ({ app, page }) => {
    await app.goto('/moves');
    await expect(app.rows()).toHaveCount(19);
    const { file, text } = await app.csv(() => page.getByRole('button', { name: 'ייצוא CSV' }).click());
    expect(file.suggestedFilename()).toMatch(/^pplus-moves-\d{4}-\d{2}-\d{2}\.csv$/);
    const lines = text.slice(1).split('\r\n');
    expect(lines[0]).toBe('תאריך,שעה,מק״ט,מוצר,כמות (בסיס),כמות,יחידה,מ,אל,סיבה,מסמך,מבטל תנועה');
    expect(lines).toHaveLength(20);
    const shp = lines.find((l) => l.includes('SHP-000002'))!;
    expect(shp).toContain(',BAG-75x90-28-LD,');
    expect(shp).toContain(',-1000,-4,carton,מחסן ראשי,לקוחות,,SHP-000002,');
    expect(lines.find((l) => l.includes('RCT-000003'))).toMatch(/,move-\d+$/);
  });

  test('"טען עוד 100" fetches the next page', async ({ app, api, page }) => {
    for (let i = 0; i < 90; i++) {
      const d = api.db.draft('adjustment', { reason: 'count_error', occurred_at: new Date(Date.now() - 50 * 86_400_000 - i * 60_000).toISOString(), lines: [{ item_id: ID.vest2, qty: 1, uom_code: 'unit' }] });
      api.db.post(d, d.occurred_at);
    }
    await app.goto('/moves');
    await expect(app.rows()).toHaveCount(100);
    await page.getByRole('button', { name: 'טען עוד 100' }).click();
    await expect(app.rows()).toHaveCount(109);
    await expect(page.getByRole('button', { name: 'טען עוד 100' })).toHaveCount(0);
  });

  test('a failed load shows the error and retries', async ({ app, api, page }) => {
    api.failNext({ method: 'GET', path: '/moves', status: 500, times: 3, when: (c) => c.query.limit === '100' });
    await app.goto('/moves');
    await expect(page.getByRole('alert')).toBeVisible({ timeout: 15_000 });
    await page.getByRole('button', { name: 'נסה שוב' }).click();
    await expect(app.rows()).toHaveCount(19);
  });
});
