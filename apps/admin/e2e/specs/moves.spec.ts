import type { Locator, Page } from '@playwright/test';
import { expect, ID, test } from '../fixtures';

const isoDay = (daysAgo: number) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem' }).format(new Date(Date.now() - daysAgo * 86_400_000));

const view = (page: Page) => page.getByRole('group', { name: 'קבץ לפי מסמך' });

test.describe('moves ledger', () => {
  test('grouped by document by default: one row per document, newest first (MOV-3)', async ({ app, page }) => {
    await app.goto('/moves');
    await expect(app.heading()).toHaveText('תנועות מלאי');
    // RCT-3, RCT-2, SHP-2, ADJ-1 (one move each) + SHP-1 (3) and RCT-1 (12) folded.
    await expect(app.rows()).toHaveCount(6);
    await expect(view(page).getByRole('button', { name: 'מסמכים' })).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByTestId('moves-count')).toContainText('19 תנועות ב־6 מסמכים');
    await expect(app.rows().first()).toContainText('RCT-000003');
    const rct1 = app.rows().filter({ hasText: 'RCT-000001' });
    await expect(rct1).toContainText('12 מוצרים');
    await expect(rct1).toContainText('+20,700');
    await expect(rct1).toContainText('מ־פלסטופק');
  });

  test('a document row expands to its moves and folds back', async ({ app, page }) => {
    await app.goto('/moves');
    const toggle = page.getByRole('button', { name: /פתח את 3 תנועות של משלוח SHP-000001/ });
    await toggle.click();
    await expect(app.rows()).toHaveCount(9);
    await expect(page.getByRole('button', { name: /סגור את 3 תנועות/ })).toHaveAttribute('aria-expanded', 'true');
    await expect(app.rows().filter({ hasText: 'שקית אשפה 100×120' })).toHaveCount(1);
    await page.getByRole('button', { name: /סגור את 3 תנועות/ }).click();
    await expect(app.rows()).toHaveCount(6);
  });

  test('flat view lists every move and survives reload', async ({ app, page }) => {
    await app.goto('/moves');
    await view(page).getByRole('button', { name: 'שורות' }).click();
    await expect(page).toHaveURL(/group=0/);
    await expect(app.rows()).toHaveCount(19);
    await page.reload();
    await expect(app.rows()).toHaveCount(19);
    await expect(view(page).getByRole('button', { name: 'שורות' })).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByTestId('moves-count')).toContainText('19 תנועות');
  });

  test('one warehouse: only the outside party with a direction; reason as a badge (MOV-5)', async ({ app, page }) => {
    await app.goto('/moves?group=0');
    await expect(page.getByRole('columnheader', { name: 'סיבה' })).toHaveCount(0);
    const fromSupplier = app.rows().filter({ hasText: 'RCT-000001' }).first();
    await expect(fromSupplier).toContainText('מ־פלסטופק');
    await expect(fromSupplier).not.toContainText('מחסן ראשי');
    const ship = app.rows().filter({ hasText: 'SHP-000002' });
    await expect(ship).toContainText('אל מרכז רפואי שיבא');
    const adj = app.rows().filter({ hasText: 'ADJ-000001' });
    await expect(adj).toContainText('פחת או נזק');
    await expect(adj).toContainText('אל התאמות מלאי');
  });

  test('reversal pairs are linked both ways and the undone move is struck through', async ({ app, api, page }) => {
    await app.goto('/moves');
    const reversal = app.rows().first(); // RCT-000003, the newest move
    await expect(reversal).toContainText('RCT-000003');
    // The note sits in the document cell, once, and links to the original document.
    const note = reversal.getByTestId('reversal-note');
    await expect(note).toHaveText(/מבטל תנועה קודמת · RCT-000002/);
    await expect(reversal.getByText('מבטל תנועה קודמת')).toHaveCount(1);
    const orig = api.db.docs.find((d) => d.display_number === 'RCT-000002')!.id;
    await expect(note.getByRole('link', { name: 'RCT-000002' })).toHaveAttribute('href', new RegExp(`/documents/${orig}$`));
    const undone = app.rows().filter({ hasText: 'RCT-000002' });
    await expect(undone.locator('td.line-through')).toHaveCount(1);
    await undone.getByRole('link', { name: 'בוטל ב-RCT-000003' }).click();
    const id = api.db.docs.find((d) => d.display_number === 'RCT-000003')!.id;
    await expect(page).toHaveURL(new RegExp(`/documents/${id}$`));
  });

  test('quantity cell is numeric only: sign, number, unit (ADM-P1-4)', async ({ app, page }) => {
    await app.goto('/moves?group=0');
    // Every move loaded before the rows are read one by one (read too early, the loop checked nothing).
    await expect(app.rows()).toHaveCount(19);
    await expect(page.getByRole('columnheader', { name: 'כמות' })).toBeVisible();
    // By column id, not index: the day cell spans its day's rows, so only a day's first row has it.
    const qtyCell = (row: Locator) => row.locator('td[data-col="qty"]');
    for (const row of await app.rows().all()) {
      const text = ((await qtyCell(row).textContent()) ?? '').trim();
      expect(text).toMatch(/^[+\-−]?[\d,.]+\s*\S+$/);
    }
    const adj = app.rows().filter({ hasText: 'ADJ-000001' });
    await expect(qtyCell(adj)).not.toContainText('פחת או נזק');
  });

  test('toolbar: two tidy lines at 1440px, export in the actions menu, no standalone switch (ADM-P1-3)', async ({ app, page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await app.goto('/moves');
    await expect(page.getByRole('switch')).toHaveCount(0);
    const box = async (l: Locator) => (await l.boundingBox())!;
    const search = await box(page.getByRole('searchbox', { name: 'חיפוש בתנועות' }));
    const picker = await box(page.getByRole('button', { name: 'בחר מוצר לכרטסת' }));
    const chips = await box(page.getByRole('group', { name: 'סוג מסמך' }));
    const filters = await box(page.getByRole('button', { name: 'סינון', exact: true }));
    const seg = await box(view(page));
    const from = await box(page.getByLabel('מתאריך'));
    const to = await box(page.getByLabel('עד תאריך'));
    const mid = (b: { y: number; height: number }) => b.y + b.height / 2;
    // Line 1: search, product picker and the date range, inline beside the picker.
    for (const b of [picker, from, to]) expect(Math.abs(mid(b) - mid(search))).toBeLessThan(6);
    expect(Math.round(picker.width)).toBe(240);
    const dates = await box(page.getByRole('group', { name: 'טווח תאריכים' }));
    // RTL: the range sits right after (to the left of) the picker, one gap away.
    expect(picker.x - (dates.x + dates.width)).toBeGreaterThanOrEqual(0);
    expect(picker.x - (dates.x + dates.width)).toBeLessThan(16);
    // Line 2: the kind chips, then the view switch right next to "סינון".
    for (const b of [filters, seg]) expect(Math.abs(mid(b) - mid(chips))).toBeLessThan(6);
    expect(mid(chips)).toBeGreaterThan(mid(search) + 20);
    expect(Math.abs(seg.x - (filters.x + filters.width))).toBeLessThan(16);
    // Export sits in ⋯, like every list.
    await expect(page.getByRole('button', { name: 'ייצוא CSV' })).toHaveCount(0);
    await page.getByRole('button', { name: 'פעולות נוספות' }).click();
    await expect(page.getByRole('menuitem', { name: 'ייצוא CSV' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('button', { name: 'נקה הכול' })).toHaveCount(0);
  });

  test('"בוטל ב-RCT-…" and document numbers never wrap at the hyphen (MOV-1)', async ({ app, page }) => {
    await page.setViewportSize({ width: 1024, height: 800 });
    await app.goto('/moves');
    const link = app.rows().filter({ hasText: 'RCT-000002' }).getByRole('link', { name: 'בוטל ב-RCT-000003' });
    await expect(link).toBeVisible();
    const lines = await link.evaluate((el) => el.getClientRects().length);
    expect(lines).toBe(1);
    for (const span of await page.locator('main table span.ltr').all()) {
      expect(await span.evaluate((el) => getComputedStyle(el).whiteSpace)).toBe('nowrap');
    }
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

  const kinds: [string, string, number, number][] = [
    ['קבלות', 'receipt', 14, 3],
    ['משלוחים', 'shipment', 4, 2],
    ['התאמות', 'adjustment', 1, 1],
  ];
  for (const [label, kind, flat, grouped] of kinds) {
    test(`kind chip "${label}" (segmented, in the URL)`, async ({ app, page }) => {
      await app.goto('/moves');
      const group = page.getByRole('group', { name: 'סוג מסמך' });
      await group.getByRole('button', { name: label }).click();
      await expect(page).toHaveURL(new RegExp(`kind=${kind}`));
      await expect(group.getByRole('button', { name: label })).toHaveAttribute('aria-pressed', 'true');
      await expect(app.rows()).toHaveCount(grouped);
      await view(page).getByRole('button', { name: 'שורות' }).click();
      await expect(app.rows()).toHaveCount(flat);
      await group.getByRole('button', { name: 'כל הסוגים' }).click();
      await expect(page).toHaveURL(/\/moves\?group=0$/);
      await expect(app.rows()).toHaveCount(19);
    });
  }

  test('search by document number, kept in the URL across reload', async ({ app, page }) => {
    await app.goto('/moves');
    await page.getByRole('searchbox', { name: 'חיפוש בתנועות' }).fill('SHP-000001');
    await expect(page).toHaveURL(/q=SHP-000001/);
    await expect(app.rows()).toHaveCount(1);
    await expect(app.rows().first()).toContainText('3 מוצרים');
    await page.reload();
    await expect(page.getByRole('searchbox', { name: 'חיפוש בתנועות' })).toHaveValue('SHP-000001');
    await expect(app.rows()).toHaveCount(1);
  });

  test('item filter turns the ledger into a stock card with running and opening/closing balances (MOV-4)', async ({ app, page }) => {
    await app.goto('/moves');
    await app.pickItem(page.getByRole('button', { name: 'בחר מוצר לכרטסת' }), '75x90', 'BAG-75x90');
    await expect(page).toHaveURL(new RegExp(`item=${ID.bag7590}`));
    await expect(view(page).getByRole('button', { name: 'שורות' })).toBeDisabled();
    await expect(view(page).getByRole('button', { name: 'מסמכים' })).toBeDisabled();
    // closing, SHP-2, SHP-1, RCT-1, opening
    await expect(app.rows()).toHaveCount(5);
    await expect(page.getByRole('columnheader', { name: 'יתרה אחרי' })).toBeVisible();
    await expect(page.getByTestId('balance-closing')).toHaveText('30 קר׳');
    await expect(page.getByTestId('balance-opening')).toHaveText('0 קר׳');
    await expect(app.rows().filter({ hasText: 'SHP-000002' })).toContainText('30 קר׳');
    await expect(app.rows().filter({ hasText: 'SHP-000001' })).toContainText('34 קר׳');
    await expect(app.rows().filter({ hasText: 'RCT-000001' })).toContainText('40 קר׳');
    // The card above the table reads as one sum: opening + in − out = closing.
    const eq = page.getByTestId('balance-equation');
    await expect(eq).toContainText('+40');
    await expect(eq).toContainText('−10');
    await expect(eq.getByTestId('eq-closing')).toHaveText('30');
    await page.reload();
    await expect(page.getByTestId('balance-closing')).toHaveText('30 קר׳');
    await page.getByRole('button', { name: /הסר סינון: מוצר:/ }).click();
    await expect(page).toHaveURL(/\/moves$/);
    await expect(app.rows()).toHaveCount(6);
  });

  test('stock card for a past range: closing and opening balances of that range', async ({ app, page }) => {
    await app.goto(`/moves?item=${ID.bag7590}&from=${isoDay(12)}&to=${isoDay(5)}`);
    // Only SHP-1 (10 days ago) is in range; SHP-2 (3 days ago) happened after it.
    await expect(app.rows()).toHaveCount(3);
    await expect(page.getByTestId('balance-closing')).toHaveText('34 קר׳');
    await expect(page.getByTestId('balance-opening')).toHaveText('40 קר׳');
  });

  test('date range: presets and custom days, by Israel calendar day, surviving reload', async ({ app, page }) => {
    await app.goto('/moves?group=0');
    await expect(page.getByLabel('מתאריך')).toBeVisible(); // inline, no panel needed
    await page.getByRole('button', { name: 'סינון', exact: true }).click();
    await page.getByRole('group', { name: 'טווח מהיר' }).getByRole('button', { name: '7 ימים' }).click();
    await expect(page.getByLabel('מתאריך')).toHaveValue(isoDay(6));
    await expect(page).toHaveURL(new RegExp(`from=${isoDay(6)}&to=${isoDay(0)}|to=${isoDay(0)}.*from=${isoDay(6)}`));
    await expect(app.rows()).toHaveCount(4); // ADJ-1, SHP-2, RCT-2, RCT-3
    await expect(page.getByLabel('סינונים פעילים')).toContainText('תאריך: 7 ימים');
    await page.getByLabel('מתאריך').fill(isoDay(4));
    await expect(app.rows()).toHaveCount(3);
    await page.getByLabel('עד תאריך').fill(isoDay(2));
    await expect(app.rows()).toHaveCount(2);
    await page.keyboard.press('Escape');
    await page.reload();
    await expect(app.rows()).toHaveCount(2);
    await page.getByRole('button', { name: /הסר סינון: תאריך/ }).click();
    await expect(app.rows()).toHaveCount(19);
  });

  test('"נקה הכול" resets chips, search and picker in one click and keeps the view', async ({ app, page }) => {
    await app.goto(`/moves?group=0&kind=shipment&item=${ID.bag7590}&from=${isoDay(4)}&q=SHP`);
    await expect(app.rows().filter({ hasText: 'SHP-000002' })).toHaveCount(1);
    await expect(page.getByRole('searchbox', { name: 'חיפוש בתנועות' })).toHaveValue('SHP');
    await page.getByRole('button', { name: 'נקה הכול' }).click();
    await expect(page).toHaveURL(/\/moves\?group=0$/);
    await expect(page.getByRole('searchbox', { name: 'חיפוש בתנועות' })).toHaveValue('');
    await expect(page.getByRole('button', { name: 'בחר מוצר לכרטסת' })).toBeVisible();
    await expect(page.getByRole('group', { name: 'סוג מסמך' }).getByRole('button', { name: 'כל הסוגים' })).toHaveAttribute('aria-pressed', 'true');
    await expect(app.rows()).toHaveCount(19);
    await expect(page.getByRole('button', { name: 'נקה הכול' })).toHaveCount(0);
  });

  test('document filter shows its chip and can be removed', async ({ app, api, page }) => {
    const id = api.db.docs.find((d) => d.display_number === 'SHP-000001')!.id;
    await app.goto(`/moves?document=${id}`);
    await expect(page.getByLabel('סינונים פעילים')).toContainText('מסמך: משלוח SHP-000001');
    await expect(app.rows()).toHaveCount(3);
    await page.getByRole('button', { name: /הסר סינון: מסמך/ }).click();
    await expect(page).toHaveURL(/\/moves$/);
    await expect(app.rows()).toHaveCount(6);
  });

  test('no match: filtered empty state', async ({ app, page }) => {
    await app.goto(`/moves?kind=adjustment&item=${ID.bag7590}&q=nothing`);
    await expect(page.getByText('אין תנועות שמתאימות לסינון.')).toBeVisible();
    await page.getByRole('button', { name: 'פעולות נוספות' }).click();
    await expect(page.getByRole('menuitem', { name: 'ייצוא CSV' })).toHaveAttribute('aria-disabled', 'true');
  });

  test('no moves at all: unfiltered empty state', async ({ app, api }) => {
    api.db.moves = [];
    await app.goto('/moves');
    await expect(app.page.getByText('עוד אין תנועות. הן נוצרות כשרושמים קבלה, משלוח או התאמה.')).toBeVisible();
  });

  test('CSV export: every move, signed base quantities and reversal ids', async ({ app, page }) => {
    await app.goto('/moves');
    await expect(app.rows()).toHaveCount(6);
    await page.getByRole('button', { name: 'פעולות נוספות' }).click();
    const { file, text } = await app.csv(() => page.getByRole('menuitem', { name: 'ייצוא CSV' }).click());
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
    await app.goto('/moves?group=0');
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
    await expect(app.rows()).toHaveCount(6);
  });
});
