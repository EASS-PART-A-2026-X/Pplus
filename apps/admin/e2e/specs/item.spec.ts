import { expect, ID, test, type App } from '../fixtures';

const tab = (app: App, name: string) => app.page.getByRole('tab', { name, exact: true });
const panel = (app: App) => app.page.getByRole('tabpanel');

test.describe('item page', () => {
  test.describe('header', () => {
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
      ['תקן יתרה', new RegExp(`/adjustments/new\\?item=${ID.bag7590}$`)],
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

    test('an unknown id shows the error without retrying 4xx', async ({ app, api, page }) => {
      await app.goto('/items/item-missing');
      await expect(page.getByRole('alert')).toContainText('הרשומה לא נמצאה');
      expect(api.callsTo('GET', '/items/item-missing')).toHaveLength(1);
      await page.getByRole('button', { name: 'נסה שוב' }).click();
      await expect.poll(() => api.callsTo('GET', '/items/item-missing').length).toBe(2);
    });
  });

  test('KPIs: stock figures, days of cover, reorder point', async ({ app, page }) => {
    await app.goto(`/items/${ID.bag7590}`);
    await expect(page.getByRole('button', { name: /^במלאי: 30 קרטונים/ }).first()).toBeVisible();
    await expect(page.getByRole('button', { name: /^משוריין: 0 קרטונים/ }).first()).toBeVisible();
    await expect(page.getByRole('button', { name: /^זמין: 30 קרטונים/ }).first()).toBeVisible();
    const main = page.locator('main');
    await expect(main).toContainText('מספיק לפי 0.3 קר׳ ליום');
    await expect(main).toContainText('90ימים');
    await expect(main).toContainText('10קרטונים');
  });

  test('KPIs: no shipments → no days of cover', async ({ app, page }) => {
    await app.goto(`/items/${ID.vest1}`);
    await expect(page.locator('main')).toContainText('אין יציאות ב-30 יום');
  });

  test('all six tabs switch', async ({ app }) => {
    await app.goto(`/items/${ID.bag7590}`);
    const expected: [string, string][] = [
      ['מפרט', 'שמור מפרט'],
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
      const level = app.page.getByRole('radio', { name: 'רמת מלאי' });
      const flow = app.page.getByRole('radio', { name: 'כניסות ויציאות' });
      await expect(level).toHaveAttribute('aria-checked', 'true');
      await expect(panel(app)).toContainText('רמת המלאי ב-90 הימים האחרונים');
      await flow.click();
      await expect(flow).toHaveAttribute('aria-checked', 'true');
      await expect(panel(app)).toContainText('כניסות ויציאות ב-90 הימים האחרונים');
      await expect(panel(app)).toContainText('נכנס 40 קר׳');
      await expect(panel(app)).toContainText('יצא 10 קר׳');
      await level.click();
      await expect(panel(app)).toContainText('הקו המקווקו הוא נקודת ההזמנה');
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

    test('"הצג עוד" reveals more moves', async ({ app, api }) => {
      for (let i = 0; i < 25; i++) {
        const d = api.db.draft('adjustment', { reason: 'count_error', occurred_at: new Date(Date.now() - (i + 1) * 3_600_000).toISOString(), lines: [{ item_id: ID.vest2, qty: 1, uom_code: 'unit' }] });
        api.db.post(d, d.occurred_at);
      }
      await app.goto(`/items/${ID.vest2}`);
      const rows = panel(app).locator('tbody tr');
      await expect(rows).toHaveCount(20);
      await panel(app).getByRole('button', { name: 'הצג עוד (8)' }).click();
      await expect(rows).toHaveCount(28);
      await expect(panel(app).getByRole('button', { name: /הצג עוד/ })).toHaveCount(0);
    });

    test('no moves → empty state', async ({ app, api }) => {
      api.db.moves = api.db.moves.filter((m) => m.item_id !== ID.vest1);
      await app.goto(`/items/${ID.vest1}`);
      await expect(panel(app)).toContainText('אין תנועות ב-90 הימים האחרונים');
    });
  });

  test.describe('spec tab', () => {
    test('save is enabled only when dirty; cancel restores', async ({ app, page }) => {
      await app.goto(`/items/${ID.bag7590}`);
      await tab(app, 'מפרט').click();
      const save = page.getByRole('button', { name: 'שמור מפרט' });
      await expect(save).toBeDisabled();
      await expect(page.getByLabel('שם', { exact: true })).toHaveValue('שקית אשפה 75×90 ס״מ, 28 מיקרון, LD שחורה');
      await page.getByLabel('צבע', { exact: true }).fill('כחול');
      await expect(save).toBeEnabled();
      // Published item: warn that the site changes too.
      await expect(page.getByRole('status')).toContainText('השינוי יופיע באתר');
      await page.getByRole('button', { name: 'בטל שינויים' }).click();
      await expect(page.getByLabel('צבע', { exact: true })).toHaveValue('שחור');
      await expect(save).toBeDisabled();
    });

    test('saves every field, blank → null, with the version', async ({ app, api, page }) => {
      await app.goto(`/items/${ID.bag7590}`);
      await tab(app, 'מפרט').click();
      await page.getByLabel('שם באנגלית').fill('');
      await page.getByLabel('קטגוריה').selectOption('cat-vest');
      await page.getByLabel('ברקוד').fill('7290000000099');
      await page.getByLabel('רוחב').fill('80');
      await page.getByLabel('אורך').fill('100');
      await page.getByLabel('עובי').fill('30');
      await page.getByLabel('נפח').fill('120');
      await page.getByLabel('חומר').fill('HDPE');
      await page.getByLabel('צבע', { exact: true }).fill('כחול');
      await page.getByLabel('תכולה ממוחזרת').fill('30');
      await page.getByRole('button', { name: 'שמור מפרט' }).click();
      await expect(app.toast('השינויים נשמרו')).toBeVisible();
      const body = api.callsTo('PATCH', `/items/${ID.bag7590}`)[0]!.body as Record<string, unknown>;
      expect(body).toMatchObject({
        version: 1,
        name_en: null,
        category_id: 'cat-vest',
        barcode: '7290000000099',
        spec: { size_w_cm: '80', size_h_cm: '100', micron: '30', volume_l: '120', material: 'HDPE', color: 'כחול', recycled_pct: '30' },
      });
      await expect(page.getByRole('button', { name: 'שמור מפרט' })).toBeDisabled();
    });

    test('a version conflict reports it and reloads the item', async ({ app, api, page }) => {
      await app.goto(`/items/${ID.bag7590}`);
      await tab(app, 'מפרט').click();
      api.db.items.find((i) => i.id === ID.bag7590)!.version = 7; // someone else saved
      await page.getByLabel('צבע', { exact: true }).fill('אדום');
      await page.getByRole('button', { name: 'שמור מפרט' }).click();
      await expect(app.toast('הרשומה שונתה בינתיים')).toBeVisible();
      await expect.poll(() => api.callsTo('GET', `/items/${ID.bag7590}`).length).toBeGreaterThan(1);
    });

    test('icon and colour pickers redraw the preview and save icon + color_hex', async ({ app, api, page }) => {
      await app.goto(`/items/${ID.bag7590}`);
      await tab(app, 'מפרט').click();
      const look = page.getByRole('region', { name: 'מראה המוצר' });
      const preview = look.locator('figure svg[data-icon]');
      // No icon saved: guessed from the category (trash bags → drawstring), sticker shows the size.
      await expect(preview).toHaveAttribute('data-icon', 'drawstring');
      await expect(look.locator('figure [data-sticker]')).toContainText('75×90');
      await look.getByRole('radio', { name: 'שקית ידיות' }).click();
      await expect(preview).toHaveAttribute('data-icon', 'handle');
      await look.getByRole('radio', { name: 'כחול' }).click();
      await expect(page.getByLabel('צבע', { exact: true })).toHaveValue('כחול');
      // Size changes resize the drawing live.
      const before = Number(await preview.getAttribute('height'));
      await page.getByLabel('אורך').fill('140');
      await expect.poll(async () => Number(await preview.getAttribute('height'))).toBeGreaterThan(before);
      await page.getByRole('button', { name: 'שמור מפרט' }).click();
      await expect(app.toast('השינויים נשמרו')).toBeVisible();
      const body = api.callsTo('PATCH', `/items/${ID.bag7590}`)[0]!.body as { spec: Record<string, unknown> };
      expect(body.spec).toMatchObject({ icon: 'handle', color: 'כחול', color_hex: '#1f5fa8', size_h_cm: '140' });
    });

    test('a custom colour sets only color_hex and keeps the colour name', async ({ app, api, page }) => {
      await app.goto(`/items/${ID.bag7590}`);
      await tab(app, 'מפרט').click();
      await page.getByLabel('צבע אחר').fill('#ff8800');
      await expect(page.getByText('#ff8800')).toBeVisible();
      await page.getByRole('button', { name: 'שמור מפרט' }).click();
      await expect(app.toast('השינויים נשמרו')).toBeVisible();
      const body = api.callsTo('PATCH', `/items/${ID.bag7590}`)[0]!.body as { spec: Record<string, unknown> };
      expect(body.spec).toMatchObject({ color: 'שחור', color_hex: '#ff8800', icon: null });
    });

    test('no publish warning for an unpublished item', async ({ app, page }) => {
      await app.goto(`/items/${ID.bag5060}`);
      await tab(app, 'מפרט').click();
      await page.getByLabel('צבע', { exact: true }).fill('לבן');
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

    test('editing a factor warns and saves through PUT', async ({ app, api, page }) => {
      await app.goto(`/items/${ID.bag7590}`);
      await tab(app, 'יחידות מידה').click();
      const f = page.getByLabel('כמה גלילים בקרטון');
      await expect(f).toHaveValue('10');
      await expect(page.getByRole('button', { name: 'שמור יחידות מידה' })).toHaveCount(0);
      await f.fill('12');
      await expect(panel(app)).toContainText('ישפיע על מסמכים חדשים בלבד');
      await page.getByRole('button', { name: 'שמור יחידות מידה' }).click();
      await expect(app.toast('יחידות המידה עודכנו')).toBeVisible();
      const body = api.callsTo('PUT', `/items/${ID.bag7590}/units`)[0]!.body as { version: number; units: { uom_code: string; factor_to_parent: string | null }[] };
      expect(body.version).toBe(1);
      expect(body.units.find((u) => u.uom_code === 'carton')!.factor_to_parent).toBe('12');
      expect(body.units.find((u) => u.uom_code === 'unit')!.factor_to_parent).toBeNull();
    });

    test('a failed save shows the server message', async ({ app, api, page }) => {
      await app.goto(`/items/${ID.bag7590}`);
      await tab(app, 'יחידות מידה').click();
      api.db.items.find((i) => i.id === ID.bag7590)!.version = 3;
      await page.getByLabel('כמה יח׳ בגליל').fill('30');
      await page.getByRole('button', { name: 'שמור יחידות מידה' }).click();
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
      await expect(page.getByRole('textbox', { name: 'נקודת הזמנה', exact: true })).toHaveValue('10');
      await expect(page.getByLabel('מלאי ביטחון')).toHaveValue('2');
      await expect(page.getByLabel('זמן אספקה מהספק')).toHaveValue('7');
      await expect(panel(app)).toContainText('0.3 × 7 + 2 = 5 קרטונים');
    });

    test('"השתמש בערך המוצע" fills the field; save converts to base units', async ({ app, api, page }) => {
      await app.goto(`/items/${ID.bag7590}`);
      await tab(app, 'נקודת הזמנה').click();
      await page.getByRole('button', { name: 'השתמש בערך המוצע' }).click();
      await expect(page.getByRole('textbox', { name: 'נקודת הזמנה', exact: true })).toHaveValue('5');
      await page.getByLabel('מלאי ביטחון').fill('3');
      await page.getByLabel('זמן אספקה מהספק').fill('9.6');
      await page.getByRole('button', { name: 'שמור נקודת הזמנה' }).click();
      await expect(app.toast('השינויים נשמרו')).toBeVisible();
      expect(api.callsTo('PATCH', `/items/${ID.bag7590}`)[0]!.body).toEqual({ reorder_point: '1250', safety_stock: '750', lead_time_days: 10, version: 1 });
    });

    test('lead time 0 asks for a lead time', async ({ app, page }) => {
      await app.goto(`/items/${ID.bag7590}`);
      await tab(app, 'נקודת הזמנה').click();
      await page.getByLabel('זמן אספקה מהספק').fill('0');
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

    test('the site preview link is disabled', async ({ app, page }) => {
      await app.goto(`/items/${ID.bag7590}`);
      await tab(app, 'אתר').click();
      const link = page.getByRole('link', { name: /תצוגה מקדימה באתר/ });
      await expect(link).toHaveAttribute('aria-disabled', 'true');
      await link.dispatchEvent('click'); // Playwright refuses to click aria-disabled; the app must ignore it too
      await expect(page).not.toHaveURL(/#$/);
      await expect(page).toHaveURL(new RegExp(`/items/${ID.bag7590}$`));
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
      await expect(card).toContainText('שקיות אשפה');
      await expect(card).toContainText('1 קרטון = 10 גלילים');
      await expect(card).toContainText('1 גליל = 25 יח׳');
      await expect(card).toContainText('7 ימים');
      await card.getByRole('link').nth(1).click();
      const id = api.db.docs.find((d) => d.display_number === 'SHP-000002')!.id;
      await expect(page).toHaveURL(new RegExp(`/documents/${id}$`));
    });

    test('"מחשבון" and "עריכה" switch tabs', async ({ app, page }) => {
      await app.goto(`/items/${ID.bag7590}`);
      const card = page.getByRole('complementary', { name: 'כרטיס המוצר' });
      await card.getByRole('button', { name: 'מחשבון' }).click();
      await expect(tab(app, 'יחידות מידה')).toHaveAttribute('aria-selected', 'true');
      await card.getByRole('button', { name: 'עריכה' }).click();
      await expect(tab(app, 'נקודת הזמנה')).toHaveAttribute('aria-selected', 'true');
    });

    test('single-unit items have no units section', async ({ app, page }) => {
      await app.goto(`/items/${ID.vest1}`);
      await expect(page.getByRole('complementary', { name: 'כרטיס המוצר' }).getByRole('button', { name: 'מחשבון' })).toHaveCount(0);
    });
  });
});
