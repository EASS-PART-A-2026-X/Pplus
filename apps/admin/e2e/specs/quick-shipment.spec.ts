import { daysAgo } from '../mock/db';
import { expect, ID, problem, test, type App } from '../fixtures';
import type { MockApi } from '../mock/server';

/** Holon at a steady 15-day pace (40, 25, 10 days ago): the next order is due within the week. */
function holonOnRhythm(api: MockApi) {
  for (const d of [40, 25]) {
    const s = api.db.draft('shipment', { partner: ID.holon, occurred_at: daysAgo(d), lines: [{ item_id: ID.bag7590, qty: 2, uom_code: 'carton' }] });
    api.db.post(s, daysAgo(d));
  }
}

const panel = (app: App, name: string | RegExp) => app.dialog(name);
const lines = (app: App) => app.page.getByRole('list', { name: 'שורות המשלוח' }).getByRole('listitem');

test.describe('quick shipment from the customers list', () => {
  test('rhythm strip on a row with a rhythm, a caption on the rest; the due lane lists who is due, most urgent first', async ({ app, api, page }) => {
    holonOnRhythm(api);
    await app.goto('/customers');
    await expect(page.getByRole('columnheader', { name: 'קצב משלוחים' })).toBeVisible();
    const holon = app.rows().filter({ hasText: 'עיריית חולון' });
    await expect(holon.getByRole('img', { name: /קצב משלוחים: כל ~15 ימים, צפוי (בעוד|להזמין)/ })).toBeVisible();
    // One shipment is not a rhythm yet: a plain caption instead of the strip.
    const sheba = app.rows().filter({ hasText: 'מרכז רפואי שיבא' });
    await expect(sheba.getByTestId('rhythm')).toHaveText('משלוח אחד, עוד אין קצב');
    await expect(sheba.getByRole('img', { name: /^קצב משלוחים/ })).toHaveCount(0);

    const lane = page.getByRole('region', { name: 'מי צריך משלוח עכשיו' });
    await expect(lane.getByRole('listitem')).toHaveCount(1);
    await expect(lane.getByRole('listitem').first()).toContainText('עיריית חולון');
    await lane.getByRole('button', { name: 'הכן משלוח לעיריית חולון' }).click();
    await expect(panel(app, 'עיריית חולון')).toBeVisible();
  });

  test('the due lane hides while searching or filtering', async ({ app, api, page }) => {
    holonOnRhythm(api);
    await app.goto('/customers');
    const lane = page.getByRole('region', { name: 'מי צריך משלוח עכשיו' });
    await expect(lane).toBeVisible();
    await page.getByLabel('סינון לפי שם').fill('חולון');
    await expect(lane).toHaveCount(0);
  });

  test('tap what they usually take, post: one request to create, one to post, then the result', async ({ app, api, page }) => {
    await app.goto('/customers');
    await page.getByRole('button', { name: 'משלוח לעיריית חולון' }).click();
    const p = panel(app, 'עיריית חולון');
    await expect(p).toBeVisible();
    // The finder has focus, ready for a scan.
    await expect(p.getByRole('combobox', { name: 'הוסף מוצר למשלוח' })).toBeFocused();
    // Last shipment (6 cartons, 25 rolls, 200 units) as tiles.
    const tile = p.getByRole('list', { name: 'מה שהם לוקחים בדרך כלל' }).getByRole('button', { name: /שקית אשפה 75×90/ });
    await expect(tile).toContainText('בפעם הקודמת: 6 קרטונים');
    await tile.click();
    await expect(tile).toHaveAttribute('aria-pressed', 'true');
    await expect(lines(app)).toHaveCount(1);
    await p.getByRole('button', { name: 'הוסף אחד' }).click();
    await expect(p.getByRole('textbox', { name: /כמות של שקית אשפה 75×90/ })).toHaveValue('7');
    await expect(lines(app).first()).toContainText('אחרי המשלוח יישארו');
    await expect(p).toContainText('מוצר אחד, 7 קרטונים');

    await p.getByRole('button', { name: /רשום משלוח/ }).click();
    await expect(app.dialog().getByRole('heading', { name: 'המשלוח נרשם' })).toBeVisible();
    const create = api.callsTo('POST', '/shipments');
    expect(create).toHaveLength(1);
    expect(create[0]!.body).toMatchObject({
      customer_id: ID.holon,
      external_ref: null,
      notes: null,
      lines: [{ item_id: ID.bag7590, qty: '7', uom_code: 'carton', note: null }],
    });
    expect(api.callsTo('POST', /\/documents\/[^/]+\/post$/)).toHaveLength(1);
    await expect(app.dialog().getByRole('link', { name: 'פתח להדפסה' })).toHaveAttribute('href', /\/documents\//);
  });

  test('"כמו המשלוח הקודם" adds the whole last shipment, once', async ({ app, page }) => {
    await app.goto('/customers');
    await page.getByRole('button', { name: 'משלוח לעיריית חולון' }).click();
    const p = panel(app, 'עיריית חולון');
    const again = p.getByRole('button', { name: 'כמו המשלוח הקודם' });
    await again.click();
    await expect(lines(app)).toHaveCount(3);
    await expect(again).toBeDisabled();
  });

  test('"משלוח חדש" asks who it is for; keyboard all the way to a line', async ({ app, page }) => {
    await app.goto('/customers');
    await page.getByRole('button', { name: 'משלוח חדש' }).click();
    const pick = panel(app, 'למי שולחים?');
    await expect(pick).toBeVisible();
    await page.keyboard.type('שיבא');
    await page.keyboard.press('Enter');
    const p = panel(app, 'מרכז רפואי שיבא');
    await expect(p).toBeVisible();
    await expect(p.getByRole('combobox', { name: 'הוסף מוצר למשלוח' })).toBeFocused();
    await page.keyboard.type('50x60');
    await expect(p.getByRole('option').first()).toContainText('50×60');
    await page.keyboard.press('Enter');
    await expect(lines(app)).toHaveCount(1);
    // Escape closes the results first, then the panel.
    await page.keyboard.type('zzz');
    await expect(p.getByText('לא נמצא מוצר')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(p).toBeVisible();
    await p.getByRole('button', { name: 'החלף לקוח' }).click();
    await expect(panel(app, 'למי שולחים?')).toBeVisible();
  });

  test('more than on hand: says how much is missing and blocks posting', async ({ app, api, page }) => {
    await app.goto('/customers');
    await page.getByRole('button', { name: 'משלוח לעיריית חולון' }).click();
    const p = panel(app, 'עיריית חולון');
    await p.getByRole('button', { name: /שקית אשפה 75×90/ }).click();
    await p.getByRole('textbox', { name: /כמות של שקית אשפה 75×90/ }).fill('99999');
    await expect(lines(app).first()).toContainText(/חסרים .* קרטונים\. במלאי/);
    await expect(p).toContainText('בשורה אחת אין מספיק מלאי');
    await expect(p.getByRole('button', { name: /רשום משלוח/ })).toBeDisabled();
    expect(api.callsTo('POST', '/shipments')).toHaveLength(0);
  });

  test('lines are kept when the panel closes and come back for the same customer', async ({ app, page }) => {
    await app.goto('/customers');
    await page.getByRole('button', { name: 'משלוח לעיריית חולון' }).click();
    await panel(app, 'עיריית חולון').getByRole('button', { name: /שקית אשפה 75×90/ }).click();
    await page.keyboard.press('Escape');
    await expect(app.dialog()).toHaveCount(0);
    await page.getByRole('button', { name: 'משלוח למרכז רפואי שיבא' }).click();
    await expect(lines(app)).toHaveCount(0);
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'משלוח לעיריית חולון' }).click();
    await expect(lines(app)).toHaveCount(1);
  });

  test('a failed post keeps the server draft; the retry updates it instead of creating another', async ({ app, api, page }) => {
    api.failNext({ method: 'POST', path: /\/post$/, status: 409, body: problem(409, 'stock.busy', 'היתרה נעולה כרגע') });
    await app.goto('/customers');
    await page.getByRole('button', { name: 'משלוח לעיריית חולון' }).click();
    const p = panel(app, 'עיריית חולון');
    await p.getByRole('button', { name: /שקית אשפה 75×90/ }).click();
    await p.getByRole('button', { name: /רשום משלוח/ }).click();
    await expect(app.toast(/הטיוטה נשמרה/)).toBeVisible();
    await p.getByRole('button', { name: /רשום משלוח/ }).click();
    await expect(app.dialog().getByRole('heading', { name: 'המשלוח נרשם' })).toBeVisible();
    expect(api.callsTo('POST', '/shipments')).toHaveLength(1);
    expect(api.callsTo('PATCH', /\/documents\/[^/]+$/)).toHaveLength(1);
  });

  test('with approval required, the panel approves and says the shipment waits for posting', async ({ app, api, page }) => {
    api.db.rules.require_approval_before_post = true;
    await app.goto('/customers');
    await page.getByRole('button', { name: 'משלוח לעיריית חולון' }).click();
    const p = panel(app, 'עיריית חולון');
    await p.getByRole('button', { name: /שקית אשפה 75×90/ }).click();
    await p.getByRole('button', { name: /אשר משלוח/ }).click();
    await expect(app.dialog().getByRole('heading', { name: 'המשלוח אושר' })).toBeVisible();
    expect(api.callsTo('POST', /\/documents\/[^/]+\/approve$/)).toHaveLength(1);
    expect(api.callsTo('POST', /\/documents\/[^/]+\/post$/)).toHaveLength(0);
  });
});
