import type { Page } from '@playwright/test';
import { expect, ID, problem, test } from '../fixtures';

/** The "add a larger unit" row: one button per unit that can still be added. */
const addUnit = (page: Page, name: string) =>
  page.getByRole('group', { name: 'הוסף יחידה גדולה יותר' }).getByRole('button', { name });

test.describe('new item', () => {
  test.beforeEach(async ({ app }) => {
    await app.goto('/items/new');
  });

  test('required-field validation runs before any request', async ({ app, api, page }) => {
    await page.getByRole('button', { name: 'צור מוצר' }).click();
    await expect(page.getByText('הזן שם מוצר')).toBeVisible();
    await expect(page.getByText('הזן מק״ט')).toBeVisible();
    await expect(page.getByRole('alert').filter({ hasText: 'בחר קטגוריה' })).toBeVisible();
    // NEW-5: the reorder point is not required (empty = 0).
    await expect(page.getByText('הזן נקודת הזמנה, 0 או יותר')).toHaveCount(0);
    await expect(page.getByLabel(/^שם המוצר/)).toHaveAttribute('aria-invalid', 'true');
    expect(api.callsTo('POST', '/items')).toHaveLength(0);
    await expect(app.heading()).toHaveText('מוצר חדש');
  });

  test('barcode must be 8–14 digits', async ({ page }) => {
    await page.getByLabel('ברקוד').fill('123');
    await page.getByRole('button', { name: 'צור מוצר' }).click();
    await expect(page.getByText('ברקוד הוא 8–14 ספרות')).toBeVisible();
  });

  test('category starts empty (no silent default), lists all, and must be chosen', async ({ api, page }) => {
    const cat = page.getByLabel(/^קטגוריה/);
    await expect(cat).toHaveValue('');
    await expect(cat.locator('option')).toHaveText(['בחר קטגוריה…', 'שקיות אשפה', 'שקיות גופיה']);
    await page.getByLabel(/^שם המוצר/).fill('פריט');
    await page.getByLabel(/^מק״ט/).fill('NOCAT-1');
    await page.getByRole('button', { name: 'צור מוצר' }).click();
    await expect(cat).toHaveAttribute('aria-invalid', 'true');
    await expect(page.getByRole('alert').filter({ hasText: 'בחר קטגוריה' })).toBeVisible();
    expect(api.callsTo('POST', '/items')).toHaveLength(0);
    await cat.selectOption('cat-vest');
    await expect(cat).not.toHaveAttribute('aria-invalid', 'true');
    await page.getByRole('button', { name: 'צור מוצר' }).click();
    await expect(page).toHaveURL(/\/items\/item-\d+$/);
    expect((api.callsTo('POST', '/items')[0]!.body as { category_id: string }).category_id).toBe('cat-vest');
  });

  test('the look summary keeps symbol and colour on their own lines', async ({ page }) => {
    const summary = page.locator('[data-look-summary]');
    await expect(summary).toContainText('סמל:');
    const [a, b] = await summary.locator('> span').all();
    const ba = (await a!.boundingBox())!;
    const bb = (await b!.boundingBox())!;
    expect(bb.y).toBeGreaterThan(ba.y + ba.height / 2);
    expect(await summary.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  });

  test.describe('unit chain builder', () => {
    test('adds levels with a live unit-ladder sentence and offers them as display units (NEW-3)', async ({ page }) => {
      await addUnit(page, 'גליל').click();
      await expect(page.getByLabel('יחידה 2')).toHaveValue('roll');
      const ladder = page.locator('[data-unit-ladder]');
      await expect(ladder).toHaveCount(0);
      await page.getByLabel('כמה יח׳ בגליל').fill('25');
      await expect(ladder).toHaveText('גליל אחד = 25 יח׳');
      await addUnit(page, 'קרטון').click();
      await expect(page.getByLabel('יחידה 3')).toHaveValue('carton');
      await expect(ladder).toHaveCount(0);
      await page.getByLabel('כמה גלילים בקרטון').fill('10');
      await expect(ladder).toHaveText('קרטון אחד = 10 גלילים = 250 יח׳');
      await expect(page.getByLabel(/^יחידת תצוגה/).locator('option')).toHaveText(['יח׳', 'גלילים', 'קרטונים']);
    });

    test('each added unit leaves the row, which disappears when none is left; kg is never offered', async ({ page }) => {
      const group = page.getByRole('group', { name: 'הוסף יחידה גדולה יותר' });
      await expect(group.getByRole('button')).toHaveText(['גליל', 'קרטון', 'משטח']);
      for (const name of ['גליל', 'קרטון', 'משטח']) await addUnit(page, name).click();
      await expect(group).toHaveCount(0);
      for (const n of [2, 3, 4]) await expect(page.getByLabel(`יחידה ${n}`).locator('option', { hasText: 'ק״ג' })).toHaveCount(0);
    });

    test('a missing factor blocks submit', async ({ api, page }) => {
      await addUnit(page, 'גליל').click();
      await page.getByLabel(/^שם המוצר/).fill('בדיקה');
      await page.getByLabel(/^מק״ט/).fill('T-1');
    await page.getByLabel(/^קטגוריה/).selectOption('cat-trash');
      await page.getByLabel(/^נקודת הזמנה/).fill('1');
      await page.getByRole('button', { name: 'צור מוצר' }).click();
      await expect(page.getByText('הזן כמות גדולה מ-0')).toBeVisible();
      expect(api.callsTo('POST', '/items')).toHaveLength(0);
    });

    test('removing the last level resets a display unit that pointed at it', async ({ page }) => {
      await addUnit(page, 'גליל').click();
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
    await addUnit(page, 'גליל').click();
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

  test('a single-unit item sends units: null, barcode: null and an empty reorder point as 0', async ({ api, page }) => {
    await page.getByLabel(/^שם המוצר/).fill('פריט');
    await page.getByLabel(/^מק״ט/).fill('X-1');
    await page.getByLabel(/^קטגוריה/).selectOption('cat-trash');
    await page.getByRole('button', { name: 'צור מוצר' }).click();
    await expect(page).toHaveURL(/\/items\/item-\d+$/);
    const body = api.callsTo('POST', '/items')[0]!.body as Record<string, unknown>;
    expect(body.units).toBeNull();
    expect(body.barcode).toBeNull();
    expect(body.spec).toEqual({});
    expect(body.reorder_point).toBe('0');
  });

  test('a server field error is shown under the field', async ({ app, api, page }) => {
    api.failNext({
      method: 'POST',
      path: '/items',
      status: 422,
      body: problem(422, 'validation.failed', 'הנתונים לא תקינים', {
        errors: [{ code: 'invalid', loc: ['body', 'sku'], message_he: 'המק״ט שמור במערכת', message_en: 'reserved' }],
      }),
    });
    await page.getByLabel(/^שם המוצר/).fill('כפול');
    await page.getByLabel(/^מק״ט/).fill('NEW-77');
    await page.getByLabel(/^קטגוריה/).selectOption('cat-trash');
    await page.getByRole('button', { name: 'צור מוצר' }).click();
    await expect(page.getByRole('alert').filter({ hasText: 'המק״ט שמור במערכת' })).toBeVisible();
    await expect(app.toast('המק״ט שמור במערכת')).toBeVisible();
    await expect(page).toHaveURL(/\/items\/new$/);
  });

  test.describe('uniqueness while typing (NEW-2)', () => {
    test('a SKU that exists is flagged before submit and blocks it', async ({ api, page }) => {
      await page.getByLabel(/^שם המוצר/).fill('כפול');
      await page.getByLabel(/^מק״ט/).fill('bag-50x60-18');
      await expect(page.getByRole('alert').filter({ hasText: 'המק״ט כבר קיים במערכת (שקית אשפה 50×60 ס״מ)' })).toBeVisible();
      await expect(page.getByLabel(/^מק״ט/)).toHaveAttribute('aria-invalid', 'true');
      await page.getByRole('button', { name: 'צור מוצר' }).click();
      expect(api.callsTo('POST', '/items')).toHaveLength(0);
      await page.getByLabel(/^מק״ט/).fill('BAG-50x60-19');
      await expect(page.getByText('המק״ט פנוי')).toBeVisible();
    });

    test('a barcode is looked up exactly', async ({ api, page }) => {
      await page.getByLabel('ברקוד').fill('7290000000017');
      await expect(page.getByRole('alert').filter({ hasText: 'הברקוד כבר שייך ל„שקית אשפה 75×90 ס״מ”' })).toBeVisible();
      expect(api.callsTo('GET', '/items').some((c) => c.query.barcode === '7290000000017')).toBe(true);
      await page.getByLabel('ברקוד').fill('7290000000999');
      await expect(page.getByRole('alert').filter({ hasText: 'הברקוד כבר שייך' })).toHaveCount(0);
    });
  });

  test('a non-validation server error shows its message', async ({ app, api, page }) => {
    api.failNext({ method: 'POST', path: '/items', status: 500, body: problem(500, 'server.error', 'תקלה זמנית בשרת') });
    await page.getByLabel(/^שם המוצר/).fill('פריט');
    await page.getByLabel(/^מק״ט/).fill('X-2');
    await page.getByLabel(/^קטגוריה/).selectOption('cat-trash');
    await page.getByLabel(/^נקודת הזמנה/).fill('1');
    await page.getByRole('button', { name: 'צור מוצר' }).click();
    await expect(app.toast('תקלה זמנית בשרת')).toBeVisible();
  });

  test('offline: says creating failed and to check the connection', async ({ app, api, page }) => {
    api.offlineNext('POST', '/items');
    await page.getByLabel(/^שם המוצר/).fill('פריט');
    await page.getByLabel(/^מק״ט/).fill('X-3');
    await page.getByLabel(/^קטגוריה/).selectOption('cat-trash');
    await page.getByLabel(/^נקודת הזמנה/).fill('1');
    await page.getByRole('button', { name: 'צור מוצר' }).click();
    await expect(app.toast('יצירת המוצר נכשלה. בדוק את החיבור ונסה שוב.')).toBeVisible();
  });

  test('the submit button shows a busy state while saving', async ({ api, page }) => {
    const release = api.hold('POST', '/items');
    await page.getByLabel(/^שם המוצר/).fill('פריט');
    await page.getByLabel(/^מק״ט/).fill('X-4');
    await page.getByLabel(/^קטגוריה/).selectOption('cat-trash');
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
    await page.getByLabel(/^קטגוריה/).selectOption('cat-trash');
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
    await page.getByLabel(/^קטגוריה/).selectOption('cat-trash');
    await page.getByLabel(/^נקודת הזמנה/).fill('1');
    await page.getByLabel(/^נקודת הזמנה/).press('Enter');
    await expect(page).toHaveURL(/\/items\/item-\d+$/);
    expect(api.callsTo('POST', '/items')).toHaveLength(1);
  });

  test('validates on blur, and the message clears as soon as it is fixed', async ({ page }) => {
    const name = page.getByLabel(/^שם המוצר/);
    await name.focus();
    await name.blur();
    await expect(page.getByText('הזן שם מוצר')).toBeVisible();
    await name.fill('פ');
    await expect(page.getByText('הזן שם מוצר')).toHaveCount(0);
    await page.getByLabel('ברקוד').fill('12');
    await page.getByLabel('ברקוד').blur();
    await expect(page.getByText('ברקוד הוא 8–14 ספרות')).toBeVisible();
    await page.getByLabel(/^נקודת הזמנה/).fill('-3');
    await page.getByLabel(/^נקודת הזמנה/).blur();
    await expect(page.getByText('הזן נקודת הזמנה, 0 או יותר')).toBeVisible();
  });

  test('suggests a SKU and name from category, size and thickness (NEW-1)', async ({ page }) => {
    const hint = page.getByRole('status', { name: 'הצעה למק״ט ולשם' });
    await expect(hint).toHaveCount(0);
    await page.getByLabel(/^קטגוריה/).selectOption('cat-trash');
    await page.getByLabel('רוחב').fill('60');
    await page.getByLabel('אורך').fill('80');
    await page.getByLabel('עובי').fill('20');
    await expect(hint.locator('[data-suggested-sku]')).toHaveText('BAG-60x80-20');
    await expect(hint.locator('[data-suggested-name]')).toHaveText('שקית אשפה 60×80 ס״מ, 20 מיקרון');
    // Nothing is filled until asked.
    await expect(page.getByLabel(/^מק״ט/)).toHaveValue('');
    await hint.getByRole('button', { name: 'השתמש בהצעה' }).click();
    await expect(page.getByLabel(/^מק״ט/)).toHaveValue('BAG-60x80-20');
    await expect(page.getByLabel(/^שם המוצר/)).toHaveValue('שקית אשפה 60×80 ס״מ, 20 מיקרון');
    await expect(hint).toHaveCount(0);
    // Another category: its own SKU prefix and name.
    await page.getByLabel(/^קטגוריה/).selectOption('cat-vest');
    await expect(hint.locator('[data-suggested-sku]')).toHaveText('VEST-60x80-20');
    await expect(hint.locator('[data-suggested-name]')).toHaveText('שקית גופיה 60×80 ס״מ, 20 מיקרון');
  });

  test('"צור והוסף עוד" creates and keeps category and units for the next size (NEW-2)', async ({ app, api, page }) => {
    await page.getByLabel(/^קטגוריה/).selectOption('cat-vest');
    await addUnit(page, 'גליל').click();
    await page.getByLabel('כמה יח׳ בגליל').fill('25');
    await page.getByLabel(/^שם המוצר/).fill('שקית גופיה 30×50');
    await page.getByLabel(/^מק״ט/).fill('VEST-30x50');
    await page.getByLabel('רוחב').fill('30');
    await page.getByRole('button', { name: 'צור והוסף עוד' }).click();
    const toast = app.toast('המוצר „שקית גופיה 30×50” נוצר');
    await expect(toast).toBeVisible();
    await expect(page).toHaveURL(/\/items\/new$/);
    await expect(page.getByLabel(/^שם המוצר/)).toHaveValue('');
    await expect(page.getByLabel(/^שם המוצר/)).toBeFocused();
    await expect(page.getByLabel(/^מק״ט/)).toHaveValue('');
    await expect(page.getByLabel('רוחב')).toHaveValue('');
    await expect(page.getByLabel(/^קטגוריה/)).toHaveValue('cat-vest');
    await expect(page.getByLabel('כמה יח׳ בגליל')).toHaveValue('25');
    expect(api.callsTo('POST', '/items')).toHaveLength(1);
    await toast.getByRole('button', { name: 'פתח' }).click();
    await expect(page).toHaveURL(/\/items\/item-\d+$/);
  });

  test('Ctrl+S and Ctrl+Enter create from anywhere in the form', async ({ api, page }) => {
    await page.getByLabel(/^שם המוצר/).fill('פריט');
    await page.getByLabel(/^מק״ט/).fill('X-7');
    await page.getByLabel(/^קטגוריה/).selectOption('cat-trash');
    await page.keyboard.press('Control+s');
    await expect(page).toHaveURL(/\/items\/item-\d+$/);
    await page.goto('/items/new');
    await page.getByLabel(/^שם המוצר/).fill('פריט 2');
    await page.getByLabel(/^מק״ט/).fill('X-8');
    await page.getByLabel(/^קטגוריה/).selectOption('cat-trash');
    await page.keyboard.press('Control+Enter');
    await expect(page).toHaveURL(/\/items\/item-\d+$/);
    expect(api.callsTo('POST', '/items')).toHaveLength(2);
  });

  test('the action bar sticks to the bottom while the form scrolls', async ({ page }) => {
    await page.setViewportSize({ width: 1600, height: 600 });
    const bar = page.locator('[data-sticky-actions]');
    await page.getByLabel(/^שם המוצר/).focus();
    await expect(bar.getByRole('button', { name: 'צור מוצר' })).toBeInViewport();
    await expect(bar.getByRole('button', { name: 'צור והוסף עוד' })).toBeInViewport();
  });

  test('"מראה" is folded with the suggested icon; "שנה" opens the editor (NEW-4)', async ({ page }) => {
    await page.getByLabel(/^קטגוריה/).selectOption('cat-trash');
    const summary = page.locator('[data-look-summary]');
    await expect(page.getByRole('radiogroup', { name: 'סמל המוצר' })).toHaveCount(0);
    await expect(summary).toContainText('סמל: שקית שרוך (מוצע לפי הקטגוריה)');
    await page.getByRole('button', { name: 'שנה', exact: true }).click();
    await page.getByRole('radiogroup', { name: 'סמל המוצר' }).getByRole('radio', { name: 'גליל ניילון' }).click();
    await page.getByRole('radiogroup', { name: 'צבע המוצר' }).getByRole('radio', { name: 'כחול' }).click();
    await page.getByRole('button', { name: 'סגור', exact: true }).click();
    await expect(page.getByRole('radiogroup', { name: 'סמל המוצר' })).toHaveCount(0);
    await expect(summary).toHaveText('סמל: גליל ניילוןצבע: כחול');
  });

  test.describe('duplicate from an existing item (NEW-2)', () => {
    const expectCopied = async (page: Page) => {
      await expect(page.getByLabel(/^שם המוצר/)).toHaveValue('שקית אשפה 75×90 ס״מ, 28 מיקרון, LD שחורה');
      await expect(page.getByLabel(/^מק״ט/)).toHaveValue('');
      await expect(page.getByLabel(/^מק״ט/)).toBeFocused();
      await expect(page.getByLabel('ברקוד')).toHaveValue('');
      await expect(page.getByLabel('רוחב')).toHaveValue('75');
      await expect(page.getByLabel('עובי')).toHaveValue('28');
      await expect(page.getByLabel('כמה יח׳ בגליל')).toHaveValue('25');
      await expect(page.getByLabel('כמה גלילים בקרטון')).toHaveValue('10');
      await expect(page.getByLabel(/^יחידת תצוגה/)).toHaveValue('carton');
      await expect(page.getByLabel(/^נקודת הזמנה/)).toHaveValue('10');
      await expect(page.locator('[data-look-summary]')).toContainText('צבע: שחור');
    };

    test('"שכפל ממוצר קיים" fills everything but SKU and barcode', async ({ app, api, page }) => {
      // The picker opens on demand, so the form starts with the product name.
      await page.getByRole('button', { name: 'שכפל ממוצר קיים' }).click();
      await app.pickItem(page.getByRole('button', { name: 'בחר מוצר לשכפול' }), '75x90');
      await expectCopied(page);
      await page.getByLabel(/^מק״ט/).fill('BAG-75x90-28-HD');
      await page.getByRole('button', { name: 'צור מוצר' }).click();
      await expect(page).toHaveURL(/\/items\/item-\d+$/);
      const body = api.callsTo('POST', '/items')[0]!.body as Record<string, unknown>;
      expect(body).toMatchObject({ category_id: 'cat-trash', display_uom_code: 'carton', reorder_point: '2500', barcode: null });
      expect(body.units).toEqual([
        { uom_code: 'unit' },
        { uom_code: 'roll', parent_uom_code: 'unit', factor_to_parent: '25' },
        { uom_code: 'carton', parent_uom_code: 'roll', factor_to_parent: '10' },
      ]);
    });

    test('/items/new?from=<id> starts as a copy', async ({ app, page }) => {
      await app.goto(`/items/new?from=${ID.bag7590}`);
      await expectCopied(page);
      await expect(page.getByText('הועתק מ„שקית אשפה 75×90 ס״מ”')).toBeVisible();
    });
  });

  test('leaving a filled form asks first', async ({ page }) => {
    await page.getByLabel(/^שם המוצר/).fill('טיוטה');
    await page.getByRole('button', { name: 'ביטול' }).click();
    const dialog = page.getByRole('dialog', { name: 'לצאת בלי לשמור?' });
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: 'צא בלי לשמור' }).click();
    await expect(page).toHaveURL(/\/items$/);
  });
});
