import { CAT, expect, ID, LOC, problem, test, type App } from '../fixtures';

/*
 * Gaps found in the UI audit (docs/design/05-ux-roadmap.md): capability gating, transfers, cancel,
 * partner prefill, honest error states on Today, the items list past one page, rules validation,
 * editing adjustment reasons and partial failures in bulk actions.
 */

// The line's item picker: "בחר מוצר" while empty, "מוצר: <name>" once chosen (not the row's "ערוך פריסת מוצר" button).
const picker = (app: App, n = 1) =>
  app.page.locator('table tbody tr').nth(n - 1).getByRole('button', { name: /^(בחר מוצר$|מוצר:)/ });
const footer = (app: App) => app.page.getByRole('region', { name: 'פעולות המסמך' });

test.describe('capability gating', () => {
  test('suppliers off: no nav entry, no palette entry, and the route explains itself', async ({ app, api, page }) => {
    api.db.capabilities = api.db.capabilities.filter((c) => c !== 'suppliers');
    await app.goto('/today');
    await expect(app.sidebar().getByRole('link', { name: 'לקוחות' })).toBeVisible();
    await expect(app.sidebar().getByRole('link', { name: 'ספקים' })).toHaveCount(0);

    await page.keyboard.press('Control+k');
    await page.keyboard.type('ספקים');
    await expect(page.getByRole('option', { name: /^ספקים/ })).toHaveCount(0);
    await page.keyboard.press('Escape');

    await app.goto('/suppliers');
    await expect(app.heading()).toHaveText('המסך „ספקים” כבוי');
    await expect(page.getByRole('link', { name: 'להדלקה בהגדרות' })).toHaveAttribute('href', '/settings/profile#cap-suppliers');
  });

  test('locations off: no transfers in the nav or the New menu', async ({ app, page }) => {
    await app.goto('/today');
    await expect(app.sidebar().getByRole('link', { name: 'העברות' })).toHaveCount(0);
    await page.getByRole('button', { name: 'חדש' }).click();
    await expect(page.getByRole('menuitem', { name: /העברה/ })).toHaveCount(0);
  });
});

test.describe('transfers', () => {
  test.beforeEach(({ api }) => {
    api.db.capabilities.push('locations');
    api.db.locations.push({ id: 'loc-b', name: 'מחסן משני', kind: 'internal', is_default: false, is_system: false, parent_id: null } as never);
  });

  test('create, autosave and post a transfer; the list shows its route', async ({ app, api, page }) => {
    await app.goto('/today');
    await app.sidebar().getByRole('link', { name: 'העברות' }).click();
    await expect(app.heading()).toHaveText('העברות');
    await page.getByRole('button', { name: 'העברה חדשה' }).first().click();
    await expect(app.heading()).toHaveText('העברה חדשה');

    await page.getByLabel('מאיפה').selectOption(LOC.main);
    // The destination cannot be the source.
    await expect(page.getByLabel('לאן').locator(`option[value="${LOC.main}"]`)).toBeDisabled();
    await page.getByLabel('לאן').selectOption('loc-b');
    await app.pickItem(picker(app), 'BAG-50');
    await page.getByLabel('כמות בשורה 1', { exact: true }).fill('2');

    await expect.poll(() => api.callsTo('POST', '/transfers').length).toBe(1);
    const sent = api.callsTo('POST', '/transfers')[0]!.body as { lines: { location_from_id: string; location_to_id: string }[] };
    expect(sent.lines[0]).toMatchObject({ location_from_id: LOC.main, location_to_id: 'loc-b' });

    const before = api.db.items.find((i) => i.id === ID.bag5060)!.on_hand;
    await footer(app).getByRole('button', { name: 'רשום העברה' }).click();
    await app.dialog('רשום העברה?').getByRole('button', { name: /^רשום העברה/ }).click();
    await expect(app.toast(/העברה TRF-000001 נרשמה/)).toBeVisible();
    expect(api.db.items.find((i) => i.id === ID.bag5060)!.on_hand).toBe(before);

    await app.goto('/transfers');
    await expect(app.rows().first()).toContainText('TRF-000001');
    await expect(app.rows().first()).toContainText('מחסן ראשי ← מחסן משני');
  });

  test('a draft with a different route per line keeps both routes when edited', async ({ app, api, page }) => {
    api.db.locations.push({ id: 'loc-c', name: 'מחסן שלישי', kind: 'internal', is_default: false, is_system: false, parent_id: null } as never);
    const d = api.db.draft('transfer', {
      lines: [
        { item_id: ID.bag5060, qty: '1', uom_code: 'roll', location_from_id: LOC.main, location_to_id: 'loc-b' },
        { item_id: ID.bag7590, qty: '1', uom_code: 'carton', location_from_id: 'loc-b', location_to_id: 'loc-c' },
      ],
    });
    await app.goto(`/documents/${d.id}`);
    await expect(page.locator('[data-mixed-routes]')).toBeVisible();
    await page.getByLabel('כמות בשורה 1', { exact: true }).fill('2');
    await expect.poll(() => api.callsTo('PATCH', `/documents/${d.id}`).length).toBeGreaterThan(0);
    const body = api.callsTo('PATCH', `/documents/${d.id}`).at(-1)!.body as { lines: { location_from_id: string; location_to_id: string }[] };
    expect(body.lines.map((l) => `${l.location_from_id}>${l.location_to_id}`)).toEqual([`${LOC.main}>loc-b`, 'loc-b>loc-c']);
  });

  test('the same source and destination is refused before any request', async ({ app, api, page }) => {
    await app.goto('/transfers/new');
    await page.getByLabel('מאיפה').selectOption(LOC.main);
    await app.pickItem(picker(app), 'BAG-50');
    await page.getByLabel('כמות בשורה 1', { exact: true }).fill('2');
    await footer(app).getByRole('button', { name: 'רשום העברה' }).click();
    await expect(app.toast('בחר לאן הסחורה עוברת')).toBeVisible();
    expect(api.callsTo('POST', '/transfers')).toHaveLength(0);
  });
});

