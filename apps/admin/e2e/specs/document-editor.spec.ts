import { expect, ID, problem, test, type App } from '../fixtures';

const partner = (app: App) => app.page.getByRole('combobox', { name: /^(ספק|לקוח)/ });
const reason = (app: App) => app.page.getByRole('combobox', { name: /^סיבה/ });
// The line's item picker: "בחר מוצר" while empty, "מוצר: <name>" once chosen (not the row's "ערוך פריסת מוצר" button).
const picker = (app: App, n = 1) =>
  app.page.locator('table tbody tr').nth(n - 1).getByRole('button', { name: /^(בחר מוצר$|מוצר:)/ });
const qty = (app: App, n = 1) => app.page.getByLabel(`כמות בשורה ${n}`, { exact: true });
const unit = (app: App, n = 1) => app.page.getByLabel(`יחידה בשורה ${n}`, { exact: true });
const summary = (app: App) => app.page.getByRole('complementary', { name: 'סיכום המסמך' });
const footer = (app: App) => app.page.getByRole('region', { name: 'פעולות המסמך' });
const expected = (app: App, n = 1) => app.page.getByLabel(`כמות צפויה בשורה ${n}`);
/** Shows the "צפוי" column (hidden unless the document compares against an order, EDT-3). */
const showExpected = (app: App) => app.page.getByRole('button', { name: 'השווה לכמות צפויה' }).click();
/**
 * Types like a hardware scanner: the whole code within milliseconds, then Enter. The burst runs
 * inside the page, because keyboard.type sends one round trip per key and under a loaded machine
 * the gaps outgrow the detector's 50 ms, so the "scan" reads as human typing. Each key is a keydown
 * on the focused element; a printable key the page does not cancel lands in a focused field the way
 * the browser types it (value + input event), so "the scanner typed into a field" stays covered.
 * The detector's timing rules have their own unit tests (logic.test.ts).
 */
async function scan(app: App, code: string) {
  await app.page.evaluate((keys) => {
    for (const key of [...keys, 'Enter']) {
      const el = document.activeElement ?? document.body;
      const typed = el.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, composed: true }));
      if (typed && key.length === 1 && (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement)) {
        const set = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value')!.set!;
        set.call(el, el.value.slice(0, el.selectionStart ?? el.value.length) + key + el.value.slice(el.selectionEnd ?? el.value.length));
        el.dispatchEvent(new Event('input', { bubbles: true }));
      }
      el.dispatchEvent(new KeyboardEvent('keyup', { key, bubbles: true, composed: true }));
    }
  }, [...code]);
}

async function confirmPost(app: App, title: string, confirm: RegExp | string) {
  const dlg = app.dialog(title);
  await expect(dlg).toBeVisible();
  await dlg.getByRole('button', { name: confirm }).click();
}

