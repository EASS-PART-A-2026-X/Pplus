import { expect, ID, test, type App } from '../fixtures';

const tab = (app: App, name: string) => app.page.getByRole('tab', { name, exact: true });
const panel = (app: App) => app.page.getByRole('tabpanel');
/** Opens an inline field (ITEM-1): click the value, get the field. */
const openField = async (app: App, label: string) => {
  await app.page.getByRole('button', { name: new RegExp(`^${label}: .*ערוך$`) }).click();
  return app.page.getByLabel(label, { exact: true });
};
const more = (app: App) => app.page.locator('main header').first().getByRole('button', { name: 'פעולות נוספות' });

test.describe('item page', () => {
  test.describe('header', () => {
    test('ADM-P1-2: the dimension and its unit never split across lines', async ({ app }) => {
      await app.goto(`/items/${ID.bag7590}`);
      const dim = app.heading().locator('span.whitespace-nowrap').first();
      await expect(dim).toContainText('75×90 ס״מ');
    });

    test('name, spec, SKU, barcode and the published stamp', async ({ app, page }) => {
      await app.goto(`/items/${ID.bag7590}`);
      await expect(app.heading()).toContainText('שקית אשפה 75×90 ס״מ');
      await expect(app.heading()).toContainText('באתר');
      const head = page.locator('main header').first();
      await expect(head).toContainText('BAG-75x90-28-LD');
      await expect(head).toContainText('7290000000017');
      await expect(head).toContainText('28 מיקרון');
    });

    test('state chips: out, low, inactive', async ({ app, api }) => {
      await app.goto(`/items/${ID.bag100}`);
      await expect(app.heading()).toContainText('אזל');
      await app.goto(`/items/${ID.bag5060}`);
      await expect(app.heading()).toContainText('מתחת לנקודת הזמנה');
      api.db.items.find((i) => i.id === ID.oldBag)!.on_hand = 5;
      await app.goto(`/items/${ID.oldBag}`);
      await expect(app.heading()).toContainText('לא פעיל');
    });

    test('breadcrumb goes back to the catalog', async ({ app, page }) => {
      await app.goto(`/items/${ID.bag7590}`);
      await page.getByRole('link', { name: 'מוצרים / שקיות אשפה' }).click();
      await expect(page).toHaveURL(/\/items$/);
    });

    const actions: [string, RegExp][] = [
      ['תקן יתרה', new RegExp(`/adjustments/new\\?items=${ID.bag7590}$`)],
      ['קבלה', new RegExp(`/receipts/new\\?items=${ID.bag7590}$`)],
      ['משלוח', new RegExp(`/shipments/new\\?items=${ID.bag7590}$`)],
    ];
    for (const [label, url] of actions) {
      test(`"${label}" opens a prefilled document`, async ({ app, page }) => {
        await app.goto(`/items/${ID.bag7590}`);
        await page.locator('main header').first().getByRole('button', { name: label, exact: true }).click();
        await expect(page).toHaveURL(url);
        await expect(page.getByRole('button', { name: /^מוצר: שקית אשפה 75×90/ })).toBeVisible();
      });
    }

    test('an unknown id shows the item 404 page (NF-1) without retrying 4xx', async ({ app, api, page }) => {
      await app.goto('/items/item-missing');
      await expect(app.heading()).toHaveText('המוצר לא נמצא');
      await expect(page.locator('main')).toContainText('המוצר נמחק או לא קיים');
      expect(api.callsTo('GET', '/items/item-missing')).toHaveLength(1);
      await page.getByRole('link', { name: 'לכל המוצרים' }).click();
      await expect(page).toHaveURL(/\/items$/);
    });

    test('a server error still offers a retry', async ({ app, api, page }) => {
      api.failNext({ method: 'GET', path: `/items/${ID.bag7590}`, status: 500, times: 3 });
      await app.goto(`/items/${ID.bag7590}`);
      // 5xx is retried twice before the error shows.
      await page.getByRole('button', { name: 'נסה שוב' }).click({ timeout: 20_000 });
      await expect(app.heading()).toContainText('שקית אשפה');
    });

    test('ITEM-4: SKU and barcode copy on click', async ({ app, page, context }) => {
      await context.grantPermissions(['clipboard-read', 'clipboard-write']);
      await app.goto(`/items/${ID.bag7590}`);
      const head = page.locator('main header').first();
      await head.getByRole('button', { name: 'מק״ט BAG-75x90-28-LD. העתק' }).click();
      await expect(app.toast('המק״ט BAG-75x90-28-LD הועתק')).toBeVisible();
      expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('BAG-75x90-28-LD');
      await head.getByRole('button', { name: 'ברקוד 7290000000017. העתק' }).click();
      await expect(app.toast('הברקוד 7290000000017 הועתק')).toBeVisible();
      expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('7290000000017');
    });

    test('ITEM-4: ⋯ duplicate opens the new-item form with ?from=', async ({ app, page }) => {
      await app.goto(`/items/${ID.bag7590}`);
      await more(app).click();
      await page.getByRole('menuitem', { name: 'שכפל מוצר' }).click();
      await expect(page).toHaveURL(new RegExp(`/items/new\\?from=${ID.bag7590}$`));
    });

    test('ITEM-4: ⋯ copy link', async ({ app, page, context }) => {
      await context.grantPermissions(['clipboard-read', 'clipboard-write']);
      await app.goto(`/items/${ID.bag7590}`);
      await more(app).click();
      await page.getByRole('menuitem', { name: 'העתק קישור' }).click();
      await expect(app.toast('הקישור למוצר הועתק')).toBeVisible();
      expect(await page.evaluate(() => navigator.clipboard.readText())).toMatch(new RegExp(`/items/${ID.bag7590}$`));
    });

    test('ITEM-4: ⋯ print label mounts a print-only Code 128 label and prints', async ({ app, page }) => {
      await page.addInitScript(() => {
        const w = window as unknown as { __printed: number };
        w.__printed = 0;
        window.print = () => void (w.__printed += 1);
      });
      await app.goto(`/items/${ID.bag7590}`);
      await more(app).click();
      await page.getByRole('menuitem', { name: 'הדפס מדבקת ברקוד' }).click();
      await expect.poll(() => page.evaluate(() => (window as unknown as { __printed: number }).__printed)).toBe(1);
      const label = page.locator('.pplus-label-sheet');
      await expect(label).toBeHidden(); // never on screen
      await expect(label.locator('svg[data-barcode="7290000000017"] path')).toHaveCount(1);
      await page.emulateMedia({ media: 'print' });
      await expect(label).toBeVisible();
      await expect(label).toContainText('שקית אשפה 75×90 ס״מ');
      await expect(label).toContainText('BAG-75x90-28-LD');
      await expect(page.locator('main#main')).toBeHidden();
      await page.evaluate(() => window.dispatchEvent(new Event('afterprint')));
      await expect(label).toHaveCount(0);
    });

    test('ITEM-4: ⋯ unpublish, with undo', async ({ app, api, page }) => {
      await app.goto(`/items/${ID.bag7590}`);
      await more(app).click();
      await page.getByRole('menuitem', { name: 'הסר מהאתר' }).click();
      const t = app.toast('המוצר הוסר מהאתר');
      await expect(t).toBeVisible();
      await expect(app.heading()).not.toContainText('באתר');
      await t.getByRole('button', { name: 'בטל' }).click();
      await expect(app.heading()).toContainText('באתר');
      expect(api.callsTo('POST', `/items/${ID.bag7590}/unpublish`)).toHaveLength(1);
      expect(api.callsTo('POST', `/items/${ID.bag7590}/publish`)).toHaveLength(1);
    });

    test('ITEM-4: ⋯ deactivate applies at once; undo reactivates', async ({ app, api, page }) => {
      await app.goto(`/items/${ID.bag7590}`);
      await more(app).click();
      await page.getByRole('menuitem', { name: 'השבת מוצר' }).click();
      const t = app.toast('המוצר הושבת');
      await expect(t).toBeVisible();
      await expect(app.heading()).toContainText('לא פעיל');
      expect(api.callsTo('PATCH', `/items/${ID.bag7590}`)[0]!.body).toEqual({ is_active: false, version: 1 });
      await t.getByRole('button', { name: 'בטל' }).click();
      await expect(app.toast('השינוי בוטל')).toBeVisible();
      await expect(app.heading()).not.toContainText('לא פעיל');
      expect(api.callsTo('PATCH', `/items/${ID.bag7590}`)[1]!.body).toEqual({ is_active: true, version: 2 });
    });
  });

  test('KPIs: stock figures, days of cover, reorder point', async ({ app, page }) => {
    await app.goto(`/items/${ID.bag7590}`);
    await expect(page.getByRole('button', { name: /^זמין: 30 קרטונים/ }).first()).toBeVisible();
    // Nothing is reserved, so "on hand" and "reserved" would only repeat "available".
    const strip = page.getByRole('region', { name: 'מלאי במספרים' });
    await expect(strip).toContainText('אין שריונים, כל המלאי זמין');
    await expect(strip.getByRole('button', { name: /^במלאי:/ })).toHaveCount(0);
    await expect(strip.getByRole('button', { name: /^משוריין:/ })).toHaveCount(0);
    const main = page.locator('main');
    await expect(main).toContainText('מספיק לפי 0.3 קר׳ ליום');
    await expect(main).toContainText('90ימים');
    await expect(page.locator('[data-kpi="available"]')).toContainText('זמין למכירה · קרטון');
    // The reorder point sits under "available", the figure it is the threshold for.
    await expect(page.locator('[data-kpi="available"] [data-kpi="reorder"]')).toContainText('נקודת הזמנה · 10');
    // Days of cover and the runway are one cell: the bar, the order-by day, the run-out day.
    const cover = strip.getByRole('region', { name: 'כמה זמן המלאי יחזיק' });
    await expect(cover).toHaveAttribute('data-kpi', 'cover');
    await expect(cover).toContainText('הזמן מהספק עד');
    await expect(cover).toContainText('נגמר בערך ב-');
  });

  test('ITEM-2: available comes first; one unit switch converts the whole strip', async ({ app, page }) => {
    await app.goto(`/items/${ID.bag7590}`);
    const strip = page.getByRole('region', { name: 'מלאי במספרים' });
    await expect(strip.locator('[data-kpi]').first()).toHaveAttribute('data-kpi', 'available');
    const toggle = strip.locator('button[data-unit-toggle]');
    await expect(toggle).toHaveAccessibleName(/^קרטונים: מוצג ביחידה הזו/);
    await toggle.click();
    await expect(strip.getByRole('button', { name: /^זמין: 7,500 יח׳/ })).toBeVisible();
    await toggle.click();
    await expect(strip.getByRole('button', { name: /^זמין: 300 גלילים/ })).toBeVisible();
    await expect(strip.locator('[data-kpi="reorder"]')).toContainText('נקודת הזמנה · 100'); // 10 cartons, in rolls
    await expect(strip).toContainText('מספיק לפי 3.3 גל׳ ליום');
    // Remembered per device.
    await page.reload();
    await expect(strip.getByRole('button', { name: /^זמין: 300 גלילים/ })).toBeVisible();
  });

  test('ITEM-2: days of cover turn red below the supplier lead time', async ({ app, api, page }) => {
    await app.goto(`/items/${ID.bag7590}`);
    const cover = page.locator('[data-kpi="cover"]');
    await expect(cover).toContainText('90ימים');
    await expect(cover).not.toHaveAttribute('data-short', /.*/);
    api.db.items.find((i) => i.id === ID.bag7590)!.lead_time_days = 120;
    await page.reload();
    await expect(cover).toHaveAttribute('data-short', 'true');
    await expect(cover).toContainText('פחות מזמן האספקה (120 ימים)');
  });

  test('KPIs: no shipments → no days of cover', async ({ app, page }) => {
    await app.goto(`/items/${ID.vest1}`);
    await expect(page.locator('main')).toContainText('אין יציאות ב-30 יום');
  });

  test('all six tabs switch', async ({ app }) => {
    await app.goto(`/items/${ID.bag7590}`);
    const expected: [string, string][] = [
      ['מפרט', 'מידות וחומר'],
      ['יחידות מידה', 'מבנה היחידות'],
      ['נקודת הזמנה', 'הצעה מחושבת'],
      ['אתר', 'מפורסם בקטלוג באתר'],
      ['היסטוריה', 'נקודת הזמנה'],
      ['מלאי', 'רמת המלאי'],
    ];
    for (const [name, text] of expected) {
      await tab(app, name).click();
      await expect(tab(app, name)).toHaveAttribute('aria-selected', 'true');
      await expect(panel(app)).toContainText(text);
    }
  });

  test.describe('stock tab', () => {
    test('chart view switches between level and in/out', async ({ app }) => {
      await app.goto(`/items/${ID.bag7590}`);
      const level = app.page.getByRole('tab', { name: 'רמת מלאי' });
      const flow = app.page.getByRole('tab', { name: 'כניסות ויציאות' });
      await expect(level).toHaveAttribute('aria-selected', 'true');
      await expect(panel(app)).toContainText('רמת המלאי ב-90 הימים האחרונים');
      await flow.click();
      await expect(flow).toHaveAttribute('aria-selected', 'true');
      await expect(panel(app)).toContainText('כניסות ויציאות ב-90 הימים האחרונים');
      await expect(panel(app)).toContainText('נכנס 40 קר׳');
      await expect(panel(app)).toContainText('יצא 10 קר׳');
      await level.click();
      await expect(level).toHaveAttribute('aria-selected', 'true');
      await expect(panel(app)).toContainText('רמת המלאי ב-90 הימים האחרונים');
    });

    test('ADM-P1-5: metric and range are two segmented switches on the title row, not a second row of tabs', async ({ app }) => {
      await app.goto(`/items/${ID.bag7590}`);
      const tabs = app.page.getByRole('tablist', { name: 'תצוגה' });
      const range = app.page.getByRole('radiogroup', { name: 'טווח' });
      await expect(tabs.getByRole('tab')).toHaveCount(2);
      await expect(range.getByRole('radio')).toHaveCount(3);
      const [t, r, h] = [await tabs.boundingBox(), await range.boundingBox(), await panel(app).getByRole('heading', { level: 2 }).first().boundingBox()];
      // Both switches share the title's row and sit at its other end.
      for (const box of [t!, r!]) {
        expect(Math.abs(box.y - h!.y)).toBeLessThan(40);
        expect(box.x >= h!.x + h!.width || box.x + box.width <= h!.x).toBe(true);
      }
      expect(Math.abs(t!.y - r!.y)).toBeLessThan(4);
      await expect(tabs.getByRole('tab', { name: 'כניסות ויציאות' })).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
      await tabs.getByRole('tab', { name: 'כניסות ויציאות' }).click();
      await expect(tabs.getByRole('tab', { name: 'רמת מלאי' })).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
      await range.getByRole('radio', { name: '30 יום' }).click();
      await expect(panel(app)).toContainText('כניסות ויציאות ב-30 הימים האחרונים');
    });

    test('ITEM-3: the chart starts at the first move; range 30 / 90 / 365', async ({ app }) => {
      await app.goto(`/items/${ID.bag7590}`);
      await expect(panel(app)).toContainText('הגרף מתחיל בתנועה הראשונה');
      const range = (n: string) => app.page.getByRole('radiogroup', { name: 'טווח' }).getByRole('radio', { name: n });
      await expect(range('90 יום')).toHaveAttribute('aria-checked', 'true');
      await range('365 יום').click();
      await expect(panel(app)).toContainText('רמת המלאי ב-365 הימים האחרונים');
      await range('30 יום').click();
      await expect(panel(app)).toContainText('רמת המלאי ב-30 הימים האחרונים');
      await expect(panel(app).locator('[data-chart-mark]')).toHaveCount(3);
    });

    test('ITEM-3: a step with a document has a marker; hover shows it, clicking the step opens it', async ({ app, api, page }) => {
      await app.goto(`/items/${ID.bag7590}`);
      const marks = panel(app).locator('[data-chart-mark]');
      await expect(marks).toHaveCount(3);
      const rct = panel(app).locator('[data-chart-mark][aria-label*="RCT-000001"]');
      await expect(rct).toHaveCount(1);
      await expect(rct).toHaveAttribute('aria-label', /קבלה RCT-000001 · \+40\. יתרה 40 קר׳/);
      await rct.hover();
      await expect(panel(app)).toContainText('לחץ לפתיחת המסמך');
      // The step itself (a little below the marker), not only the marker.
      const box = (await rct.boundingBox())!;
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2 + 14);
      await page.mouse.down();
      await page.mouse.up();
      const id = api.db.docs.find((d) => d.display_number === 'RCT-000001')!.id;
      await expect(page).toHaveURL(new RegExp(`/documents/${id}$`));
    });

    test('ITEM-3: a marker is keyboard-reachable and opens its document', async ({ app, api, page }) => {
      await app.goto(`/items/${ID.bag7590}`);
      const mark = panel(app).getByRole('button', { name: /SHP-000002/ });
      await mark.focus();
      await expect(panel(app)).toContainText('משלוח SHP-000002 · −4');
      await page.keyboard.press('Enter');
      const id = api.db.docs.find((d) => d.display_number === 'SHP-000002')!.id;
      await expect(page).toHaveURL(new RegExp(`/documents/${id}$`));
    });

    test('moves table: running balance, partner names, links', async ({ app, api, page }) => {
      await app.goto(`/items/${ID.bag7590}`);
      const rows = panel(app).locator('tbody tr');
      await expect(rows).toHaveCount(3);
      await expect(rows.nth(0)).toContainText('מרכז רפואי שיבא');
      await expect(rows.nth(0)).toContainText('−4');
      await expect(rows.nth(0)).toContainText('30');
      await expect(rows.nth(2)).toContainText('+40');
      await expect(rows.nth(2)).toContainText('פלסטופק');
      await rows.nth(0).getByRole('link', { name: /משלוח SHP-000002/ }).click();
      const id = api.db.docs.find((d) => d.display_number === 'SHP-000002')!.id;
      await expect(page).toHaveURL(new RegExp(`/documents/${id}$`));
    });

    test('"בספר התנועות" opens the ledger for the item', async ({ app, page }) => {
      await app.goto(`/items/${ID.bag7590}`);
      await page.getByRole('link', { name: 'בספר התנועות' }).click();
      await expect(page).toHaveURL(new RegExp(`/moves\\?item=${ID.bag7590}$`));
    });

    test('ITEM-6: "הצג עוד" loads more moves inline', async ({ app, api }) => {
      for (let i = 0; i < 25; i++) {
        const d = api.db.draft('adjustment', { reason: 'count_error', occurred_at: new Date(Date.now() - (i + 1) * 3_600_000).toISOString(), lines: [{ item_id: ID.vest2, qty: 1, uom_code: 'unit' }] });
        api.db.post(d, d.occurred_at);
      }
      await app.goto(`/items/${ID.vest2}`);
      const rows = panel(app).locator('tbody tr');
      await expect(rows).toHaveCount(20);
      await panel(app).getByRole('button', { name: 'הצג עוד 8 תנועות' }).click();
      await expect(rows).toHaveCount(28);
      await expect(panel(app).getByRole('button', { name: /הצג עוד/ })).toHaveCount(0);
    });

    test('ITEM-6: a reversed move is struck through and links to its reversal', async ({ app, api, page }) => {
      await app.goto(`/items/${ID.vest2}`);
      const reversed = panel(app).locator('tbody tr[data-reversed]');
      await expect(reversed).toHaveCount(1);
      await expect(reversed).toContainText('RCT-000002');
      await expect(reversed.locator('td.line-through')).toContainText('+100');
      await expect(panel(app).locator('tbody tr').filter({ hasText: 'מבטל תנועה קודמת' })).toContainText('RCT-000003');
      await reversed.getByRole('link', { name: /בוטל ב-RCT-000003/ }).click();
      const id = api.db.docs.find((d) => d.display_number === 'RCT-000003')!.id;
      await expect(page).toHaveURL(new RegExp(`/documents/${id}$`));
    });

    test('no moves → empty state', async ({ app, api }) => {
      api.db.moves = api.db.moves.filter((m) => m.item_id !== ID.vest1);
      await app.goto(`/items/${ID.vest1}`);
      await expect(panel(app)).toContainText('אין תנועות בשנה האחרונה');
    });
  });

  test.describe('spec tab', () => {
    test('ITEM-1: click a value → field; Esc cancels without saving', async ({ app, api, page }) => {
      await app.goto(`/items/${ID.bag7590}`);
      await tab(app, 'מפרט').click();
      await expect(page.getByRole('button', { name: 'שם: שקית אשפה 75×90 ס״מ, 28 מיקרון, LD שחורה. ערוך' })).toBeVisible();
      const color = await openField(app, 'צבע');
      await expect(color).toBeFocused();
      await expect(color).toHaveValue('שחור');
      // Published item: warn that the site changes too.
      await expect(page.getByRole('status')).toContainText('השינוי יופיע באתר');
      await color.fill('כחול');
      await color.press('Escape');
      await expect(page.getByLabel('צבע', { exact: true })).toHaveCount(0);
      await expect(page.getByRole('button', { name: 'צבע: שחור. ערוך' })).toBeFocused();
      expect(api.callsTo('PATCH', `/items/${ID.bag7590}`)).toHaveLength(0);
    });

    test('ITEM-1: Enter saves one field with the version and an Idempotency-Key; undo puts it back', async ({ app, api, page }) => {
      await app.goto(`/items/${ID.bag7590}`);
      await tab(app, 'מפרט').click();
      const color = await openField(app, 'צבע');
      await color.fill('כחול');
      await color.press('Enter');
      const t = app.toast('השינויים נשמרו');
      await expect(t).toBeVisible();
      await expect(t).toContainText('צבע');
      await expect(page.getByRole('button', { name: 'צבע: כחול. ערוך' })).toBeVisible();
      const first = api.callsTo('PATCH', `/items/${ID.bag7590}`)[0]!;
      expect(first.body).toMatchObject({ version: 1, spec: { color: 'כחול', size_w_cm: '75', micron: '28' } });
      expect(first.headers['idempotency-key']).toBeTruthy();
      await t.getByRole('button', { name: 'בטל' }).click();
      await expect(app.toast('השינוי בוטל')).toBeVisible();
      await expect(page.getByRole('button', { name: 'צבע: שחור. ערוך' })).toBeVisible();
      expect(api.callsTo('PATCH', `/items/${ID.bag7590}`)[1]!.body).toMatchObject({ version: 2, spec: { color: 'שחור' } });
    });

    test('top-level fields: blank → null, category saves on choose, name is required', async ({ app, api, page }) => {
      await app.goto(`/items/${ID.bag7590}`);
      await tab(app, 'מפרט').click();
      const en = await openField(app, 'שם באנגלית');
      await en.fill('');
      await en.press('Enter');
      await expect(app.toast('השינויים נשמרו')).toBeVisible();
      expect(api.callsTo('PATCH', `/items/${ID.bag7590}`)[0]!.body).toEqual({ name_en: null, version: 1 });
      const cat = await openField(app, 'קטגוריה');
      await cat.selectOption('cat-vest');
      await expect.poll(() => api.callsTo('PATCH', `/items/${ID.bag7590}`).length).toBe(2);
      expect(api.callsTo('PATCH', `/items/${ID.bag7590}`)[1]!.body).toEqual({ category_id: 'cat-vest', version: 2 });
      const name = await openField(app, 'שם');
      await name.fill('  ');
      await name.press('Enter');
      await expect(page.getByRole('alert').filter({ hasText: 'הזן ערך' })).toBeVisible();
      await expect(name).toBeVisible();
      expect(api.callsTo('PATCH', `/items/${ID.bag7590}`)).toHaveLength(2);
    });

    test('numbers are validated before saving', async ({ app, api, page }) => {
      await app.goto(`/items/${ID.bag7590}`);
      await tab(app, 'מפרט').click();
      const w = await openField(app, 'רוחב');
      await w.fill('80cm');
      await w.press('Enter');
      await expect(page.getByRole('alert').filter({ hasText: 'הזן מספר' })).toBeVisible();
      await w.fill('80');
      await w.press('Enter');
      await expect(app.toast('השינויים נשמרו')).toBeVisible();
      expect(api.callsTo('PATCH', `/items/${ID.bag7590}`)[0]!.body).toMatchObject({ spec: { size_w_cm: '80', size_h_cm: '90' } });
    });

    test('a version conflict reports it and reloads the item', async ({ app, api, page }) => {
      await app.goto(`/items/${ID.bag7590}`);
      await tab(app, 'מפרט').click();
      api.db.items.find((i) => i.id === ID.bag7590)!.version = 7; // someone else saved
      const color = await openField(app, 'צבע');
      await color.fill('אדום');
      await color.press('Enter');
      await expect(app.toast('הרשומה שונתה בינתיים')).toBeVisible();
      await expect.poll(() => api.callsTo('GET', `/items/${ID.bag7590}`).length).toBeGreaterThan(1);
      await expect(page.getByLabel('צבע', { exact: true })).toHaveValue('אדום'); // still open, typing kept
    });

    test('icon and colour pickers redraw the preview and save icon + color_hex', async ({ app, api, page }) => {
      await app.goto(`/items/${ID.bag7590}`);
      await tab(app, 'מפרט').click();
      const look = page.getByRole('region', { name: 'מראה המוצר' });
      const preview = look.locator('figure svg[data-icon]');
      // No icon saved: guessed from the category (trash bags → drawstring), sticker shows the size.
      await expect(preview).toHaveAttribute('data-icon', 'drawstring');
      await expect(look.locator('figure [data-size-label]')).toHaveText(/^‎?75‎?×‎?90$/);
      await expect(look.locator('figure [data-size-caption]')).toHaveText('ס״מ · 28 מיקרון');
      await look.getByRole('radio', { name: 'שקית ידיות' }).click();
      await expect(preview).toHaveAttribute('data-icon', 'handle');
      await look.getByRole('radio', { name: 'כחול' }).click();
      // Both picks save together, once, with an undo.
      await expect(app.toast('השינויים נשמרו')).toBeVisible();
      expect(api.callsTo('PATCH', `/items/${ID.bag7590}`)).toHaveLength(1);
      const body = api.callsTo('PATCH', `/items/${ID.bag7590}`)[0]!.body as { spec: Record<string, unknown> };
      expect(body.spec).toMatchObject({ icon: 'handle', color: 'כחול', color_hex: '#1f5fa8' });
      await expect(page.getByRole('button', { name: 'צבע: כחול. ערוך' })).toBeVisible();
      // Size changes resize the drawing live, while typing.
      const before = Number(await preview.getAttribute('height'));
      const h = await openField(app, 'אורך');
      await h.fill('140');
      await expect.poll(async () => Number(await preview.getAttribute('height'))).toBeGreaterThan(before);
      await h.press('Enter');
      await expect.poll(() => api.callsTo('PATCH', `/items/${ID.bag7590}`).length).toBe(2);
      expect((api.callsTo('PATCH', `/items/${ID.bag7590}`)[1]!.body as { spec: Record<string, unknown> }).spec).toMatchObject({ icon: 'handle', size_h_cm: '140' });
    });

    test('a custom colour sets only color_hex and keeps the colour name', async ({ app, api, page }) => {
      await app.goto(`/items/${ID.bag7590}`);
      await tab(app, 'מפרט').click();
      await page.getByLabel('צבע אחר').fill('#ff8800');
      await expect(page.getByText('#ff8800')).toBeVisible();
      await expect(app.toast('השינויים נשמרו')).toBeVisible();
      const body = api.callsTo('PATCH', `/items/${ID.bag7590}`)[0]!.body as { spec: Record<string, unknown> };
      expect(body.spec).toMatchObject({ color: 'שחור', color_hex: '#ff8800', icon: null });
    });

    test('no publish warning for an unpublished item', async ({ app, page }) => {
      await app.goto(`/items/${ID.bag5060}`);
      await tab(app, 'מפרט').click();
      await openField(app, 'צבע');
      await expect(page.getByRole('status').filter({ hasText: 'השינוי יופיע באתר' })).toHaveCount(0);
    });
  });

  test.describe('units tab', () => {
    test('shows the chain with factors to base and the display unit', async ({ app }) => {
      await app.goto(`/items/${ID.bag7590}`);
      await tab(app, 'יחידות מידה').click();
      const list = panel(app).getByRole('list').first();
      await expect(list.getByRole('listitem')).toHaveCount(3);
      await expect(list.getByRole('listitem').first()).toContainText('1 קרטון');
      await expect(list.getByRole('listitem').first()).toContainText('= 250 יח׳');
      await expect(list.getByRole('listitem').first()).toContainText('יחידת תצוגה');
      await expect(list.getByRole('listitem').last()).toContainText('יחידת הבסיס');
    });

    test('editing a factor warns and saves through PUT; undo restores it', async ({ app, api, page }) => {
      await app.goto(`/items/${ID.bag7590}`);
      await tab(app, 'יחידות מידה').click();
      await expect(panel(app)).not.toContainText('ישפיע על מסמכים חדשים בלבד');
      const f = await openField(app, 'כמה גלילים בקרטון');
      await expect(f).toHaveValue('10');
      await expect(panel(app)).toContainText('ישפיע על מסמכים חדשים בלבד');
      await f.fill('12');
      await f.press('Enter');
      const t = app.toast('יחידות המידה עודכנו');
      await expect(t).toBeVisible();
      const body = api.callsTo('PUT', `/items/${ID.bag7590}/units`)[0]!.body as { version: number; units: { uom_code: string; factor_to_parent: string | null }[] };
      expect(body.version).toBe(1);
      expect(body.units.find((u) => u.uom_code === 'carton')!.factor_to_parent).toBe('12');
      expect(body.units.find((u) => u.uom_code === 'unit')!.factor_to_parent).toBeNull();
      await expect(page.getByRole('button', { name: /^כמה גלילים בקרטון: 12 גלילים/ })).toBeVisible();
      await t.getByRole('button', { name: 'בטל' }).click();
      await expect(page.getByRole('button', { name: /^כמה גלילים בקרטון: 10 גלילים/ })).toBeVisible();
      const undo = api.callsTo('PUT', `/items/${ID.bag7590}/units`)[1]!.body as { version: number; units: { uom_code: string; factor_to_parent: string | null }[] };
      expect(undo.version).toBe(2);
      expect(undo.units.find((u) => u.uom_code === 'carton')!.factor_to_parent).toBe('10');
    });

    test('a failed save shows the server message', async ({ app, api }) => {
      await app.goto(`/items/${ID.bag7590}`);
      await tab(app, 'יחידות מידה').click();
      api.db.items.find((i) => i.id === ID.bag7590)!.version = 3;
      const f = await openField(app, 'כמה יח׳ בגליל');
      await f.fill('30');
      await f.press('Enter');
      await expect(app.toast('הרשומה שונתה בינתיים')).toBeVisible();
    });

    test('the converter converts between every unit', async ({ app, page }) => {
      await app.goto(`/items/${ID.bag7590}`);
      await tab(app, 'יחידות מידה').click();
      const out = panel(app).getByRole('list').last().getByRole('listitem');
      await expect(page.getByLabel('יחידה', { exact: true })).toHaveValue('carton');
      await expect(out.nth(0)).toContainText('קרטונים1');
      await expect(out.nth(1)).toContainText('גלילים10');
      await expect(out.nth(2)).toContainText('יח׳250');
      await page.getByLabel('כמות', { exact: true }).fill('5');
      await page.getByLabel('יחידה', { exact: true }).selectOption('roll');
      await expect(out.nth(0)).toContainText('קרטונים0.5');
      await expect(out.nth(1)).toContainText('גלילים5');
      await expect(out.nth(2)).toContainText('יח׳125');
    });
  });

  test.describe('reorder tab', () => {
    test('shows the values in display units and the computed suggestion', async ({ app, page }) => {
      await app.goto(`/items/${ID.bag7590}`);
      await tab(app, 'נקודת הזמנה').click();
      await expect(page.getByRole('button', { name: 'נקודת הזמנה: 10 קר׳. ערוך' })).toBeVisible();
      await expect(page.getByRole('button', { name: 'מלאי ביטחון: 2 קר׳. ערוך' })).toBeVisible();
      await expect(page.getByRole('button', { name: 'זמן אספקה מהספק: 7 ימים. ערוך' })).toBeVisible();
      await expect(panel(app)).toContainText('0.3 × 7 + 2 = 5 קרטונים');
    });

    test('"השתמש בערך המוצע" saves it; each field saves in base units', async ({ app, api, page }) => {
      await app.goto(`/items/${ID.bag7590}`);
      await tab(app, 'נקודת הזמנה').click();
      await page.getByRole('button', { name: 'השתמש בערך המוצע' }).click();
      await expect(app.toast('השינויים נשמרו')).toBeVisible();
      await expect(page.getByRole('button', { name: 'נקודת הזמנה: 5 קר׳. ערוך' })).toBeVisible();
      await expect(page.getByRole('button', { name: 'השתמש בערך המוצע' })).toBeDisabled();
      const ss = await openField(app, 'מלאי ביטחון');
      await ss.fill('3');
      await expect(panel(app)).toContainText('0.3 × 7 + 3 = 6 קרטונים'); // live while typing
      await ss.press('Enter');
      await expect(page.getByRole('button', { name: 'מלאי ביטחון: 3 קר׳. ערוך' })).toBeVisible();
      const lt = await openField(app, 'זמן אספקה מהספק');
      await lt.fill('9.6');
      await lt.press('Enter');
      await expect(page.getByRole('button', { name: 'זמן אספקה מהספק: 10 ימים. ערוך' })).toBeVisible();
      expect(api.callsTo('PATCH', `/items/${ID.bag7590}`).map((c) => c.body)).toEqual([
        { reorder_point: '1250', version: 1 },
        { safety_stock: '750', version: 2 },
        { lead_time_days: 10, version: 3 },
      ]);
    });

    test('lead time 0 asks for a lead time', async ({ app }) => {
      await app.goto(`/items/${ID.bag7590}`);
      await tab(app, 'נקודת הזמנה').click();
      await (await openField(app, 'זמן אספקה מהספק')).fill('0');
      await expect(panel(app)).toContainText('הזן זמן אספקה כדי שההצעה תהיה שימושית.');
    });

    test('the suggestion button is disabled when the suggestion is 0', async ({ app, page }) => {
      await app.goto(`/items/${ID.vest1}`);
      await tab(app, 'נקודת הזמנה').click();
      await expect(panel(app)).toContainText('= 0');
      await expect(page.getByRole('button', { name: 'השתמש בערך המוצע' })).toBeDisabled();
    });
  });

  test.describe('site tab', () => {
    test('unpublish and publish through the switch', async ({ app, api, page }) => {
      await app.goto(`/items/${ID.bag7590}`);
      await tab(app, 'אתר').click();
      const sw = page.getByRole('switch');
      await expect(sw).toHaveAttribute('aria-checked', 'true');
      await expect(panel(app)).toContainText('מוצג ללקוחות מאז');
      await sw.click();
      await expect(app.toast('המוצר הוסר מהאתר')).toBeVisible();
      await expect(sw).toHaveAttribute('aria-checked', 'false');
      await expect(panel(app)).toContainText('לא מוצג באתר');
      await sw.click();
      await expect(app.toast('המוצר פורסם באתר')).toBeVisible();
      await expect(sw).toHaveAttribute('aria-checked', 'true');
      expect(api.callsTo('POST', `/items/${ID.bag7590}/unpublish`)).toHaveLength(1);
      expect(api.callsTo('POST', `/items/${ID.bag7590}/publish`)).toHaveLength(1);
    });

    test('a failed toggle shows an error and keeps the state', async ({ app, api, page }) => {
      api.failNext({ method: 'POST', path: `/items/${ID.bag7590}/unpublish`, status: 409, body: { code: 'item.publish_blocked', message_he: 'אי אפשר להסיר כרגע', status: 409 } });
      await app.goto(`/items/${ID.bag7590}`);
      await tab(app, 'אתר').click();
      await page.getByRole('switch').click();
      await expect(app.toast('אי אפשר להסיר כרגע')).toBeVisible();
      await expect(page.getByRole('switch')).toHaveAttribute('aria-checked', 'true');
    });

    test('price tiers, or the fallback text', async ({ app }) => {
      await app.goto(`/items/${ID.bag7590}`);
      await tab(app, 'אתר').click();
      await expect(panel(app)).toContainText('מ-10 קרטונים');
      await expect(panel(app)).toContainText('120–140 ₪');
      await app.goto(`/items/${ID.bag5060}`);
      await tab(app, 'אתר').click();
      await expect(panel(app)).toContainText('מחיר לפי הצעה');
    });

    test('the site preview is a note, not a dead link, until the landing site exists', async ({ app, page }) => {
      await app.goto(`/items/${ID.bag7590}`);
      await tab(app, 'אתר').click();
      await expect(page.getByRole('link', { name: /תצוגה מקדימה באתר/ })).toHaveCount(0);
      await expect(page.locator('[data-site-preview-note]')).toHaveText('תצוגה מקדימה באתר תתאפשר כשאתר הנחיתה יעלה.');
    });
  });

  test.describe('history tab', () => {
    test('lists audit entries with field labels and from → to', async ({ app }) => {
      await app.goto(`/items/${ID.bag7590}`);
      await tab(app, 'היסטוריה').click();
      const entries = panel(app).getByRole('listitem');
      await expect(entries).toHaveCount(2);
      await expect(entries.nth(0)).toContainText('עודכן');
      await expect(entries.nth(0)).toContainText('נקודת הזמנה');
      await expect(entries.nth(0)).toContainText('2000');
      await expect(entries.nth(0)).toContainText('2500');
      await expect(entries.nth(1)).toContainText('נוצר');
      await expect(entries.nth(1)).toContainText('מפורסם באתר');
      await expect(entries.nth(1)).toContainText('לא');
    });

    test('an item with no audit says so', async ({ app }) => {
      await app.goto(`/items/${ID.vest1}`);
      await tab(app, 'היסטוריה').click();
      await expect(panel(app)).toContainText('אין שינויים רשומים למוצר.');
    });
  });

  test.describe('side card (xl)', () => {
    test('facts, last receipt and shipment links', async ({ app, api, page }) => {
      await app.goto(`/items/${ID.bag7590}`);
      const card = page.getByRole('complementary', { name: 'כרטיס המוצר' });
      // Category, SKU and barcode are in the header; the card does not repeat them.
      await expect(card).not.toContainText('BAG-75x90-28-LD');
      await expect(card).not.toContainText('7290000000017');
      await expect(card).toContainText('קבלה אחרונה');
      await expect(card).toContainText('1 קרטון = 10 גלילים');
      await expect(card).toContainText('1 גליל = 25 יח׳');
      await expect(card).toContainText('7 ימים');
      await card.getByRole('link').nth(1).click();
      const id = api.db.docs.find((d) => d.display_number === 'SHP-000002')!.id;
      await expect(page).toHaveURL(new RegExp(`/documents/${id}$`));
    });

    test("ITEM-1: each block's pencil opens its tab with the first field in edit mode", async ({ app, page }) => {
      await app.goto(`/items/${ID.bag7590}`);
      const card = page.getByRole('complementary', { name: 'כרטיס המוצר' });
      for (const name of ['עריכה יחידות', 'עריכה הזמנת מספק']) {
        const b = card.getByRole('button', { name });
        await expect(b).toContainText('עריכה'); // ADM-P1-6: visible text, not an icon alone
        const box = await b.boundingBox();
        expect(box!.height).toBeGreaterThanOrEqual(32);
        expect(box!.width).toBeGreaterThanOrEqual(32);
      }
      await card.getByRole('button', { name: 'עריכה יחידות' }).click();
      await expect(tab(app, 'יחידות מידה')).toHaveAttribute('aria-selected', 'true');
      await expect(page.getByLabel('כמה גלילים בקרטון', { exact: true })).toBeFocused();
      await card.getByRole('button', { name: 'עריכה הזמנת מספק' }).click();
      await expect(tab(app, 'נקודת הזמנה')).toHaveAttribute('aria-selected', 'true');
      await expect(page.getByRole('textbox', { name: 'נקודת הזמנה', exact: true })).toBeFocused();
    });

    test('single-unit items have no units section', async ({ app, page }) => {
      await app.goto(`/items/${ID.vest1}`);
      await expect(page.getByRole('complementary', { name: 'כרטיס המוצר' }).getByRole('button', { name: 'עריכה יחידות' })).toHaveCount(0);
    });
  });

  test.describe('prev / next (ITEM-5)', () => {
    const list = [ID.bag5060, ID.bag7590, ID.bag100];
    const seed = (app: App, from?: string) =>
      app.page.addInitScript(
        ([ids, f]) => {
          if (!sessionStorage.getItem('pplus.items.nav.v1')) sessionStorage.setItem('pplus.items.nav.v1', JSON.stringify({ ids, from: f }));
        },
        [list, from] as const,
      );

    test('no list → no arrows', async ({ app, page }) => {
      await app.goto(`/items/${ID.bag7590}`);
      await expect(page.getByRole('navigation', { name: 'ניווט בין מוצרים' })).toHaveCount(0);
    });

    test('arrows and J / K follow the list the person came from', async ({ app, page }) => {
      await seed(app, '/items?q=שקית');
      await app.goto(`/items/${ID.bag7590}`);
      const nav = page.getByRole('navigation', { name: 'ניווט בין מוצרים' });
      await expect(nav).toContainText('2 מתוך 3');
      await nav.getByRole('button', { name: 'המוצר הבא (J)' }).click();
      await expect(page).toHaveURL(new RegExp(`/items/${ID.bag100}$`));
      await expect(nav).toContainText('3 מתוך 3');
      await expect(nav.getByRole('button', { name: 'המוצר הבא (J)' })).toBeDisabled();
      await page.keyboard.press('k');
      await expect(page).toHaveURL(new RegExp(`/items/${ID.bag7590}$`));
      await page.keyboard.press('k');
      await expect(page).toHaveURL(new RegExp(`/items/${ID.bag5060}$`));
      // Keys work once the item has loaded (its first visit fetches it).
      await expect(nav).toContainText('1 מתוך 3');
      await page.keyboard.press('j');
      await expect(page).toHaveURL(new RegExp(`/items/${ID.bag7590}$`));
      // The breadcrumb returns to the filtered list.
      await page.locator('main header').first().getByRole('link', { name: /^מוצרים/ }).click();
      await expect(page).toHaveURL(/\/items\?q=/);
    });

    test('an item outside the list hides the arrows; J typed in a field does nothing', async ({ app, page }) => {
      await seed(app);
      await app.goto(`/items/${ID.vest1}`);
      await expect(page.getByRole('navigation', { name: 'ניווט בין מוצרים' })).toHaveCount(0);
      await app.goto(`/items/${ID.bag7590}`);
      await expect(page.getByRole('navigation', { name: 'ניווט בין מוצרים' })).toBeVisible();
      await tab(app, 'מפרט').click();
      const color = await openField(app, 'צבע');
      await color.press('j');
      await expect(page).toHaveURL(new RegExp(`/items/${ID.bag7590}$`));
    });
  });
  test.describe('UI review fixes', () => {
    test('runway dates carry the year', async ({ app, page }) => {
      await app.goto(`/items/${ID.bag7590}`);
      const cover = page.getByRole('region', { name: 'כמה זמן המלאי יחזיק' });
      await expect(cover).toContainText(/הזמן מהספק עד\s*\d{1,2}\.\d{1,2}\.\d{4}/);
      await expect(cover).toContainText(/נגמר בערך ב-\s*\d{1,2}\.\d{1,2}\.\d{4}/);
    });

    test('phone: stock leads the header and the tab strip shows a scroll cue', async ({ app, page }) => {
      test.skip((page.viewportSize()?.width ?? 1280) >= 768, 'phone only');
      await app.goto(`/items/${ID.bag7590}`);
      const head = page.locator('main header').first();
      const stock = head.locator('[data-header-stock]');
      await expect(stock).toContainText('זמין');
      const sku = head.getByText('BAG-75x90-28-LD');
      const a = await stock.boundingBox();
      const b = await sku.boundingBox();
      expect(a!.y).toBeLessThan(b!.y);
      await expect(page.locator('[data-tabs-more]')).toBeVisible();
    });
  });
});
