import { expect, ID, test } from '../fixtures';

test.describe('settings', () => {
  test('/settings opens the profile tab; the side nav switches tabs', async ({ app, page }) => {
    await app.goto('/settings');
    const nav = page.getByRole('navigation', { name: 'הגדרות' });
    await expect(nav.getByRole('link')).toHaveText(['פרופיל ויכולות', 'כללים', 'סיבות התאמה', 'בדיקת יתרות', 'מדריך']);
    await expect(page.getByRole('heading', { name: 'פרופיל' })).toBeVisible();
    for (const [label, path, marker] of [
      ['כללים', 'rules', 'מלאי שלילי'],
      ['סיבות התאמה', 'reasons', 'סיבה חדשה'],
      ['בדיקת יתרות', 'ledger', 'בדיקת יתרות מול הלדג׳ר'],
      ['פרופיל ויכולות', 'profile', 'יכולות'],
    ] as const) {
      await nav.getByRole('link', { name: label }).click();
      await expect(page).toHaveURL(new RegExp(`/settings/${path}$`));
      await expect(page.locator('main')).toContainText(marker);
    }
  });

  test.describe('profile and capabilities', () => {
    test('marks the active profile and lists every capability', async ({ app, page }) => {
      await app.goto('/settings/profile');
      await expect(page.locator('[aria-current="true"]')).toContainText('עסקי');
      await expect(page.getByRole('switch')).toHaveCount(12);
      await expect(page.getByRole('switch', { name: 'ספקים' })).toHaveAttribute('aria-checked', 'true');
      await expect(page.getByRole('switch', { name: 'מיקומים במחסן' })).toHaveAttribute('aria-checked', 'false');
    });

    test('turning a capability off hides it in the app', async ({ app, api, page }) => {
      await app.goto('/settings/profile');
      await page.getByRole('switch', { name: 'ספקים' }).click();
      await expect(app.toast('היכולת כובתה. הנתונים נשמרים; רק יוסתרו.')).toBeVisible();
      expect(api.callsTo('PATCH', '/tenant/capabilities')[0]!.body).toEqual({ off: ['suppliers'] });
      await expect(page.getByRole('switch', { name: 'ספקים' })).toHaveAttribute('aria-checked', 'false');
      await expect(app.sidebar().getByRole('link', { name: 'ספקים' })).toHaveCount(0);
    });

    test('a capability with a missing dependency is disabled until it is on', async ({ app, api, page }) => {
      await app.goto('/settings/profile');
      const lots = page.getByRole('switch', { name: 'אצוות ותוקף' });
      await expect(lots).toBeDisabled();
      await expect(page.locator('li').filter({ hasText: 'אצוות ותוקף' })).toContainText('דורש: מיקומים במחסן');
      await page.getByRole('switch', { name: 'מיקומים במחסן' }).click();
      await expect(app.toast('היכולת הופעלה')).toBeVisible();
      expect(api.callsTo('PATCH', '/tenant/capabilities')[0]!.body).toEqual({ on: ['locations'] });
      await expect(lots).toBeEnabled();
      await lots.click();
      await expect(lots).toHaveAttribute('aria-checked', 'true');
    });

    test('a refused change shows the server message', async ({ app, api, page }) => {
      api.failNext({ method: 'PATCH', path: '/tenant/capabilities', status: 409, body: { code: 'capability.in_use', status: 409, message_he: 'יש נתונים פתוחים ביכולת הזו' } });
      await app.goto('/settings/profile');
      await page.getByRole('switch', { name: 'שריונים' }).click();
      await expect(app.toast('יש נתונים פתוחים ביכולת הזו')).toBeVisible();
      await expect(page.getByRole('switch', { name: 'שריונים' })).toHaveAttribute('aria-checked', 'true');
    });
  });

  test.describe('rules', () => {
    test('save is disabled until something changes; "בטל שינויים" restores', async ({ app, page }) => {
      await app.goto('/settings/rules');
      const save = page.getByRole('button', { name: 'שמור כללים' });
      await expect(save).toBeDisabled();
      await page.getByRole('switch', { name: 'אישור לפני רישום' }).click();
      await expect(save).toBeEnabled();
      await page.getByRole('button', { name: 'בטל שינויים' }).click();
      await expect(page.getByRole('switch', { name: 'אישור לפני רישום' })).toHaveAttribute('aria-checked', 'false');
      await expect(save).toBeDisabled();
    });

    test('every rule control is sent on save', async ({ app, api, page }) => {
      await app.goto('/settings/rules');
      const row = (title: string) => page.locator('li').filter({ hasText: title });
      await page.getByRole('switch', { name: 'מלאי שלילי' }).click();
      await page.getByRole('switch', { name: 'אישור לפני רישום' }).click();
      await row('אופק שריון').getByRole('textbox').fill('21');
      await row('סף לספירה חוזרת').getByRole('textbox').fill('7.5');
      await row('סטיית משקל מותרת').getByRole('textbox').fill('3');
      await row('מדיניות נקודת הזמנה').getByRole('combobox').selectOption('computed');
      await row('תוקף הצעת מחיר').getByRole('textbox').fill('45');
      await row('מע״מ').getByRole('textbox').fill('17');
      await page.getByRole('button', { name: 'שמור כללים' }).click();
      await expect(app.toast('הכללים נשמרו')).toBeVisible();
      expect(api.callsTo('PATCH', '/tenant/rules')[0]!.body).toMatchObject({
        allow_negative_stock: true,
        require_approval_before_post: true,
        reservation_window_days: 21,
        count_recount_threshold_pct: '7.5',
        weight_tolerance_pct: '3',
        reorder_policy: 'computed',
        quote_validity_days: 45,
        vat_rate: '17',
      });
      await expect(page.getByRole('button', { name: 'שמור כללים' })).toBeDisabled();
    });

    test('the rule takes effect: approval flow appears on documents', async ({ app, page }) => {
      await app.goto('/settings/rules');
      await page.getByRole('switch', { name: 'אישור לפני רישום' }).click();
      await page.getByRole('button', { name: 'שמור כללים' }).click();
      await expect(app.toast('הכללים נשמרו')).toBeVisible();
      await app.page.getByRole('link', { name: /^משלוחים/ }).click();
      await page.goto(`/shipments/new?items=${ID.bag7590}`);
      await expect(page.getByRole('button', { name: 'אשר לרישום' })).toBeVisible();
    });

    test('non-numeric whole-number inputs fall back to 0', async ({ app, api, page }) => {
      await app.goto('/settings/rules');
      await page.locator('li').filter({ hasText: 'אופק שריון' }).getByRole('textbox').fill('abc');
      await page.getByRole('button', { name: 'שמור כללים' }).click();
      await expect(app.toast('הכללים נשמרו')).toBeVisible();
      expect(api.callsTo('PATCH', '/tenant/rules')[0]!.body).toMatchObject({ reservation_window_days: 0 });
    });
  });

  test.describe('adjustment reasons', () => {
    test('lists reasons with their state, note requirement and code', async ({ app, page }) => {
      await app.goto('/settings/reasons');
      const items = page.locator('main li');
      await expect(items).toHaveCount(4);
      await expect(items.filter({ hasText: 'אחר' })).toContainText('דורשת הערה');
      await expect(items.filter({ hasText: 'אחר' })).toContainText('other');
      await expect(page.getByRole('switch', { name: 'ישנה פעילה' })).toHaveAttribute('aria-checked', 'false');
    });

    test('toggling a reason sends is_active', async ({ app, api, page }) => {
      await app.goto('/settings/reasons');
      await page.getByRole('switch', { name: 'טעות ספירה פעילה' }).click();
      await expect(page.getByRole('switch', { name: 'טעות ספירה פעילה' })).toHaveAttribute('aria-checked', 'false');
      expect(api.callsTo('PATCH', '/adjustment-reasons/count_error')[0]!.body).toEqual({ is_active: false });
    });

    test('new reason: code is sanitised, the button waits for both fields', async ({ app, api, page }) => {
      await app.goto('/settings/reasons');
      await page.getByRole('button', { name: 'סיבה חדשה' }).click();
      const dlg = app.dialog('סיבת התאמה חדשה');
      const add = dlg.getByRole('button', { name: 'הוסף סיבה' });
      await expect(add).toBeDisabled();
      await dlg.getByLabel(/^שם/).fill('החזרה מלקוח');
      await expect(add).toBeDisabled();
      await dlg.getByLabel(/^קוד/).fill('Customer Return-2');
      await expect(dlg.getByLabel(/^קוד/)).toHaveValue('customerreturn');
      await dlg.getByLabel(/^קוד/).fill('customer_return');
      await dlg.getByRole('switch', { name: 'דורשת הערה' }).click();
      await add.click();
      await expect(app.toast('הסיבה נוספה')).toBeVisible();
      await expect(dlg).toHaveCount(0);
      expect(api.callsTo('POST', '/adjustment-reasons')[0]!.body).toEqual({ code: 'customer_return', name_he: 'החזרה מלקוח', requires_note: true, sort: 5 });
      await expect(page.locator('main li')).toHaveCount(5);
      // The form is reset for the next one.
      await page.getByRole('button', { name: 'סיבה חדשה' }).click();
      await expect(dlg.getByLabel(/^שם/)).toHaveValue('');
    });

    test('a duplicate code shows the server message; cancel closes', async ({ app, page }) => {
      await app.goto('/settings/reasons');
      await page.getByRole('button', { name: 'סיבה חדשה' }).click();
      const dlg = app.dialog('סיבת התאמה חדשה');
      await dlg.getByLabel(/^שם/).fill('עוד נזק');
      await dlg.getByLabel(/^קוד/).fill('damage');
      await dlg.getByRole('button', { name: 'הוסף סיבה' }).click();
      await expect(app.toast('כבר יש סיבה עם הקוד הזה')).toBeVisible();
      await expect(dlg).toBeVisible();
      await dlg.getByRole('button', { name: 'ביטול' }).click();
      await expect(dlg).toHaveCount(0);
    });

    test('a new reason is offered on adjustments; an inactive one is not', async ({ app, api, page }) => {
      api.db.reasons.find((r) => r.code === 'damage')!.is_active = false;
      await app.goto('/adjustments/new');
      const sel = page.getByRole('combobox', { name: /^סיבה/ });
      await expect(sel.locator('option', { hasText: 'פחת או נזק' })).toHaveCount(0);
    });
  });

  test.describe('ledger check', () => {
    test('no runs yet; server version shown', async ({ app, page }) => {
      await app.goto('/settings/ledger');
      await expect(page.getByText('עוד לא הורצה בדיקה.')).toBeVisible();
      await expect(page.getByText('שרת: פעיל, גרסה 0.1.0-test')).toBeVisible();
    });

    test('a clean run', async ({ app, page }) => {
      await app.goto('/settings/ledger');
      await page.getByRole('button', { name: 'הרץ בדיקה' }).click();
      await expect(app.toast('היתרות תואמות את הלדג׳ר במלואן')).toBeVisible();
      await expect(page.locator('main ol li')).toHaveCount(1);
      await expect(page.locator('main ol li')).toContainText('תואם');
    });

    test('a run with drift lists the items, ledger value first', async ({ app, api, page }) => {
      api.db.nextDrift = [{ item_id: ID.bag5060, ledger_on_hand: '1000', balance_on_hand: '980', location_id: 'loc-main', lot_id: '' }];
      await app.goto('/settings/ledger');
      await page.getByRole('button', { name: 'הרץ בדיקה' }).click();
      await expect(app.toast('נמצאו 1 פערים בין היתרות ללדג׳ר')).toBeVisible();
      const run = page.locator('main ol > li').first();
      await expect(run).toContainText('1 פערים');
      await expect(run.locator('tbody tr')).toContainText(['שקית אשפה 50×60 ס״מ']);
      await expect(run.locator('tbody tr td').nth(1)).toHaveText('1,000');
      await expect(run.locator('tbody tr td').nth(2)).toHaveText('980');
    });

    test('a failed run shows the message', async ({ app, api, page }) => {
      api.failNext({ method: 'POST', path: '/admin/ledger/rebuild', status: 503, body: { code: 'ledger.busy', status: 503, message_he: 'בדיקה אחרת רצה כרגע' } });
      await app.goto('/settings/ledger');
      await page.getByRole('button', { name: 'הרץ בדיקה' }).click();
      await expect(app.toast('בדיקה אחרת רצה כרגע')).toBeVisible();
    });
  });
});