test.describe('new receipt', () => {
  test.beforeEach(async ({ app }) => {
    await app.goto('/receipts/new');
  });

  test('blank form: title, fields and one empty line', async ({ app, page }) => {
    await expect(app.heading()).toHaveText('קבלת סחורה חדשה');
    await expect(partner(app).locator('option')).toHaveText(['בחר ספק', 'פלסטופק', 'אלפא פלסט']);
    await expect(page.getByLabel('תאריך')).toHaveValue(new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem' }).format(new Date()));
    await expect(page.getByText('מונע רישום כפול של אותה תעודה')).toBeVisible();
    await expect(app.rows()).toHaveCount(1);
    await expect(qty(app)).toBeDisabled();
    await expect(unit(app)).toBeDisabled();
    await expect(page.getByRole('button', { name: 'מחק טיוטה' })).toHaveCount(0);
  });

  test('post with nothing filled: errors, no request', async ({ app, api, page }) => {
    await page.getByRole('button', { name: 'רשום קבלה' }).click();
    await expect(app.toast('בחר ספק')).toBeVisible();
    await expect(page.getByRole('alert').filter({ hasText: 'הוסף לפחות שורה אחת עם מוצר' })).toBeVisible();
    await expect(partner(app)).toHaveAttribute('aria-invalid', 'true');
    expect(api.calls.filter((c) => c.method !== 'GET')).toHaveLength(0);
  });

  test('item picker: search, select, unit defaults to the display unit, live "after" balance', async ({ app }) => {
    await app.pickItem(picker(app), '75x90', 'BAG-75x90-28-LD');
    await expect(picker(app)).toHaveAccessibleName(/^מוצר: שקית אשפה 75×90/);
    await expect(unit(app)).toHaveValue('carton');
    await expect(unit(app).locator('option')).toHaveText(['קרטונים', 'גלילים', 'יח׳']);
    const row = app.rows().first();
    await expect(row.getByRole('button', { name: /^במלאי: 30 קרטונים/ })).toBeVisible();
    await qty(app).fill('4');
    await expect(row).toContainText('34 קר׳');
    await unit(app).selectOption('roll');
    await expect(row).toContainText('30.4 קר׳');
    // Only digits and a dot are accepted.
    await qty(app).fill('');
    await qty(app).pressSequentially('1a2,5');
    await expect(qty(app)).toHaveValue('125');
  });

  test('item picker: a scanned barcode + Enter picks the exact item', async ({ app, page }) => {
    await picker(app).click();
    await page.getByPlaceholder('שם, מק״ט, ברקוד או מידה').fill('7290000000024');
    await page.keyboard.press('Enter');
    await expect(picker(app)).toHaveAccessibleName(/^מוצר: שקית אשפה 50×60/);
  });

  test('item picker: inactive items are hidden; no match shows a hint', async ({ app, page }) => {
    await picker(app).click();
    await page.getByPlaceholder('שם, מק״ט, ברקוד או מידה').fill('ישנה');
    await expect(page.getByText('אין מוצר כזה. נסה מק״ט או מידה.')).toBeVisible();
    await expect(page.getByRole('listbox').getByRole('option')).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(picker(app)).toHaveAccessibleName('בחר מוצר');
  });

  test('item picker: an item already in the document is marked', async ({ app, page }) => {
    await app.pickItem(picker(app), '75x90', 'BAG-75x90');
    await page.getByRole('button', { name: 'הוסף שורה' }).click();
    // The new line's picker is focused; open it and look for the item.
    await page.keyboard.press('Enter');
    await page.getByPlaceholder('שם, מק״ט, ברקוד או מידה').fill('75x90');
    await expect(page.getByRole('listbox').getByRole('option').first()).toContainText('כבר במסמך');
    await page.keyboard.press('Escape');
  });

  test('add and remove lines', async ({ app, page }) => {
    await page.getByRole('button', { name: 'הוסף שורה' }).click();
    await page.getByRole('button', { name: 'הוסף שורה' }).click();
    await expect(app.rows()).toHaveCount(3);
    await expect(picker(app, 3)).toBeFocused();
    await page.getByRole('button', { name: 'הסר שורה 2' }).click();
    await expect(app.rows()).toHaveCount(2);
    // Removing the only filled line resets it instead of leaving none.
    await page.getByRole('button', { name: 'הסר שורה 2' }).click();
    await app.pickItem(picker(app), 'BAG-50');
    await page.getByRole('button', { name: 'הסר שורה 1' }).click();
    await expect(app.rows()).toHaveCount(1);
    await expect(picker(app)).toHaveAccessibleName('בחר מוצר');
  });

  test('a line with an item but no quantity is rejected', async ({ app, page }) => {
    await partner(app).selectOption(ID.plastopack);
    await app.pickItem(picker(app), 'BAG-50');
    await page.getByRole('button', { name: 'רשום קבלה' }).click();
    await expect(app.toast('הזן כמות גדולה מ-0')).toBeVisible();
    await expect(qty(app)).toHaveAttribute('aria-invalid', 'true');
  });

  test('expected quantity: >20 % difference needs an acknowledgement', async ({ app, page }) => {
    await partner(app).selectOption(ID.plastopack);
    await app.pickItem(picker(app), 'BAG-50');
    await qty(app).fill('10');
    await showExpected(app);
    await expected(app).fill('5');
    await expect(app.rows().first()).toContainText('+5 (+100%)');
    const ack = page.getByRole('checkbox');
    await expect(ack.locator('xpath=..')).toContainText('בשורה אחת הכמות שונה מהצפוי ביותר מ-20%');
    await page.getByRole('button', { name: 'רשום קבלה' }).click();
    await expect(page.getByText('סמן שבדקת את ההפרש מההזמנה').first()).toBeVisible();
    await expect(app.dialog()).toHaveCount(0);
    await ack.check();
    await page.getByRole('button', { name: 'רשום קבלה' }).click();
    await expect(app.dialog('רשום קבלה?')).toBeVisible();
  });

  test('a difference within 20 % shows but needs no acknowledgement', async ({ app, page }) => {
    await app.pickItem(picker(app), 'BAG-50');
    await qty(app).fill('11');
    await showExpected(app);
    await expected(app).fill('10');
    await expect(app.rows().first()).toContainText('+1 (+10%)');
    await expect(page.getByRole('checkbox')).toHaveCount(0);
  });

  test('Ctrl+S creates the draft and moves to its address (no "שמור טיוטה" button)', async ({ app, api, page }) => {
    await expect(page.getByRole('button', { name: 'שמור טיוטה' })).toHaveCount(0);
    await partner(app).selectOption(ID.alfa);
    await page.getByLabel('מס׳ תעודת משלוח של הספק').fill('DN-9');
    await page.getByLabel('הערות').fill('הגיע חלקי');
    await app.pickItem(picker(app), '75x90', 'BAG-75x90');
    await showExpected(app);
    await expected(app).fill('4');
    await qty(app).fill('4');
    await page.keyboard.press('Control+s');
    await expect(app.toast('הטיוטה נשמרה')).toBeVisible();
    await expect(page).toHaveURL(/\/documents\/doc-receipt-\d+$/);
    await expect(app.heading()).toContainText('טיוטת קבלה');
    await expect(app.heading()).toContainText('טיוטה');
    expect(api.callsTo('POST', '/receipts')[0]!.body).toEqual({
      external_ref: 'DN-9',
      notes: 'הגיע חלקי',
      supplier_id: ID.alfa,
      lines: [{ item_id: ID.bag7590, qty: '4', uom_code: 'carton', note: null, expected_qty: '4' }],
    });
  });

  test('a backdated date is sent as noon Israel time', async ({ app, api, page }) => {
    await partner(app).selectOption(ID.alfa);
    await page.getByLabel('תאריך').fill('2026-01-15');
    await app.pickItem(picker(app), 'BAG-50');
    await qty(app).fill('1');
    await page.keyboard.press('Control+s');
    await expect(app.toast('הטיוטה נשמרה')).toBeVisible();
    expect((api.callsTo('POST', '/receipts')[0]!.body as { occurred_at: string }).occurred_at).toBe('2026-01-15T10:00:00.000Z');
  });

  test('post: confirm dialog names the consequence; cancel posts nothing', async ({ app, api, page }) => {
    await partner(app).selectOption(ID.plastopack);
    await app.pickItem(picker(app), '75x90', 'BAG-75x90');
    await qty(app).fill('4');
    await page.getByRole('button', { name: 'רשום קבלה' }).click();
    const dlg = app.dialog('רשום קבלה?');
    await expect(dlg).toContainText('ירשום תנועת כניסה אחת מפלסטופק למחסן ויעדכן יתרות.');
    await expect(dlg).toContainText('שקית אשפה 75×90 ס״מ');
    await expect(dlg).toContainText('+4 קר׳');
    await expect(dlg).toContainText('לא ניתן לערוך לאחר מכן');
    await dlg.getByRole('button', { name: 'ביטול' }).click();
    await expect(dlg).toHaveCount(0);
    expect(api.calls.filter((c) => c.method === 'POST')).toHaveLength(0);
  });

  test('post: the confirm button is not auto-focused, so Enter cannot post by accident', async ({ app, api, page }) => {
    await partner(app).selectOption(ID.plastopack);
    await app.pickItem(picker(app), '75x90', 'BAG-75x90');
    await qty(app).fill('4');
    await page.getByRole('button', { name: 'רשום קבלה' }).click();
    const dlg = app.dialog('רשום קבלה?');
    await expect(dlg.getByRole('button', { name: 'רשום קבלה: שורה אחת' })).not.toBeFocused({ timeout: 2_000 });
    await page.keyboard.press('Enter');
    await page.waitForTimeout(300);
    expect(api.callsTo('POST', /\/post$/)).toHaveLength(0);
  });

  test('post: creates, posts, updates stock and shows the posted document', async ({ app, api, page }) => {
    await partner(app).selectOption(ID.plastopack);
    await app.pickItem(picker(app), '75x90', 'BAG-75x90');
    await qty(app).fill('4');
    await page.getByRole('button', { name: 'הוסף שורה' }).click();
    await app.pickItem(picker(app, 2), 'BAG-50');
    await qty(app, 2).fill('10');
    await page.getByRole('button', { name: 'רשום קבלה' }).click();
    await confirmPost(app, 'רשום קבלה?', 'רשום קבלה: 2 שורות');
    await expect(app.toast('קבלה RCT-000004 נרשמה: 2 תנועות במלאי')).toBeVisible();
    await expect(app.heading()).toContainText('קבלה RCT-000004');
    await expect(app.heading()).toContainText('נרשם');
    expect(api.db.items.find((i) => i.id === ID.bag7590)!.on_hand).toBe(8500);
    const post = api.callsTo('POST', /\/documents\/.+\/post$/)[0]!;
    // Posts the version the last save returned (autosave may have created and patched the draft first).
    expect(post.body).toEqual({ version: api.callsTo('PATCH', /\/documents\//).length + 1 });
    // Read-only now: no inputs, the posted actions instead.
    await expect(page.getByLabel('כמות בשורה 1')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'תנועה הפוכה' })).toBeVisible();
  });

  test('desktop summary: supplier, totals, impact and checklist', async ({ app, page }) => {
    const s = summary(app);
    await expect(s).toContainText('לפני הרישום');
    await expect(s).toContainText('עוד אין שורות עם כמות.');
    await partner(app).selectOption(ID.plastopack);
    await expect(s).toContainText('פלסטופק');
    await expect(s).toContainText('זמן אספקה 7 ימים');
    await app.pickItem(picker(app), 'BAG-50');
    await qty(app).fill('60');
    await expect(s).toContainText('גלילים');
    await expect(s).toContainText('60');
    await expect(s).toContainText('מה יקרה למלאי');
    await expect(s).toContainText('יחזור מעל נקודת ההזמנה');
    await expect(s).toContainText('מוכן לרישום');
    await s.getByRole('link', { name: 'פלסטופק' }).click();
    await expect(page).toHaveURL(new RegExp(`/suppliers/${ID.plastopack}$`));
  });

  test('a lone supplier is preselected', async ({ app, api, page }) => {
    api.db.suppliers = api.db.suppliers.filter((s) => s.id === ID.plastopack);
    await page.reload();
    await expect(partner(app)).toHaveValue(ID.plastopack);
  });

  test('inactive suppliers are not offered', async ({ app, api, page }) => {
    api.db.suppliers.find((s) => s.id === ID.alfa)!.is_active = false;
    await page.reload();
    await expect(partner(app).locator('option')).toHaveText(['בחר ספק', 'פלסטופק']);
  });

  test('leaving with unsaved changes asks first', async ({ page }) => {
    await page.getByLabel('הערות').fill('לא נשמר');
    const dialog = page.waitForEvent('dialog');
    await page.close({ runBeforeUnload: true });
    expect((await dialog).type()).toBe('beforeunload');
  });

  test('the back link returns to the list', async ({ page }) => {
    await page.locator('main').getByRole('link', { name: 'קבלות' }).click();
    await expect(page).toHaveURL(/\/receipts$/);
  });
});

test.describe('new shipment', () => {
  test('negative stock blocks posting and says why', async ({ app, page }) => {
    await app.goto(`/shipments/new?items=${ID.bag100}`);
    await partner(app).selectOption(ID.holon);
    await qty(app).fill('5');
    await expect(app.rows().first().getByRole('alert')).toContainText('יגרום ליתרה שלילית');
    const post = page.getByRole('button', { name: 'רשום משלוח' });
    await expect(post).toBeDisabled();
    await expect(post).toHaveAttribute('title', 'יש שורות שיגרמו ליתרה שלילית');
    await expect(footer(app)).toContainText('לא ניתן לרשום: יש יתרה שלילית');
    await expect(summary(app)).toContainText('יתרה שלילית');
    // A draft can still be saved.
    await page.keyboard.press('Control+s');
    await expect(app.toast('הטיוטה נשמרה')).toBeVisible();
  });

  test('with the negative-stock rule on, it posts', async ({ app, api, page }) => {
    api.db.rules.allow_negative_stock = true;
    await app.goto(`/shipments/new?items=${ID.bag100}`);
    await partner(app).selectOption(ID.holon);
    await qty(app).fill('5');
    await page.getByRole('button', { name: 'רשום משלוח' }).click();
    await confirmPost(app, 'רשום משלוח?', 'רשום משלוח: שורה אחת');
    await expect(app.toast(/משלוח SHP-000003 נרשם/)).toBeVisible();
    expect(api.db.items.find((i) => i.id === ID.bag100)!.on_hand).toBe(-5);
  });

  test('confirm text and the − sign for a shipment; summary flags dropping below reorder', async ({ app, page }) => {
    await app.goto(`/shipments/new?items=${ID.bag7590}`);
    await partner(app).selectOption(ID.holon);
    await qty(app).fill('25');
    await expect(summary(app)).toContainText('יירד מתחת לנקודת ההזמנה (10)');
    await expect(summary(app)).toContainText('רשות מקומית, שוטף+60');
    await page.getByRole('button', { name: 'רשום משלוח' }).click();
    const dlg = app.dialog('רשום משלוח?');
    await expect(dlg).toContainText('ירשום תנועת יציאה אחת מהמחסן לעיריית חולון ויוריד מהמלאי.');
    await expect(dlg).toContainText('−25 קר׳');
  });

  test('prefill from ?items= with several items', async ({ app }) => {
    await app.goto(`/shipments/new?items=${ID.bag7590},${ID.bag5060}`);
    await expect(app.rows()).toHaveCount(2);
    await expect(picker(app, 2)).toHaveAccessibleName(/^מוצר: שקית אשפה 50×60/);
    await expect(unit(app, 2)).toHaveValue('roll');
  });

  test('server stock.negative: names the item', async ({ app, api, page }) => {
    await app.goto(`/shipments/new?items=${ID.bag5060}`);
    await partner(app).selectOption(ID.holon);
    await qty(app).fill('10');
    api.db.items.find((i) => i.id === ID.bag5060)!.on_hand = 0; // stock moved meanwhile
    await page.getByRole('button', { name: 'רשום משלוח' }).click();
    await confirmPost(app, 'רשום משלוח?', /^רשום משלוח:/);
    await expect(app.toast(/הרישום נכשל: שקית אשפה 50×60 ס״מ יגיע ליתרה שלילית/)).toBeVisible();
    await expect(app.dialog()).toHaveCount(0);
  });

  test('server stock.busy: toast offers "נסה שוב", which posts', async ({ app, api, page }) => {
    await app.goto(`/shipments/new?items=${ID.bag7590}`);
    await partner(app).selectOption(ID.holon);
    await qty(app).fill('1');
    api.failNext({ method: 'POST', path: /\/post$/, status: 409, body: problem(409, 'stock.busy', 'נעול') });
    await page.getByRole('button', { name: 'רשום משלוח' }).click();
    await confirmPost(app, 'רשום משלוח?', /^רשום משלוח:/);
    const t = app.toast('היתרה נעולה כרגע על ידי רישום אחר');
    await expect(t).toBeVisible();
    await t.getByRole('button', { name: 'נסה שוב' }).click();
    await expect(app.toast(/משלוח SHP-000003 נרשם/)).toBeVisible();
  });

  test('approval flow: "אשר לרישום", then post', async ({ app, api, page }) => {
    api.db.rules.require_approval_before_post = true;
    await app.goto(`/shipments/new?items=${ID.bag7590}`);
    await partner(app).selectOption(ID.holon);
    await qty(app).fill('1');
    await expect(page.getByRole('button', { name: 'רשום משלוח' })).toHaveCount(0);
    await page.getByRole('button', { name: 'אשר לרישום' }).click();
    await expect(app.toast('המסמך אושר וממתין לרישום')).toBeVisible();
    await expect(app.heading()).toContainText('מאושר');
    await page.getByRole('button', { name: 'רשום משלוח' }).click();
    await confirmPost(app, 'רשום משלוח?', /^רשום משלוח:/);
    await expect(app.toast(/משלוח SHP-000003 נרשם/)).toBeVisible();
  });

  test('a validation problem lists the field messages', async ({ app, api, page }) => {
    await app.goto(`/shipments/new?items=${ID.bag7590}`);
    await partner(app).selectOption(ID.holon);
    await qty(app).fill('1');
    api.failNext({
      method: 'POST',
      path: '/shipments',
      status: 422,
      body: problem(422, 'validation.failed', 'לא תקין', { errors: [{ loc: ['body', 'lines', 0, 'qty'], message_he: 'כמות לא תקינה' }, { loc: ['body', 'notes'], message_he: 'הערה ארוכה מדי' }] }),
    });
    await page.keyboard.press('Control+s');
    await expect(app.toast('כמות לא תקינה. הערה ארוכה מדי')).toBeVisible();
    await expect(footer(app)).toContainText('שגיאה, נסה שוב');
  });

  test('offline save: says nothing was saved', async ({ app, api, page }) => {
    await app.goto(`/shipments/new?items=${ID.bag7590}`);
    await partner(app).selectOption(ID.holon);
    await qty(app).fill('1');
    api.offlineNext('POST', '/shipments');
    await page.keyboard.press('Control+s');
    await expect(app.toast('אין חיבור לשרת. השינויים לא נשמרו; נסה שוב.')).toBeVisible();
  });
});

test.describe('new adjustment', () => {
  test('reason is required; inactive reasons are not offered', async ({ app, page }) => {
    await app.goto(`/adjustments/new?item=${ID.vest1}`);
    await expect(app.heading()).toHaveText('התאמת מלאי חדשה');
    await expect(reason(app).locator('option')).toHaveText(['בחר סיבה', 'פחת או נזק', 'טעות ספירה', 'אחר']);
    await qty(app).fill('3');
    await page.getByRole('button', { name: 'רשום התאמה' }).click();
    await expect(app.toast('בחר סיבה. כל התאמה נרשמת עם סיבה.')).toBeVisible();
  });

  test('a reason that requires a note blocks until one is given', async ({ app, page }) => {
    await app.goto(`/adjustments/new?item=${ID.vest1}`);
    await reason(app).selectOption('other');
    await expect(page.getByLabel('הערות')).toHaveAttribute('placeholder', 'חובה עבור הסיבה הזו');
    await qty(app).fill('3');
    await page.getByRole('button', { name: 'רשום התאמה' }).click();
    await expect(app.toast('הסיבה „אחר” דורשת הערה')).toBeVisible();
    await page.getByLabel('הערות').fill('נמצא בספירה');
    await page.getByRole('button', { name: 'רשום התאמה' }).click();
    await expect(app.dialog('רשום התאמה?')).toBeVisible();
  });

  test('direction: "הפחתה" by default, "הוספה" flips the sign', async ({ app, api, page }) => {
    await app.goto(`/adjustments/new?item=${ID.vest1}`);
    const minus = page.getByRole('radio', { name: 'הפחתה' });
    const plus = page.getByRole('radio', { name: 'הוספה' });
    await expect(minus).toHaveAttribute('aria-checked', 'true');
    await reason(app).selectOption('count_error');
    await qty(app).fill('3');
    await expect(app.rows().first()).toContainText('987 יח׳');
    await plus.click();
    await expect(plus).toHaveAttribute('aria-checked', 'true');
    await expect(app.rows().first()).toContainText('993 יח׳');
    await page.getByRole('button', { name: 'רשום התאמה' }).click();
    const dlg = app.dialog('רשום התאמה?');
    await expect(dlg).toContainText('ירשום תנועת התאמה אחת (טעות ספירה) ויעדכן יתרות.');
    await expect(dlg).toContainText('+3');
    await dlg.getByRole('button', { name: 'רשום התאמה: שורה אחת' }).click();
    await expect(app.toast(/התאמה ADJ-000002 נרשמה/)).toBeVisible();
    expect(api.callsTo('POST', '/adjustments')[0]!.body).toMatchObject({ reason_code: 'count_error', lines: [{ qty: '3' }] });
    await expect(app.rows().first()).toContainText('הוספה');
  });

  test('a decrease is sent as a negative quantity', async ({ app, api, page }) => {
    await app.goto(`/adjustments/new?item=${ID.vest1}`);
    await reason(app).selectOption('damage');
    await qty(app).fill('2');
    await page.keyboard.press('Control+s');
    await expect(app.toast('הטיוטה נשמרה')).toBeVisible();
    expect(api.callsTo('POST', '/adjustments')[0]!.body).toMatchObject({ reason_code: 'damage', lines: [{ item_id: ID.vest1, qty: '-2' }] });
  });
});

test.describe('existing draft', () => {
  const draftId = (api: { db: { docs: { id: string; kind: string; status: string }[] } }) =>
    api.db.docs.find((d) => d.kind === 'receipt' && d.status === 'draft')!.id;

  test('autosave: shows the saved state, saves an edit by itself after a pause (EDT-2)', async ({ app, api, page }) => {
    await app.goto(`/documents/${draftId(api)}`);
    await expect(app.heading()).toContainText('טיוטת קבלה');
    await expect(partner(app)).toHaveValue(ID.plastopack);
    await expect(page.getByLabel('מס׳ תעודת משלוח של הספק')).toHaveValue('DN-4471');
    await expect(qty(app)).toHaveValue('50');
    await expect(footer(app)).toContainText('נשמר');
    await page.waitForTimeout(1_800);
    expect(api.callsTo('PATCH', /\/documents\//)).toHaveLength(0); // opening a draft saves nothing
    await page.getByLabel('מס׳ תעודת משלוח של הספק').fill('DN-4472');
    await expect(footer(app)).toContainText('שומר…');
    await expect(footer(app)).toContainText(/נשמר ב־\d\d:\d\d/, { timeout: 5_000 });
    expect(api.callsTo('PATCH', `/documents/${draftId(api)}`)[0]!.body).toMatchObject({
      version: 1,
      external_ref: 'DN-4472',
      partner_id: ID.plastopack,
      lines: [{ item_id: ID.bag5060, qty: '50', uom_code: 'roll' }],
    });
  });

  test('version conflict: says so and reloads the draft', async ({ app, api, page }) => {
    const id = draftId(api);
    await app.goto(`/documents/${id}`);
    // Someone else edits it only after this tab has loaded the draft (version 1).
    await expect(partner(app)).toHaveValue(ID.plastopack);
    await expect(footer(app)).toContainText('נשמר');
    api.db.docs.find((d) => d.id === id)!.version = 4;
    api.db.docs.find((d) => d.id === id)!.notes = 'שינוי של מישהו אחר';
    await page.getByLabel('הערות').fill('שינוי');
    await expect(app.toast('המסמך שונה בינתיים על ידי משתמש אחר')).toBeVisible({ timeout: 5_000 });
    await expect.poll(() => api.callsTo('GET', `/documents/${id}`).length).toBeGreaterThan(1);
    // Reset to the server's copy; the next edit saves against the fresh version.
    await expect(page.getByLabel('הערות')).toHaveValue('שינוי של מישהו אחר');
    await page.getByLabel('הערות').fill('אחרי הרענון');
    await expect.poll(() => api.callsTo('PATCH', `/documents/${id}`).length, { timeout: 5_000 }).toBe(2);
    expect(api.callsTo('PATCH', `/documents/${id}`)[1]!.body).toMatchObject({ version: 4, notes: 'אחרי הרענון' });
  });

  test('delete: confirm, then back to the list', async ({ app, api, page }) => {
    const id = draftId(api);
    await app.goto(`/documents/${id}`);
    await page.getByRole('button', { name: 'מחק טיוטה' }).click();
    let dlg = app.dialog('למחוק את הטיוטה?');
    await expect(dlg).toContainText('המלאי לא משתנה');
    await dlg.getByRole('button', { name: 'ביטול' }).click();
    await expect(dlg).toHaveCount(0);
    await page.getByRole('button', { name: 'מחק טיוטה' }).click();
    dlg = app.dialog('למחוק את הטיוטה?');
    await dlg.getByRole('button', { name: 'מחק טיוטה' }).click();
    await expect(app.toast('הטיוטה נמחקה')).toBeVisible();
    await expect(page).toHaveURL(/\/receipts$/);
    expect(api.db.docs.some((d) => d.id === id)).toBe(false);
  });

  test('posting an unchanged draft skips the save', async ({ app, api, page }) => {
    const id = draftId(api);
    await app.goto(`/documents/${id}`);
    await page.getByRole('button', { name: 'רשום קבלה' }).click();
    await confirmPost(app, 'רשום קבלה?', 'רשום קבלה: שורה אחת');
    await expect(app.toast('קבלה RCT-000004 נרשמה: תנועה אחת במלאי')).toBeVisible();
    expect(api.callsTo('PATCH', `/documents/${id}`)).toHaveLength(0);
  });
});

test.describe('posted document', () => {
  const docBy = (api: { db: { docs: { id: string; display_number: string | null }[] } }, n: string) =>
    api.db.docs.find((d) => d.display_number === n)!.id;

  test('read-only view with base quantities and links', async ({ app, api, page }) => {
    await app.goto(`/documents/${docBy(api, 'RCT-000001')}`);
    await expect(app.heading()).toContainText('קבלה RCT-000001');
    await expect(page.getByLabel('כמות בשורה 1')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'הוסף שורה' })).toHaveCount(0);
    await expect(app.rows()).toHaveCount(12);
    await expect(app.rows().first()).toContainText('10,000 יח׳');
    await expect(page.locator('main')).toContainText('DN-1001');
    await page.getByRole('region', { name: 'פרטי המסמך' }).getByRole('link', { name: 'פלסטופק' }).click();
    await expect(page).toHaveURL(new RegExp(`/suppliers/${ID.plastopack}$`));
  });

  test('item names link to the item', async ({ app, api, page }) => {
    await app.goto(`/documents/${docBy(api, 'SHP-000002')}`);
    await app.rows().first().getByRole('link').click();
    await expect(page).toHaveURL(new RegExp(`/items/${ID.bag7590}$`));
  });

  test('desktop summary for a posted document', async ({ app, api, page }) => {
    await app.goto(`/documents/${docBy(api, 'SHP-000002')}`);
    const s = summary(app);
    await expect(s).toContainText('רישום');
    await expect(s).toContainText('תנועות1');
    await expect(s).toContainText('ידני');
    await s.getByRole('link', { name: 'התנועות בספר התנועות' }).click();
    await expect(page).toHaveURL(new RegExp(`/moves\\?document=${docBy(api, 'SHP-000002')}$`));
  });

  test('"הצג בספר התנועות" opens the ledger for this document', async ({ app, api, page }) => {
    const id = docBy(api, 'SHP-000002');
    await app.goto(`/documents/${id}`);
    await page.getByRole('link', { name: 'הצג בספר התנועות' }).click();
    await expect(page).toHaveURL(new RegExp(`/moves\\?document=${id}$`));
    await expect(app.rows()).toHaveCount(1);
  });

  test('"הדפס" opens the print dialog', async ({ app, api, page }) => {
    await app.goto(`/documents/${docBy(api, 'SHP-000002')}`);
    await page.evaluate(() => {
      (window as unknown as { printed: number }).printed = 0;
      window.print = () => void ((window as unknown as { printed: number }).printed += 1);
    });
    await page.getByRole('button', { name: 'הדפס' }).click();
    expect(await page.evaluate(() => (window as unknown as { printed: number }).printed)).toBe(1);
  });

  test('reverse: confirm, then the reversal is linked both ways', async ({ app, api, page }) => {
    const id = docBy(api, 'SHP-000002');
    await app.goto(`/documents/${id}`);
    await page.getByRole('button', { name: 'תנועה הפוכה' }).click();
    let dlg = app.dialog('לבטל בתנועה הפוכה?');
    await expect(dlg).toContainText('תיווצר ותירשם משלוח חדשה שמבטלת את SHP-000002: הכמויות יחזרו למלאי');
    await dlg.getByRole('button', { name: 'ביטול' }).click();
    await expect(dlg).toHaveCount(0);
    await page.getByRole('button', { name: 'תנועה הפוכה' }).click();
    dlg = app.dialog('לבטל בתנועה הפוכה?');
    await dlg.getByRole('button', { name: 'צור תנועה הפוכה' }).click();
    await expect(app.toast('נרשמה תנועה הפוכה: משלוח SHP-000003')).toBeVisible();
    await expect(app.heading()).toContainText('SHP-000003');
    // One link beside the title names what it reverses (EDT-7).
    await expect(app.heading().getByRole('link', { name: 'מבטל את SHP-000002' })).toBeVisible();
    await expect(summary(app)).toContainText('מקורתנועה הפוכה');
    expect(api.db.items.find((i) => i.id === ID.bag7590)!.on_hand).toBe(8500);
    await app.heading().getByRole('link', { name: 'מבטל את SHP-000002' }).click();
    await expect(page).toHaveURL(new RegExp(`/documents/${id}$`));
    await expect(page.getByRole('button', { name: 'תנועה הפוכה' })).toHaveCount(0);
    await page.getByRole('link', { name: 'בוטל ב-SHP-000003' }).click();
    await expect(app.heading()).toContainText('SHP-000003');
  });

  test('a receipt reversal says quantities leave stock', async ({ app, api, page }) => {
    await app.goto(`/documents/${docBy(api, 'RCT-000001')}`);
    await page.getByRole('button', { name: 'תנועה הפוכה' }).click();
    await expect(app.dialog('לבטל בתנועה הפוכה?')).toContainText('הכמויות יירדו מהמלאי');
  });

  test('an adjustment shows its direction and reason read-only', async ({ app, api }) => {
    await app.goto(`/documents/${docBy(api, 'ADJ-000001')}`);
    await expect(app.rows().first()).toContainText('הפחתה');
    await expect(app.page.getByRole('region', { name: 'פרטי המסמך' })).toContainText('פחת או נזק');
    await expect(app.page.getByRole('region', { name: 'פרטי המסמך' })).toContainText('נקרע במחסן');
  });

  test('unknown document: the record-not-found page', async ({ app, page }) => {
    await app.goto('/documents/doc-missing');
    await expect(app.heading()).toHaveText('המסמך לא נמצא');
    await page.getByRole('link', { name: 'לרשימת הקבלות' }).click();
    await expect(page).toHaveURL(/\/receipts$/);
  });

  test('a server error (not 404) still offers a retry', async ({ app, api, page }) => {
    const id = docBy(api, 'SHP-000002');
    api.failNext({ method: 'GET', path: `/documents/${id}`, status: 500, times: 4, body: problem(500, 'x', 'טעינת המסמך נכשלה') });
    await app.goto(`/documents/${id}`);
    await expect(page.getByRole('alert')).toContainText('טעינת המסמך נכשלה', { timeout: 15_000 });
    await page.getByRole('button', { name: 'נסה שוב' }).click();
    await expect(app.heading()).toContainText('SHP-000002');
  });
});

test.describe('editor: keyboard and scanner (EDT-1)', () => {
  test('the empty line\'s item field has focus; Enter in a quantity opens the next line', async ({ app }) => {
    await app.goto('/receipts/new');
    await expect(picker(app)).toBeFocused();
    await app.pickItem(picker(app), 'BAG-50');
    await qty(app).fill('3');
    await qty(app).press('Enter');
    await expect(app.rows()).toHaveCount(2);
    await expect(picker(app, 2)).toBeFocused();
  });

  test('a scan anywhere adds the item, a second scan adds one more, exact lookup by barcode', async ({ app, api, page }) => {
    await app.goto('/receipts/new');
    await page.locator('main h1').click(); // focus on nothing in particular
    await scan(app, '7290000000024');
    await expect(picker(app)).toHaveAccessibleName(/^מוצר: שקית אשפה 50×60/);
    await expect(qty(app)).toHaveValue('1');
    await expect(unit(app)).toHaveValue('roll');
    await expect(app.toast(/נסרק: שקית אשפה 50×60/)).toBeVisible();
    expect(api.callsTo('GET', '/items').some((c) => c.query.barcode === '7290000000024')).toBe(true);
    await scan(app, '7290000000024');
    await expect(qty(app)).toHaveValue('2');
    await expect(app.rows()).toHaveCount(1);
    // A different item goes on a new line.
    await scan(app, '7290000000017');
    await expect(app.rows()).toHaveCount(2);
    await expect(picker(app, 2)).toHaveAccessibleName(/^מוצר: שקית אשפה 75×90/);
    await expect(qty(app, 2)).toHaveValue('1');
  });

  test('a scan while a quantity field has focus leaves that field as it was', async ({ app }) => {
    await app.goto(`/receipts/new?items=${ID.bag7590}`);
    await qty(app).fill('4');
    await qty(app).focus();
    await scan(app, '7290000000024');
    await expect(app.rows()).toHaveCount(2);
    await expect(qty(app)).toHaveValue('4');
    await expect(qty(app, 2)).toHaveValue('1');
  });

  test('typing at human speed in a quantity is not a scan', async ({ app, page }) => {
    await app.goto(`/receipts/new?items=${ID.bag7590}`);
    await qty(app).pressSequentially('7290000', { delay: 120 });
    await page.keyboard.press('Enter');
    await expect(qty(app)).toHaveValue('7290000');
    await expect(app.rows()).toHaveCount(2); // Enter in a quantity → new line, not a lookup
  });

  test('an unknown barcode says so and changes nothing', async ({ app, page }) => {
    await app.goto('/receipts/new');
    await page.locator('main h1').click();
    await scan(app, '1111111111111');
    await expect(app.toast('הברקוד 1111111111111 לא נמצא בקטלוג')).toBeVisible();
    await expect(picker(app)).toHaveAccessibleName('בחר מוצר');
  });

  test('Ctrl+Enter opens the post dialog, Ctrl+Enter there posts', async ({ app, api, page }) => {
    await app.goto(`/receipts/new?items=${ID.bag7590}`);
    await partner(app).selectOption(ID.plastopack);
    await qty(app).fill('2');
    await page.keyboard.press('Control+Enter');
    await expect(app.dialog('רשום קבלה?')).toBeVisible();
    await page.keyboard.press('Control+Enter');
    await expect(app.toast(/קבלה RCT-000004 נרשמה/)).toBeVisible();
    expect(api.db.items.find((i) => i.id === ID.bag7590)!.on_hand).toBe(8000);
  });
});

test.describe('editor: autosave (EDT-2)', () => {
  test('a new draft is created by itself once it has a supplier and a line, without reloading the screen', async ({ app, api, page }) => {
    await app.goto('/receipts/new');
    await partner(app).selectOption(ID.alfa);
    await expect(footer(app)).toContainText('יישמר אוטומטית כשייבחר ספק ותהיה שורה עם כמות');
    await app.pickItem(picker(app), 'BAG-50');
    await qty(app).fill('5');
    await expect(page).toHaveURL(/\/documents\/doc-receipt-\d+$/, { timeout: 5_000 });
    await expect(app.heading()).toContainText('טיוטת קבלה');
    await expect(footer(app)).toContainText('נשמר');
    await expect(qty(app)).toBeFocused(); // same screen: focus stayed
    expect(api.callsTo('POST', '/receipts')).toHaveLength(1);
    // The next edit patches the new draft with its version.
    await qty(app).fill('6');
    await expect.poll(() => api.callsTo('PATCH', /\/documents\/doc-receipt-/).length, { timeout: 5_000 }).toBe(1);
    expect(api.callsTo('PATCH', /\/documents\/doc-receipt-/)[0]!.body).toMatchObject({ version: 1, lines: [{ qty: '6' }] });
    // Reload: the draft is there.
    await page.reload();
    await expect(qty(app)).toHaveValue('6');
  });

  test('a line without a quantity is not saved and nothing is sent', async ({ app, api, page }) => {
    await app.goto('/receipts/new');
    await partner(app).selectOption(ID.alfa);
    await app.pickItem(picker(app), 'BAG-50');
    await page.waitForTimeout(1_800);
    expect(api.calls.filter((c) => c.method !== 'GET')).toHaveLength(0);
  });

  test('a failed autosave says so; the retry button saves', async ({ app, api, page }) => {
    const id = api.db.docs.find((d) => d.kind === 'receipt' && d.status === 'draft')!.id;
    await app.goto(`/documents/${id}`);
    api.offlineNext('PATCH', `/documents/${id}`);
    await page.getByLabel('הערות').fill('בדיקה');
    await expect(footer(app).getByRole('status')).toContainText('שגיאה, נסה שוב', { timeout: 5_000 });
    await expect(footer(app).getByRole('status')).toHaveAttribute('aria-live', 'polite');
    await footer(app).getByRole('button', { name: 'נסה שוב' }).click();
    await expect(footer(app)).toContainText(/נשמר ב־\d\d:\d\d/);
    expect(api.db.docs.find((d) => d.id === id)!.notes).toBe('בדיקה');
  });

  test('leaving with an unsaved edit asks first', async ({ app, page }) => {
    await app.goto('/receipts/new');
    await page.getByLabel('הערות').fill('לא נשמר');
    await page.locator('main').getByRole('link', { name: 'קבלות' }).click();
    const dlg = app.dialog('לצאת בלי לשמור?');
    await expect(dlg).toBeVisible();
    await dlg.getByRole('button', { name: 'ביטול' }).click();
    await expect(page).toHaveURL(/\/receipts\/new$/);
    await page.locator('main').getByRole('link', { name: 'קבלות' }).click();
    await app.dialog('לצאת בלי לשמור?').getByRole('button', { name: 'צא בלי לשמור' }).click();
    await expect(page).toHaveURL(/\/receipts$/);
  });
});

test.describe('editor: expected column, quick start, post summary (EDT-3/4/5)', () => {
  test('"צפוי" is hidden until asked for, and shown for a draft that has expected quantities', async ({ app, api, page }) => {
    await app.goto(`/receipts/new?items=${ID.bag5060}`);
    await expect(page.getByRole('columnheader', { name: 'צפוי' })).toHaveCount(0);
    await showExpected(app);
    await expect(page.getByRole('columnheader', { name: 'צפוי' })).toBeVisible();
    const d = api.db.draft('receipt', { partner: ID.alfa, lines: [{ item_id: ID.bag5060, qty: 10, uom_code: 'roll', expected_qty: '12' }] });
    await app.goto(`/documents/${d.id}`);
    await expect(expected(app)).toHaveValue('12');
    await expect(page.getByRole('button', { name: 'השווה לכמות צפויה' })).toHaveCount(0);
    // Shipments never compare.
    await app.goto('/shipments/new');
    await expect(page.getByRole('button', { name: 'השווה לכמות צפויה' })).toHaveCount(0);
  });

  test('after choosing a supplier: copy the lines of their last receipt', async ({ app, page }) => {
    await app.goto('/receipts/new');
    await partner(app).selectOption(ID.plastopack);
    const card = page.getByRole('region', { name: 'התחלה מהירה' });
    await expect(card).toContainText('הקבלה האחרונה מפלסטופק');
    await expect(card).toContainText('12 שורות');
    await card.getByRole('button', { name: 'העתק שורות' }).click();
    await expect(app.rows()).toHaveCount(12);
    await expect(qty(app)).toHaveValue('40');
    await expect(unit(app)).toHaveValue('carton');
    await expect(card).toHaveCount(0);
  });

  test('a reversed receipt and its reversal are not offered to copy', async ({ app, page }) => {
    await app.goto('/receipts/new');
    await partner(app).selectOption(ID.alfa);
    await page.waitForTimeout(500);
    await expect(page.getByRole('region', { name: 'התחלה מהירה' })).toHaveCount(0);
  });

  test('a customer: "הזמנה חוזרת" repeats the last shipment', async ({ app, page }) => {
    await app.goto('/shipments/new');
    await partner(app).selectOption(ID.holon);
    const card = page.getByRole('region', { name: 'התחלה מהירה' });
    await expect(card).toContainText('המשלוח האחרון לעיריית חולון');
    await card.getByRole('button', { name: 'הזמנה חוזרת' }).click();
    await expect(app.rows()).toHaveCount(3);
  });

  test('the post dialog shows each item before → after and warns about the reorder point', async ({ app, page }) => {
    await app.goto(`/shipments/new?items=${ID.bag7590}`);
    await partner(app).selectOption(ID.holon);
    await qty(app).fill('25');
    await page.getByRole('button', { name: 'רשום משלוח' }).click();
    const dlg = app.dialog('רשום משלוח?');
    const impact = dlg.getByRole('list', { name: 'השפעה על המלאי' });
    await expect(impact).toContainText('יתרה30←5');
    await expect(impact).toContainText('יירד מתחת לנקודת ההזמנה (10)');
    await expect(dlg.getByRole('alert')).toContainText('מוצר אחד יירד מתחת לנקודת ההזמנה.');
  });
});

test.describe('editor: prefill and duplicate (ITM-4, EDT-7)', () => {
  for (const path of ['/receipts/new', '/shipments/new', '/adjustments/new']) {
    test(`${path}: ?item= repeated`, async ({ app }) => {
      await app.goto(`${path}?item=${ID.bag7590}&item=${ID.bag5060}`);
      await expect(app.rows()).toHaveCount(2);
      await expect(picker(app, 1)).toHaveAccessibleName(/^מוצר: שקית אשפה 75×90/);
      await expect(picker(app, 2)).toHaveAccessibleName(/^מוצר: שקית אשפה 50×60/);
    });

    test(`${path}: ?items= comma list`, async ({ app }) => {
      await app.goto(`${path}?items=${ID.bag5060},${ID.bag7590}`);
      await expect(app.rows()).toHaveCount(2);
      await expect(picker(app, 1)).toHaveAccessibleName(/^מוצר: שקית אשפה 50×60/);
      await expect(picker(app, 2)).toHaveAccessibleName(/^מוצר: שקית אשפה 75×90/);
    });

    test(`${path}: both forms together, each item once, URL order kept`, async ({ app }) => {
      await app.goto(`${path}?items=${ID.bag5060},${ID.vest1}&item=${ID.bag5060}&item=${ID.bag7590}`);
      await expect(app.rows()).toHaveCount(3);
      await expect(picker(app, 1)).toHaveAccessibleName(/^מוצר: שקית אשפה 50×60/);
      await expect(picker(app, 2)).toHaveAccessibleName(/^מוצר: שקית גופיה/);
      await expect(picker(app, 3)).toHaveAccessibleName(/^מוצר: שקית אשפה 75×90/);
    });
  }

  test('a posted document: "שכפל כטיוטה" in ⋯ starts a new draft with its partner and quantities', async ({ app, api, page }) => {
    const id = api.db.docs.find((d) => d.display_number === 'SHP-000001')!.id;
    await app.goto(`/documents/${id}`);
    await page.locator('main header').getByRole('button', { name: 'פעולות נוספות' }).click();
    await page.getByRole('menuitem', { name: 'שכפל כטיוטה' }).click();
    await expect(page).toHaveURL(new RegExp(`/shipments/new\\?copy=${id}$`));
    await expect(app.heading()).toHaveText('משלוח חדש');
    await expect(partner(app)).toHaveValue(ID.holon);
    await expect(app.rows()).toHaveCount(3);
    await expect(qty(app)).toHaveValue('6');
    await expect(page.getByLabel('מס׳ הזמנת הלקוח')).toHaveValue('');
  });

  test('printing renders the clean A4 sheet only while printing', async ({ app, api, page }) => {
    await app.goto(`/documents/${api.db.docs.find((d) => d.display_number === 'RCT-000001')!.id}`);
    await expect(page.locator('.doc-sheet')).toHaveCount(0);
    // Print once the document is on screen: the sheet listens for beforeprint only after it has loaded.
    await expect(app.heading()).toContainText('RCT-000001');
    await page.emulateMedia({ media: 'print' });
    await page.evaluate(() => window.dispatchEvent(new Event('beforeprint')));
    const sheet = page.locator('body > .doc-sheet');
    await expect(sheet).toBeVisible();
    await expect(sheet.locator('h1')).toHaveText('קבלה RCT-000001');
    await expect(sheet.locator('.doc-sheet-business')).toHaveText('פלסטיק פלוס'); // the tenant's name from /tenant/profile
    await expect(sheet).toContainText('פלסטופק');
    await expect(sheet.locator('tbody tr')).toHaveCount(12);
    await expect(page.locator('main#main')).toBeHidden();
    await page.evaluate(() => window.dispatchEvent(new Event('afterprint')));
    await page.emulateMedia({ media: 'screen' });
    await expect(page.locator('.doc-sheet')).toHaveCount(0);
  });

  test('the printed header uses the business profile from the server', async ({ app, api, page }) => {
    api.db.tenantProfile = { name_he: 'שקיות הצפון בע״מ', name_en: null, tax_id: '514123456', address: 'האורגים 5, חולון' };
    await page.addInitScript(() =>
      localStorage.setItem('pplus.business.v1', JSON.stringify({ logo: '' })),
    );
    await app.goto(`/documents/${api.db.docs.find((d) => d.display_number === 'RCT-000001')!.id}`);
    // Print once the document is on screen: the sheet listens for beforeprint only after it has loaded.
    await expect(app.heading()).toContainText('RCT-000001');
    await page.emulateMedia({ media: 'print' });
    await page.evaluate(() => window.dispatchEvent(new Event('beforeprint')));
    const sheet = page.locator('body > .doc-sheet');
    await expect(sheet.locator('.doc-sheet-business')).toHaveText('שקיות הצפון בע״מ');
    await expect(sheet).toContainText('514123456');
    await expect(sheet).toContainText('האורגים 5, חולון');
    await page.evaluate(() => window.dispatchEvent(new Event('afterprint')));
  });
});

test.describe('lines table fits its card (ADM-P0-2)', () => {
  for (const width of [1440, 1024]) {
    test(`at ${width}px nothing is clipped; the last header is a full label`, async ({ app, page }) => {
      await page.setViewportSize({ width, height: 900 });
      await app.goto('/receipts/new');
      await expect(page.getByRole('columnheader', { name: 'מלאי אחרי' })).toBeVisible();
      const clipped = await page.locator('table.doc-lines').evaluate((t) => {
        const card = t.parentElement!;
        const box = card.getBoundingClientRect();
        const bad = [...t.querySelectorAll('th,td')].filter((c) => {
          const r = c.getBoundingClientRect();
          return r.width > 0 && (c.scrollWidth > c.clientWidth + 1 || (card.scrollWidth <= card.clientWidth && (r.left < box.left - 1 || r.right > box.right + 1)));
        });
        return { bad: bad.length, empty: [...t.querySelectorAll('tbody td')].every((c) => c.scrollWidth <= c.clientWidth + 1) };
      });
      expect(clipped.bad).toBe(0);
    });
  }

  test('the line quantity box shows 99,999.999 unclipped', async ({ app, page }) => {
    await app.goto('/receipts/new');
    const q = page.getByLabel('כמות בשורה 1', { exact: true });
    // Disabled until an item is picked; the box's size is what is under test, not the item flow.
    await q.evaluate((el: HTMLInputElement) => el.removeAttribute('disabled'));
    await q.fill('99999.999');
    const m = await q.evaluate((el: HTMLInputElement) => ({ sw: el.scrollWidth, cw: el.clientWidth, w: el.getBoundingClientRect().width }));
    expect(m.sw).toBeLessThanOrEqual(m.cw);
    expect(m.w).toBeGreaterThanOrEqual(96);
  });

  test('a quantity fits without widening the adjustment table past its pre-fix 946px', async ({ app, page }) => {
    await app.goto(`/adjustments/new?item=${ID.vest1}`);
    await page.getByLabel('כמות בשורה 1', { exact: true }).fill('9200.5');
    const t = await page.locator('table.doc-lines').evaluate((el) => el.getBoundingClientRect().width);
    expect(t).toBeLessThanOrEqual(946);
    const q = await page.getByLabel('כמות בשורה 1', { exact: true }).evaluate((el: HTMLInputElement) => el.scrollWidth <= el.clientWidth);
    expect(q).toBe(true);
  });
});
