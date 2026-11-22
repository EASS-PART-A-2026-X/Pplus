import { expect, problem, test } from '../fixtures';

test.describe('new item', () => {
  test.beforeEach(async ({ app }) => {
    await app.goto('/items/new');
  });

  test('required-field validation runs before any request', async ({ app, api, page }) => {
    await page.getByRole('button', { name: 'צור מוצר' }).click();
    await expect(page.getByText('הזן שם מוצר')).toBeVisible();
    await expect(page.getByText('הזן מק״ט')).toBeVisible();
    await expect(page.getByText('הזן נקודת הזמנה, 0 או יותר')).toBeVisible();
    await expect(page.getByLabel(/^שם המוצר/)).toHaveAttribute('aria-invalid', 'true');
    expect(api.callsTo('POST', '/items')).toHaveLength(0);
    await expect(app.heading()).toHaveText('מוצר חדש');
  });

  test('barcode must be 8–14 digits', async ({ page }) => {
    await page.getByLabel('ברקוד').fill('123');
    await page.getByRole('button', { name: 'צור מוצר' }).click();
    await expect(page.getByText('ברקוד הוא 8–14 ספרות')).toBeVisible();
  });

  test('category defaults to the first one and lists all', async ({ page }) => {
    const cat = page.getByLabel(/^קטגוריה/);
    await expect(cat).toHaveValue('cat-trash');
    await expect(cat.locator('option')).toHaveText(['שקיות אשפה', 'שקיות גופיה']);
  });

  test.describe('unit chain builder', () => {
    test('adds levels with a live conversion check and offers them as display units', async ({ page }) => {
      const add = page.getByRole('button', { name: 'הוסף יחידה גדולה יותר' });
      await add.click();
      await expect(page.getByLabel('יחידה 2')).toHaveValue('roll');
      await page.getByLabel('כמה יח׳ בגליל').fill('25');
      await expect(page.getByText('בדיקה:')).toBeVisible();
      await expect(page.locator('p', { hasText: 'בדיקה:' })).toContainText('100 גלילים = 2,500 יח׳');
      await add.click();
      await page.getByLabel('יחידה 3').selectOption('carton');
      await page.getByLabel('כמה גלילים בקרטון').fill('10');
      await expect(page.locator('p', { hasText: 'בדיקה:' })).toContainText('100 קרטונים = 1,000 גלילים = 25,000 יח׳');
      await expect(page.getByLabel(/^יחידת תצוגה/).locator('option')).toHaveText(['יח׳', 'גלילים', 'קרטונים']);
    });

    test('the add button disappears when no unit is left; kg is never offered', async ({ page }) => {
      const add = page.getByRole('button', { name: 'הוסף יחידה גדולה יותר' });
      for (let i = 0; i < 3; i++) await add.click();
      await expect(add).toHaveCount(0);
      for (const n of [2, 3, 4]) await expect(page.getByLabel(`יחידה ${n}`).locator('option', { hasText: 'ק״ג' })).toHaveCount(0);
    });

    test('a missing factor blocks submit', async ({ api, page }) => {
      await page.getByRole('button', { name: 'הוסף יחידה גדולה יותר' }).click();
      await page.getByLabel(/^שם המוצר/).fill('בדיקה');
      await page.getByLabel(/^מק״ט/).fill('T-1');
      await page.getByLabel(/^נקודת הזמנה/).fill('1');
      await page.getByRole('button', { name: 'צור מוצר' }).click();
      await expect(page.getByText('הזן כמות גדולה מ-0')).toBeVisible();
      expect(api.callsTo('POST', '/items')).toHaveLength(0);
    });

    test('removing the last level resets a display unit that pointed at it', async ({ page }) => {
      await page.getByRole('button', { name: 'הוסף יחידה גדולה יותר' }).click();
      await page.getByLabel('כמה יח׳ בגליל').fill('25');
      await page.getByLabel(/^יחידת תצוגה/).selectOption('roll');
      await expect(page.getByLabel(/^נקודת הזמנה/).locator('xpath=..')).toContainText('גלילים');
      await page.getByRole('button', { name: 'הסר יחידה' }).click();
      await expect(page.getByLabel('יחידה 2')).toHaveCount(0);
      await expect(page.getByLabel(/^יחידת תצוגה/)).toHaveValue('unit');
    });

    test('changing the base unit also sets the display unit', async ({ page }) => {
      await page.getByLabel('יחידת בסיס').selectOption('roll');
      await expect(page.getByLabel(/^יחידת תצוגה/)).toHaveValue('roll');
    });
  });

  test('creates the item with reorder point in base units and the unit chain', async ({ app, api, page }) => {
    await page.getByLabel(/^שם המוצר/).fill('שקית אשפה 60×80 ס״מ, 20 מיקרון');
    await page.getByLabel(/^מק״ט/).fill('BAG-60x80-20');
    await page.getByLabel(/^קטגוריה/).selectOption('cat-vest');
    await page.getByLabel('ברקוד').fill('7290000000123');
    await page.getByLabel('רוחב').fill('60');
    await page.getByLabel('אורך').fill('80');
    await page.getByLabel('עובי').fill('20');
    await page.getByRole('button', { name: 'הוסף יחידה גדולה יותר' }).click();
    await page.getByLabel('כמה יח׳ בגליל').fill('25');
    await page.getByLabel(/^יחידת תצוגה/).selectOption('roll');
    await page.getByLabel(/^נקודת הזמנה/).fill('4');
    await page.getByRole('button', { name: 'צור מוצר' }).click();

    await expect(app.toast('המוצר נוצר')).toBeVisible();
    await expect(page).toHaveURL(/\/items\/item-\d+$/);
    await expect(app.heading()).toContainText('שקית אשפה 60×80 ס״מ');
    const [call] = api.callsTo('POST', '/items');
    expect(call!.body).toEqual({
      name_he: 'שקית אשפה 60×80 ס״מ, 20 מיקרון',
      sku: 'BAG-60x80-20',
      category_id: 'cat-vest',
      base_uom_code: 'unit',
      display_uom_code: 'roll',
      reorder_point: '100',
      barcode: '7290000000123',
      spec: { size_w_cm: '60', size_h_cm: '80', micron: '20' },
      units: [{ uom_code: 'unit' }, { uom_code: 'roll', parent_uom_code: 'unit', factor_to_parent: '25' }],
    });
  });

  test('a single-unit item sends units: null and barcode: null', async ({ api, page }) => {
    await page.getByLabel(/^שם המוצר/).fill('פריט');
    await page.getByLabel(/^מק״ט/).fill('X-1');
    await page.getByLabel(/^נקודת הזמנה/).fill('0');
    await page.getByRole('button', { name: 'צור מוצר' }).click();
    await expect(page).toHaveURL(/\/items\/item-\d+$/);
    const body = api.callsTo('POST', '/items')[0]!.body as Record<string, unknown>;
    expect(body.units).toBeNull();
    expect(body.barcode).toBeNull();
    expect(body.spec).toEqual({});
  });

  test('a server field error is shown under the field', async ({ app, page }) => {
    await page.getByLabel(/^שם המוצר/).fill('כפול');
    await page.getByLabel(/^מק״ט/).fill('BAG-50x60-18');
    await page.getByLabel(/^נקודת הזמנה/).fill('1');
    await page.getByRole('button', { name: 'צור מוצר' }).click();
    await expect(page.getByRole('alert').filter({ hasText: 'המק״ט כבר קיים במערכת' })).toBeVisible();
    await expect(app.toast('המק״ט כבר קיים במערכת')).toBeVisible();
    await expect(page).toHaveURL(/\/items\/new$/);
  });

  test('a non-validation server error shows its message', async ({ app, api, page }) => {
    api.failNext({ method: 'POST', path: '/items', status: 500, body: problem(500, 'server.error', 'תקלה זמנית בשרת') });
    await page.getByLabel(/^שם המוצר/).fill('פריט');
    await page.getByLabel(/^מק״ט/).fill('X-2');
    await page.getByLabel(/^נקודת הזמנה/).fill('1');
    await page.getByRole('button', { name: 'צור מוצר' }).click();
    await expect(app.toast('תקלה זמנית בשרת')).toBeVisible();
  });

  test('offline: says creating failed and to check the connection', async ({ app, api, page }) => {
    api.offlineNext('POST', '/items');
    await page.getByLabel(/^שם המוצר/).fill('פריט');
    await page.getByLabel(/^מק״ט/).fill('X-3');
    await page.getByLabel(/^נקודת הזמנה/).fill('1');
    await page.getByRole('button', { name: 'צור מוצר' }).click();
    await expect(app.toast('יצירת המוצר נכשלה. בדוק את החיבור ונסה שוב.')).toBeVisible();
  });

  test('the submit button shows a busy state while saving', async ({ api, page }) => {
    const release = api.hold('POST', '/items');
    await page.getByLabel(/^שם המוצר/).fill('פריט');
    await page.getByLabel(/^מק״ט/).fill('X-4');
    await page.getByLabel(/^נקודת הזמנה/).fill('1');
    await page.getByRole('button', { name: 'צור מוצר' }).click();
    const submit = page.locator('button[type=submit]');
    await expect(submit).toHaveAttribute('aria-busy', 'true');
    await expect(submit).toBeDisabled();
    release();
    await expect(page).toHaveURL(/\/items\/item-\d+$/);
  });

  test('a busy button keeps its accessible name', async ({ api, page }) => {
    const release = api.hold('POST', '/items');
    await page.getByLabel(/^שם המוצר/).fill('פריט');
    await page.getByLabel(/^מק״ט/).fill('X-6');
    await page.getByLabel(/^נקודת הזמנה/).fill('1');
    await page.getByRole('button', { name: 'צור מוצר' }).click();
    try {
      await expect(page.getByRole('button', { name: 'צור מוצר' })).toHaveAttribute('aria-busy', 'true', { timeout: 3_000 });
    } finally {
      release();
    }
  });

  test('"ביטול" and the back link return to the list', async ({ page }) => {
    await page.getByRole('button', { name: 'ביטול' }).click();
    await expect(page).toHaveURL(/\/items$/);
    await page.goto('/items/new');
    await page.locator('main').getByRole('link', { name: 'מוצרים' }).click();
    await expect(page).toHaveURL(/\/items$/);
  });

  test('Enter in a field submits the form', async ({ api, page }) => {
    await page.getByLabel(/^שם המוצר/).fill('פריט');
    await page.getByLabel(/^מק״ט/).fill('X-5');
    await page.getByLabel(/^נקודת הזמנה/).fill('1');
    await page.getByLabel(/^נקודת הזמנה/).press('Enter');
    await expect(page).toHaveURL(/\/items\/item-\d+$/);
    expect(api.callsTo('POST', '/items')).toHaveLength(1);
  });
});