test.describe('documents', () => {
  test('an approved document can be cancelled; stock does not move', async ({ app, api, page }) => {
    api.db.rules.require_approval_before_post = true;
    const d = api.db.draft('receipt', { partner: ID.plastopack, lines: [{ item_id: ID.bag5060, qty: '3', uom_code: 'roll' }] });
    d.status = 'approved';
    const before = api.db.items.find((i) => i.id === ID.bag5060)!.on_hand;
    await app.goto(`/documents/${d.id}`);
    await footer(app).getByRole('button', { name: 'בטל מסמך' }).click();
    await app.dialog('לבטל את המסמך?').getByRole('button', { name: 'בטל מסמך' }).click();
    await expect(app.toast('קבלה בוטלה. המלאי לא השתנה.')).toBeVisible();
    expect(api.callsTo('POST', `/documents/${d.id}/cancel`)).toHaveLength(1);
    expect(d.status).toBe('cancelled');
    expect(api.db.items.find((i) => i.id === ID.bag5060)!.on_hand).toBe(before);
    await expect(page.getByText('בוטל', { exact: true }).first()).toBeVisible();
  });

  test('"משלוח ללקוח" on a customer opens a shipment for that customer', async ({ app, page }) => {
    await app.goto(`/customers/${ID.holon}`);
    // The customer page opens the quick-shipment panel for this customer (quick-shipment.spec.ts covers the panel).
    await page.getByRole('button', { name: 'משלוח ללקוח' }).click();
    await expect(app.dialog('עיריית חולון')).toBeVisible();
    await expect(page).toHaveURL(new RegExp(`/customers/${ID.holon}$`));
  });

  test('/shipments/new?partner= opens a shipment for that customer', async ({ app, page }) => {
    await app.goto(`/shipments/new?partner=${ID.holon}`);
    await expect(page.getByRole('combobox', { name: /^לקוח/ })).toHaveValue(ID.holon);
  });
});

