import { expect, ID, test } from '../fixtures';

test.describe('settings', () => {
  test('/settings opens the profile tab; the side nav switches tabs', async ({ app, page }) => {
    await app.goto('/settings');
    const nav = page.getByRole('navigation', { name: 'הגדרות' });
    // Each link carries its section's current value after the name.
    await expect(nav.getByRole('link')).toHaveText([
      /^פרופיל ויכולות/,
      /^פרטי העסק/,
      /^כללים/,
      /^קטגוריות ויחידות/,
      /^סיבות התאמה/,
      /^משתמשים והרשאות/,
      /^בדיקת יתרות/,
      /^מדריך/,
    ]);
    await expect(page.getByRole('heading', { name: 'יכולות' })).toBeVisible();
    for (const [label, path, marker] of [
      ['פרטי העסק', 'business', 'הלוגו נשמר בדפדפן הזה בלבד'],
      ['כללים', 'rules', 'מלאי שלילי'],
      ['קטגוריות ויחידות', 'catalog', 'יחידות מידה'],
      ['סיבות התאמה', 'reasons', 'סיבה חדשה'],
      ['בדיקת יתרות', 'ledger', 'בדיקת יתרות מול התנועות'],
      ['פרופיל ויכולות', 'profile', 'יכולות'],
    ] as const) {
      await nav.getByRole('link', { name: label }).click();
      await expect(page).toHaveURL(new RegExp(`/settings/${path}$`));
      await expect(page.locator('main')).toContainText(marker);
    }
  });

  test.describe('profile and capabilities', () => {
    test('names the active profile and lists every capability, grouped', async ({ app, page }) => {
      await app.goto('/settings/profile');
      // The profile is a note, not a heading: it is only where the business started (not switchable here).
      await expect(page.locator('#profile')).toContainText('פרופיל עסקי');
      await expect(page.getByRole('group', { name: 'מלאי ומחסן' })).toBeVisible();
      // 12 capabilities + the per-device forklift animation switch.
      await expect(page.getByRole('switch')).toHaveCount(13);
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
      // Its own row (the locations row also names it, as a dependent).
      await expect(page.locator('li').filter({ has: lots })).toContainText('דורש: מיקומים במחסן');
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

    test('rules are grouped under labelled sections and rows stay compact (ADM-P1-7)', async ({ app, page }) => {
      await page.setViewportSize({ width: 1440, height: 900 });
      await app.goto('/settings/rules');
      for (const h of ['מלאי', 'ספירות וקבלה', 'מסמכים והצעות מחיר']) {
        await expect(page.locator('main').getByRole('heading', { name: h, exact: true })).toBeVisible();
      }
      const row = page.locator('li#rule-negative');
      const box = await row.boundingBox();
      expect(box!.width).toBeLessThanOrEqual(721);
      const label = await row.getByText('מלאי שלילי', { exact: true }).boundingBox();
      const sw = await row.getByRole('switch').boundingBox();
      const gap = Math.max(label!.x - (sw!.x + sw!.width), sw!.x - (label!.x + label!.width));
      expect(gap).toBeLessThanOrEqual(320);
      await expect(page.getByRole('button', { name: 'שמור כללים' })).toBeDisabled();
      await expect(page.getByText('אין שינויים')).toBeVisible();
      await page.getByRole('switch', { name: 'אישור לפני רישום' }).click();
      await expect(page.getByText('אין שינויים')).toHaveCount(0);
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

    test('a non-numeric whole-number input is refused, not saved as 0', async ({ app, api, page }) => {
      await app.goto('/settings/rules');
      await page.locator('li').filter({ hasText: 'אופק שריון' }).getByRole('textbox').fill('abc');
      await expect(page.locator('[data-rule-error="reservation_window_days"]')).toHaveText('מספר ימים שלם בין 0 ל-365');
      await expect(page.getByRole('button', { name: 'שמור כללים' })).toBeDisabled();
      expect(api.callsTo('PATCH', '/tenant/rules')).toHaveLength(0);
    });
  });

  test.describe('adjustment reasons', () => {
    test('lists reasons with their state, note requirement and code', async ({ app, page }) => {
      await app.goto('/settings/reasons');
      const items = page.getByRole('table', { name: 'סיבות התאמה' }).locator('tbody tr');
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
      await expect(page.getByRole('table', { name: 'סיבות התאמה' }).locator('tbody tr')).toHaveCount(5);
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
      await expect(app.toast('היתרות תואמות את התנועות במלואן')).toBeVisible();
      await expect(page.locator('main ol li')).toHaveCount(1);
      await expect(page.locator('main ol li')).toContainText('תואם');
    });

    test('a run with drift lists the items, ledger value first', async ({ app, api, page }) => {
      api.db.nextDrift = [{ item_id: ID.bag5060, ledger_on_hand: '1000', balance_on_hand: '980', location_id: 'loc-main', lot_id: '' }];
      await app.goto('/settings/ledger');
      await page.getByRole('button', { name: 'הרץ בדיקה' }).click();
      await expect(app.toast('נמצאו 1 פערים בין היתרות לתנועות')).toBeVisible();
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

  test.describe('capabilities: locked state and undo (SET-1)', () => {
    test('a locked capability shows a lock, what it needs, and a link that turns the dependency on', async ({ app, api, page }) => {
      await app.goto('/settings/profile');
      const row = page.locator('#cap-lots');
      await expect(row).toHaveAttribute('data-locked', 'true');
      await expect(row).toContainText('נעול · דורש: מיקומים במחסן');
      // An off-but-free capability is not marked locked.
      await expect(page.locator('#cap-abc_counting')).not.toHaveAttribute('data-locked', 'true');
      await row.getByRole('button', { name: 'הפעל מיקומים במחסן' }).click();
      expect(api.callsTo('PATCH', '/tenant/capabilities')[0]!.body).toEqual({ on: ['locations'] });
      const t = app.toast('היכולת הופעלה: מיקומים במחסן');
      await expect(t).toBeVisible();
      await expect(t).toContainText('מפת המחסן תישמר בשרת');
      await expect(row).not.toHaveAttribute('data-locked', 'true');
      await expect(page.getByRole('switch', { name: 'אצוות ותוקף' })).toBeEnabled();
    });

    test('"בטל" on the toast restores the capability', async ({ app, api, page }) => {
      await app.goto('/settings/profile');
      await page.getByRole('switch', { name: 'ספקים' }).click();
      const t = app.toast('היכולת כובתה');
      await expect(t).toContainText('הקישור "ספקים" יוסתר מתפריט הצד');
      await expect(app.sidebar().getByRole('link', { name: 'ספקים' })).toHaveCount(0);
      await t.getByRole('button', { name: 'בטל' }).click();
      await expect(app.toast('השינוי בוטל')).toBeVisible();
      expect(api.callsTo('PATCH', '/tenant/capabilities').map((c) => c.body)).toEqual([{ off: ['suppliers'] }, { on: ['suppliers'] }]);
      await expect(page.getByRole('switch', { name: 'ספקים' })).toHaveAttribute('aria-checked', 'true');
      await expect(app.sidebar().getByRole('link', { name: 'ספקים' })).toBeVisible();
    });

    test('turning off a capability others depend on says so', async ({ app, api, page }) => {
      api.db.capabilities = [...api.db.capabilities, 'locations', 'lots'] as typeof api.db.capabilities;
      await app.goto('/settings/profile');
      await page.getByRole('switch', { name: 'מיקומים במחסן' }).click();
      await expect(app.toast('היכולת כובתה')).toContainText('שימו לב: אצוות ותוקף תלויה ביכולת הזו.');
    });
  });

  test.describe('business details (SET-2)', () => {
    test('saved to the server (logo on this device), validated, previewed and kept across reloads', async ({ app, api, page }) => {
      await app.goto('/settings/business');
      await expect(page.locator('#biz-logo')).toContainText('הלוגו נשמר בדפדפן הזה בלבד');
      await page.getByLabel('שם העסק').fill('פלסטיק פלוס בע״מ');
      await page.getByLabel('כתובת').fill('האורגים 5, חולון');
      const tax = page.getByLabel('ח.פ. / עוסק מורשה');
      await tax.fill('513456781');
      await tax.blur();
      await expect(page.getByText('המספר לא תקין: 9 ספרות עם ספרת ביקורת.')).toBeVisible();
      await expect(page.getByText('לא נשמר עד שמספר ח.פ. יהיה תקין.')).toBeVisible();
      await tax.fill('513456780');
      await expect(page.getByText('נשמר · לפני רגע')).toBeVisible();
      const preview = page.getByRole('complementary', { name: 'תצוגה מקדימה של ראש מסמך' });
      await expect(preview).toContainText('פלסטיק פלוס בע״מ');
      await expect(preview).toContainText('ח.פ. 513456780');
      await expect(preview).toContainText('האורגים 5, חולון');

      // A logo: a 1×1 PNG.
      const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64');
      await page.getByLabel('קובץ לוגו').setInputFiles({ name: 'logo.png', mimeType: 'image/png', buffer: png });
      await expect(page.getByRole('img', { name: 'הלוגו של העסק' })).toBeVisible();
      await expect(page.getByRole('button', { name: 'החלף לוגו' })).toBeVisible();
      await expect(page.getByText('נשמר · לפני רגע')).toBeVisible();

      expect(api.db.tenantProfile).toMatchObject({ name_he: 'פלסטיק פלוס בע״מ', tax_id: '513456780', address: 'האורגים 5, חולון' });
      await page.reload();
      await expect(page.getByLabel('שם העסק')).toHaveValue('פלסטיק פלוס בע״מ');
      await expect(page.getByLabel('ח.פ. / עוסק מורשה')).toHaveValue('513456780');
      await expect(page.getByRole('img', { name: 'הלוגו של העסק' })).toBeVisible();
      await page.getByRole('button', { name: 'הסר לוגו' }).click();
      await expect(page.getByRole('img', { name: 'הלוגו של העסק' })).toHaveCount(0);
    });

    test('details this browser kept before B1 go to the server once; the logo stays here', async ({ app, api, page }) => {
      await page.addInitScript(() => {
        if (sessionStorage.getItem('seeded')) return;
        sessionStorage.setItem('seeded', '1');
        localStorage.setItem('pplus.business.v1', JSON.stringify({ name: 'שקיות הצפון', tax_id: '513456780', address: 'האורגים 5', logo: 'data:image/png;base64,AA==' }));
      });
      await app.goto('/today');
      await expect.poll(() => api.db.tenantProfile).toMatchObject({ name_he: 'שקיות הצפון', tax_id: '513456780', address: 'האורגים 5' });
      await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('pplus.business.v1') ?? '{}'))).toEqual({ logo: 'data:image/png;base64,AA==' });
      await page.reload();
      await expect(page.locator('main#main')).toBeVisible();
      expect(api.callsTo('PATCH', '/tenant/profile')).toHaveLength(1);
    });

    test('a file that is not an image is refused', async ({ app, page }) => {
      await app.goto('/settings/business');
      await page.getByLabel('קובץ לוגו').setInputFiles({ name: 'a.txt', mimeType: 'text/plain', buffer: Buffer.from('x') });
      await expect(app.toast('הקובץ אינו תמונה')).toBeVisible();
    });
  });

  test.describe('categories and units (SET-2)', () => {
    test('lists both; a category in use cannot be deleted', async ({ app, page }) => {
      await app.goto('/settings/catalog');
      const cats = page.getByRole('table', { name: 'קטגוריות' });
      await expect(cats.locator('tbody tr')).toHaveCount(2);
      await expect(cats.locator('tbody tr').first()).toContainText('שקיות אשפה');
      await expect(cats.getByRole('button', { name: /^אי אפשר למחוק את שקיות אשפה/ })).toBeDisabled();
      await expect(page.getByRole('table', { name: 'יחידות מידה' }).locator('tbody tr')).toHaveCount(5);
    });

    test('add, rename, delete and undo a category', async ({ app, api, page }) => {
      await app.goto('/settings/catalog');
      await page.getByRole('button', { name: 'קטגוריה חדשה' }).click();
      const dlg = app.dialog('קטגוריה חדשה');
      await dlg.getByLabel(/^שם( \*)?$/).fill('שקיות קניות');
      await dlg.getByLabel(/^מזהה/).fill('Shopping Bags!');
      await expect(dlg.getByLabel(/^מזהה/)).toHaveValue('shoppingbags');
      await dlg.getByLabel(/^מזהה/).fill('shopping');
      await dlg.getByRole('button', { name: 'הוסף קטגוריה' }).click();
      await expect(app.toast('הקטגוריה נוספה')).toBeVisible();
      expect(api.callsTo('POST', '/categories')[0]!.body).toEqual({ name_he: 'שקיות קניות', name_en: null, slug: 'shopping', sort: 3 });
      const cats = page.getByRole('table', { name: 'קטגוריות' });
      await expect(cats.locator('tbody tr')).toHaveCount(3);

      await cats.getByRole('button', { name: 'ערוך שקיות קניות' }).click();
      const edit = app.dialog('עריכת קטגוריה');
      await edit.getByLabel(/^שם( \*)?$/).fill('שקיות קניות ממותגות');
      await edit.getByRole('button', { name: 'שמור' }).click();
      await expect(app.toast('הקטגוריה עודכנה')).toBeVisible();
      await expect(cats).toContainText('שקיות קניות ממותגות');

      await cats.getByRole('button', { name: 'מחק שקיות קניות ממותגות' }).click();
      const t = app.toast('הקטגוריה "שקיות קניות ממותגות" נמחקה');
      await expect(t).toBeVisible();
      await expect(cats.locator('tbody tr')).toHaveCount(2);
      await t.getByRole('button', { name: 'בטל' }).click();
      await expect(app.toast('הקטגוריה הוחזרה')).toBeVisible();
      await expect(cats.locator('tbody tr')).toHaveCount(3);
      expect(api.callsTo('POST', '/categories')[1]!.body).toMatchObject({ slug: 'shopping', name_he: 'שקיות קניות ממותגות' });
    });

    test('a duplicate slug shows the server message', async ({ app, page }) => {
      await app.goto('/settings/catalog');
      await page.getByRole('button', { name: 'קטגוריה חדשה' }).click();
      const dlg = app.dialog('קטגוריה חדשה');
      await dlg.getByLabel(/^שם( \*)?$/).fill('עוד אשפה');
      await dlg.getByLabel(/^מזהה/).fill('trash');
      await dlg.getByRole('button', { name: 'הוסף קטגוריה' }).click();
      await expect(app.toast('הערך כבר קיים')).toBeVisible();
      await expect(dlg).toBeVisible();
    });

    test('add a unit, edit it (code locked), delete an unused one; the server refuses one in a chain', async ({ app, api, page }) => {
      for (const it of api.db.items) if (it.display_uom_code === 'carton') it.display_uom_code = 'roll';
      await app.goto('/settings/catalog');
      const uoms = page.getByRole('table', { name: 'יחידות מידה' });
      await page.getByRole('button', { name: 'יחידה חדשה' }).click();
      const dlg = app.dialog('יחידת מידה חדשה');
      await dlg.getByLabel(/^שם/).fill('חבילה');
      await dlg.getByLabel(/^קוד/).fill('pack');
      await dlg.getByLabel('ספרות אחרי הנקודה').selectOption('2');
      await dlg.getByRole('button', { name: 'הוסף יחידה' }).click();
      await expect(app.toast('היחידה נוספה')).toBeVisible();
      expect(api.callsTo('POST', '/uoms')[0]!.body).toEqual({ name_he: 'חבילה', precision: 2, is_weight: false, code: 'pack' });
      await expect(uoms.locator('tbody tr')).toHaveCount(6);

      await uoms.getByRole('button', { name: 'ערוך חבילה' }).click();
      const edit = app.dialog('עריכת יחידת מידה');
      await expect(edit.getByLabel(/^קוד/)).toBeDisabled();
      await edit.getByRole('switch', { name: 'יחידת משקל' }).click();
      await edit.getByRole('button', { name: 'שמור' }).click();
      await expect(app.toast('היחידה עודכנה')).toBeVisible();
      expect(api.callsTo('PATCH', '/uoms/pack')[0]!.body).toEqual({ name_he: 'חבילה', precision: 2, is_weight: true });

      await uoms.getByRole('button', { name: 'מחק משטח' }).click();
      await expect(app.toast('היחידה "משטח" נמחקה')).toBeVisible();
      await expect(uoms.locator('tbody tr')).toHaveCount(5);

      // "קרטון" is now only inside a unit chain, so the list cannot tell; the server says no.
      await uoms.getByRole('button', { name: 'מחק קרטון' }).click();
      await expect(app.toast('יש מוצרים שמשתמשים ביחידה הזו')).toBeVisible();
      await expect(uoms.locator('tbody tr')).toHaveCount(5);
    });
  });

  test('users and permissions is a real tab: users, invitations and my two-step verification', async ({ app, page }) => {
    await app.goto('/settings');
    await expect(page.getByRole('navigation', { name: 'הגדרות' }).getByRole('link', { name: /משתמשים והרשאות/ })).toHaveCount(1);
    await app.goto('/settings/users');
    const s = page.locator('#users');
    await expect(s.getByRole('table', { name: 'משתמשים' })).toBeVisible();
    await expect(s.getByRole('button', { name: 'הזמן משתמש' })).toBeVisible();
    await expect(s.getByRole('heading', { name: 'אימות דו-שלבי (TOTP)' })).toBeVisible();
    await expect(s).not.toContainText('בקרוב');
  });

  test.describe('search (SET-3)', () => {
    test('filters the nav and lists matching settings; Enter opens the first and marks it', async ({ app, page }) => {
      await app.goto('/settings');
      const box = page.getByRole('searchbox', { name: 'חיפוש בהגדרות' });
      await box.fill('ברקוד');
      const nav = page.getByRole('navigation', { name: 'הגדרות' });
      await expect(nav.getByRole('link')).toHaveText([/^פרופיל ויכולות/]);
      const results = page.getByRole('list', { name: 'תוצאות חיפוש בהגדרות' });
      await expect(results.getByRole('link').first()).toContainText('ברקוד');
      await box.press('Enter');
      await expect(page).toHaveURL(/\/settings\/profile#cap-barcode$/);
      await expect(page.locator('#cap-barcode')).toHaveAttribute('data-flash', '');
      await expect(box).toHaveValue('');
    });

    test('finds a rule without the gershayim and deep-links to it', async ({ app, page }) => {
      await app.goto('/settings/guide');
      const box = page.getByRole('searchbox', { name: 'חיפוש בהגדרות' });
      await box.fill('מעמ');
      await page.getByRole('list', { name: 'תוצאות חיפוש בהגדרות' }).getByRole('link', { name: /מע״מ/ }).click();
      await expect(page).toHaveURL(/\/settings\/rules#rule-vat$/);
      await expect(page.locator('#rule-vat')).toBeVisible();
    });

    test('the command palette finds single settings and deep-links to them', async ({ app, page }) => {
      await app.goto('/today');
      await page.keyboard.press('Control+k');
      const dlg = app.dialog('חיפוש ופעולות');
      await dlg.getByRole('combobox').fill('סיבת התאמה');
      const group = dlg.getByRole('group', { name: 'הגדרות' });
      await expect(group.getByRole('option')).toContainText(['סיבת התאמה חדשה']);
      await group.getByRole('option', { name: /סיבת התאמה חדשה/ }).click();
      await expect(page).toHaveURL(/\/settings\/reasons#reason-new$/);
      await expect(page.locator('#reason-new')).toHaveAttribute('data-flash', '');
    });

    test('no match says so; Escape clears', async ({ app, page }) => {
      await app.goto('/settings');
      const box = page.getByRole('searchbox', { name: 'חיפוש בהגדרות' });
      await box.fill('זזזזז');
      await expect(page.getByText('לא נמצאו הגדרות בשם הזה.')).toBeVisible();
      await expect(page.getByRole('navigation', { name: 'הגדרות' }).getByRole('link')).toHaveCount(0);
      await box.press('Escape');
      await expect(box).toHaveValue('');
      await expect(page.getByRole('navigation', { name: 'הגדרות' }).getByRole('link')).toHaveCount(8);
    });
  });
});