test.describe('today', () => {
  test('a failed moves request shows an error with retry, not an endless skeleton', async ({ app, api, page }) => {
    api.failNext({ method: 'GET', path: '/moves', status: 500, times: 3 });
    await app.goto('/today');
    const stock = page.locator('section', { has: page.locator('#stock') });
    await expect(stock.getByRole('alert')).toBeVisible();
    await stock.getByRole('button', { name: /נסה שוב/ }).click();
    await expect(stock.locator('table, [data-testid="stock-cards"]')).toBeVisible();
  });

  test('a failed documents request is an error, not "no documents yet"', async ({ app, api, page }) => {
    api.failNext({ method: 'GET', path: '/documents', status: 500, times: 3, when: (c) => c.query.status === 'posted' });
    await app.goto('/today');
    const feed = page.locator('section', { has: page.locator('#feed') });
    await expect(feed.getByRole('alert')).toBeVisible();
    await expect(feed.getByText('עוד לא נרשם אף מסמך.')).toHaveCount(0);
  });
});

test.describe('items', () => {
  test('a catalog over one page of 200 is listed whole', async ({ app, api }) => {
    const base = api.db.items.find((i) => i.id === ID.bag5060)!;
    for (let n = 0; n < 230; n++)
      api.db.addItem({
        id: `item-bulk-${n}`,
        sku: `BULK-${String(n).padStart(3, '0')}`,
        name_he: `מוצר בדיקה ${n}`,
        category_id: CAT.trash,
        units: base.units,
        display_uom_code: base.display_uom_code,
        reorder_point: '0',
      });
    await app.goto('/items');
    await expect.poll(() => api.callsTo('GET', '/items').some((c) => c.query.cursor === '200')).toBe(true);
    await expect(app.page.getByText(/^\d+ מוצרים/).first()).toContainText(String(api.db.items.filter((i) => i.is_active).length));
  });

  test('bulk deactivate: one failure is reported, the rest are done and can be undone', async ({ app, api, page }) => {
    api.failNext({ method: 'PATCH', path: `/items/${ID.bag5060}`, status: 409, body: problem(409, 'version.conflict', 'המוצר שונה בינתיים') });
    await app.goto('/items');
    await page.getByRole('checkbox', { name: 'בחר שקית אשפה 75×90 ס״מ' }).check();
    await page.getByRole('checkbox', { name: 'בחר שקית אשפה 50×60 ס״מ' }).check();
    await page.getByRole('toolbar', { name: 'פעולות על הבחירה' }).getByRole('button', { name: 'השבת' }).click();
    await expect(app.toast(/מוצר אחד לא עודכן/)).toBeVisible();
    await expect(app.toast('מוצר אחד הושבת')).toBeVisible();
    expect(api.db.items.find((i) => i.id === ID.bag7590)!.is_active).toBe(false);
    expect(api.db.items.find((i) => i.id === ID.bag5060)!.is_active).toBe(true);
  });
});

test.describe('settings', () => {
  test('rules: an out-of-range VAT blocks saving with a message', async ({ app, api, page }) => {
    await app.goto('/settings/rules');
    await page.getByLabel('מע״מ').fill('150');
    await expect(page.locator('[data-rule-error="vat_rate"]')).toHaveText('אחוז בין 0 ל-100');
    await expect(page.getByRole('button', { name: 'שמור כללים' })).toBeDisabled();
    await page.getByLabel('מע״מ').fill('17');
    await page.getByRole('button', { name: 'שמור כללים' }).click();
    await expect(app.toast('הכללים נשמרו')).toBeVisible();
    expect(api.callsTo('PATCH', '/tenant/rules')).toHaveLength(1);
  });

  test('adjustment reasons can be renamed; the code stays fixed', async ({ app, api, page }) => {
    await app.goto('/settings/reasons');
    const first = api.db.reasons[0]!;
    await page.getByRole('button', { name: `ערוך ${first.name_he}` }).click();
    const dlg = app.dialog('עריכת סיבת התאמה');
    await expect(dlg.getByLabel('קוד')).toBeDisabled();
    await dlg.getByLabel('שם').fill('שם חדש לסיבה');
    await dlg.getByRole('button', { name: 'שמור' }).click();
    await expect(app.toast('הסיבה עודכנה')).toBeVisible();
    expect(api.callsTo('PATCH', `/adjustment-reasons/${first.code}`)[0]!.body).toMatchObject({ name_he: 'שם חדש לסיבה' });
  });
});
