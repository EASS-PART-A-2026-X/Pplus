import { daysAgo } from '../mock/db';
import { expect, ID, problem, test, type App } from '../fixtures';

const modal = (app: App) => app.page.getByRole('dialog').first();
const details = (app: App) => app.page.getByRole('region', { name: 'פרטים' });
const kpis = (app: App) => app.page.getByRole('main').locator('dl[aria-label="מדדים"]');
// Entries only: the month headings are list items too, but they are not timeline entries.
const timeline = (app: App) => app.page.getByRole('list', { name: 'ציר זמן' }).locator(':scope > li[data-kind]');

test.describe('customers', () => {
  test('list: newest activity first, kind, terms, contact, 90-day counts (PRT-2)', async ({ app, page }) => {
    await app.goto('/customers');
    await expect(page.locator('main header')).toContainText('2 לקוחות');
    await expect(page.getByRole('columnheader', { name: 'משלוחים (90 יום)' })).toBeVisible();
    await expect(page.getByRole('columnheader', { name: /ב-100/ })).toHaveCount(0);
    await expect(app.rows()).toHaveCount(2);
    await expect(app.rows().nth(0)).toContainText('מרכז רפואי שיבא');
    await expect(app.rows().nth(0)).toContainText('בריאות');
    await expect(app.rows().nth(0)).toContainText('שוטף+90');
    await expect(app.rows().nth(0)).toContainText('לפני 3 ימים');
    await expect(app.rows().nth(1)).toContainText('עיריית חולון');
    await expect(app.rows().nth(1)).toContainText('מחלקת רכש');
    await expect(app.rows().nth(1)).toContainText('03-5027777');
    await expect(app.rows().nth(1)).toContainText('לפני 10 ימים');
    await expect(app.rows().nth(1).locator('td.num')).toHaveText('1');
    // Default sort is the last shipment, newest first (PRT-6).
    await expect(page.getByRole('columnheader', { name: 'משלוח אחרון' })).toHaveAttribute('aria-sort', 'descending');
  });

  test('list: with few customers "לקוח חדש" is the header primary and "משלוח חדש" is secondary', async ({ app, page }) => {
    await app.goto('/customers');
    const actions = page.locator('main header').getByRole('button');
    await expect(actions.last()).toHaveText('לקוח חדש');
    await expect(actions.getByText('משלוח חדש')).toBeVisible();
  });

  test('list: contact name and phone are visually separated (PRT-1)', async ({ app }) => {
    await app.goto('/customers');
    // Find the row by content: the default sort (last shipment) can reorder rows once stats load.
    const contact = app.rows().filter({ hasText: 'עיריית חולון' }).getByTestId('contact');
    const name = contact.getByText('מחלקת רכש', { exact: true });
    const phone = contact.getByText('03-5027777', { exact: true });
    await expect(name).toBeVisible();
    await expect(phone).toBeVisible();
    const a = (await name.boundingBox())!;
    const b = (await phone.boundingBox())!;
    // RTL: the phone sits to the left of the name with a real gap (or wraps below it).
    const sameLine = Math.abs(a.y - b.y) < 4;
    if (sameLine) expect(a.x - (b.x + b.width)).toBeGreaterThanOrEqual(6);
    else expect(b.y).toBeGreaterThan(a.y);
  });

  test('search (name, contact, phone), no-results with create-by-name, survives reload', async ({ app, page }) => {
    await app.goto('/customers');
    await page.getByLabel('סינון לפי שם').fill('חולון');
    await expect(app.rows()).toHaveCount(1);
    await page.getByLabel('סינון לפי שם').fill('5027777');
    await expect(app.rows()).toHaveCount(1);
    await expect(page).toHaveURL(/q=5027777/);
    await page.reload();
    await expect(app.rows()).toHaveCount(1);
    await expect(page.getByLabel('סינון לפי שם')).toHaveValue('5027777');
    await page.getByLabel('סינון לפי שם').fill('zzz');
    await expect(page.getByText('אין לקוחות בשם „zzz”.')).toBeVisible();
    await page.locator('main').getByRole('button', { name: 'לקוח חדש' }).last().click();
    await expect(modal(app)).toBeVisible();
    await expect(page.getByLabel(/^שם/).first()).toHaveValue('zzz');
  });

  test('kind chips filter, in the URL', async ({ app, page }) => {
    await app.goto('/customers');
    const group = page.getByRole('group', { name: 'סוג לקוח' });
    await expect(group.getByRole('button')).toHaveText(['הכול', 'רשות מקומית', 'בריאות', 'גינון ונוף', 'מוסד', 'אחר']);
    await group.getByRole('button', { name: 'רשות מקומית' }).click();
    await expect(group.getByRole('button', { name: 'רשות מקומית' })).toHaveAttribute('aria-pressed', 'true');
    await expect(app.rows()).toHaveCount(1);
    await expect(app.rows().first()).toContainText('עיריית חולון');
    await expect(page).toHaveURL(/kind=municipality/);
    await page.reload();
    await expect(app.rows()).toHaveCount(1);
    await group.getByRole('button', { name: 'גינון ונוף' }).click();
    // Filters hide everything: a no-results state with "נקה סינון" (was "עוד אין לקוחות.").
    await expect(page.getByText('אין לקוחות שמתאימים לסינון.')).toBeVisible();
    await group.getByRole('button', { name: 'הכול' }).click();
    await expect(app.rows()).toHaveCount(2);
  });

  test('"לא הזמין 60+ יום" chip shows dormant customers (PRT-6)', async ({ app, api, page }) => {
    const s = api.db.draft('shipment', { partner: ID.sheba, occurred_at: daysAgo(80), lines: [{ item_id: ID.bag100, qty: 1, uom_code: 'unit' }] });
    api.db.docs = api.db.docs.filter((d) => !(d.customer_id === ID.sheba && d.id !== s.id));
    api.db.post(s, daysAgo(80));
    await app.goto('/customers');
    await expect(page.locator('main header')).toContainText('1 לא הזמינו 60+ יום');
    const chip = page.getByRole('button', { name: /לא הזמין 60\+ יום/ });
    await expect(chip).toContainText('1');
    await chip.click();
    await expect(chip).toHaveAttribute('aria-pressed', 'true');
    await expect(app.rows()).toHaveCount(1);
    await expect(app.rows().first()).toContainText('מרכז רפואי שיבא');
    await expect(app.rows().first()).toContainText('לפני 3 חודשים');
    await expect(page).toHaveURL(/dormant=1/);
  });

  test('sorting by name, kept in the URL', async ({ app, page }) => {
    await app.goto('/customers');
    const name = page.getByRole('columnheader', { name: 'שם' });
    await name.getByRole('button').click();
    await expect(name).toHaveAttribute('aria-sort', 'ascending');
    await expect(app.rows().nth(0)).toContainText('מרכז רפואי שיבא');
    await name.getByRole('button').click();
    await expect(app.rows().nth(0)).toContainText('עיריית חולון');
    await expect(page).toHaveURL(/sort=-name/);
    await page.reload();
    await expect(app.rows().nth(0)).toContainText('עיריית חולון');
  });

  test('row click and Enter open the customer', async ({ app, page }) => {
    await app.goto('/customers');
    await app.rows().filter({ hasText: 'עיריית חולון' }).click();
    await expect(page).toHaveURL(new RegExp(`/customers/${ID.holon}$`));
    await page.goBack();
    await app.rows().first().focus();
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(new RegExp(`/customers/${ID.sheba}$`));
  });

  test('CSV export from the ⋯ menu', async ({ app, page }) => {
    await app.goto('/customers');
    const { text } = await app.csv(async () => {
      await page.getByRole('button', { name: 'פעולות נוספות' }).click();
      await page.getByRole('menuitem', { name: 'ייצוא CSV' }).click();
    });
    expect(text).toContain('משלוחים (90 יום)');
    expect(text).toContain('עיריית חולון');
  });

  test.describe('create', () => {
    test('validates the name locally; cancel and Escape close', async ({ app, api, page }) => {
      await app.goto('/customers');
      await page.getByRole('button', { name: 'לקוח חדש' }).click();
      await expect(modal(app).getByRole('heading')).toHaveText('לקוח חדש');
      await expect(page.getByLabel(/^שם/).first()).toBeFocused();
      await modal(app).getByRole('button', { name: 'הוסף לקוח' }).click();
      await expect(modal(app).getByRole('alert')).toHaveText('הזן שם');
      expect(api.callsTo('POST', '/customers')).toHaveLength(0);
      await modal(app).getByRole('button', { name: 'ביטול' }).click();
      await expect(app.dialog()).toHaveCount(0);
      await page.getByRole('button', { name: 'לקוח חדש' }).click();
      // Reopening starts clean.
      await expect(modal(app).getByRole('alert')).toHaveCount(0);
      await page.keyboard.press('Escape');
      await expect(app.dialog()).toHaveCount(0);
    });

    test('kind and payment-term options', async ({ app, page }) => {
      await app.goto('/customers');
      await page.getByRole('button', { name: 'לקוח חדש' }).click();
      await expect(page.getByLabel('סוג', { exact: true })).toHaveValue('municipality');
      await expect(page.getByLabel('סוג', { exact: true }).locator('option')).toHaveCount(5);
      await expect(page.getByLabel('תנאי תשלום')).toHaveValue('net60');
      await expect(page.getByLabel('תנאי תשלום').locator('option')).toHaveText(['מיידי', 'שוטף+30', 'שוטף+45', 'שוטף+60', 'שוטף+90']);
    });

    test('blur validation: tax id, phone, email; submit is blocked locally', async ({ app, api, page }) => {
      await app.goto('/customers');
      await page.getByRole('button', { name: 'לקוח חדש' }).click();
      await page.getByLabel(/^שם/).first().fill('מועצה אזורית');
      await page.getByLabel('ח.פ. / ע.מ.').fill('123456789');
      await page.getByLabel('טלפון').focus();
      await expect(modal(app).getByRole('alert')).toHaveText('מספר ח.פ. לא תקין');
      await page.getByLabel('טלפון').fill('abc');
      await page.getByLabel('דוא״ל').fill('nope');
      await page.locator('#p-cn').focus();
      await expect(modal(app).getByRole('alert')).toHaveText(['מספר ח.פ. לא תקין', 'מספר טלפון לא תקין', 'כתובת דוא״ל לא תקינה']);
      await modal(app).getByRole('button', { name: 'הוסף לקוח' }).click();
      expect(api.callsTo('POST', '/customers')).toHaveLength(0);
      await expect(page.getByLabel('ח.פ. / ע.מ.')).toBeFocused();
      // Fixing a value clears its error right away.
      await page.getByLabel('ח.פ. / ע.מ.').fill('500000005');
      await expect(modal(app).getByRole('alert')).toHaveCount(2);
    });

    test('a server-side field error comes back under the field', async ({ app, api, page }) => {
      api.failNext({
        method: 'POST',
        path: '/customers',
        status: 422,
        body: problem(422, 'validation.failed', 'הנתונים לא תקינים', {
          errors: [{ code: 'invalid', loc: ['body', 'contacts', 0, 'phone'], message_he: 'הטלפון לא תקין לפי השרת', message_en: 'x' }],
        }),
      });
      await app.goto('/customers');
      await page.getByRole('button', { name: 'לקוח חדש' }).click();
      await page.getByLabel(/^שם/).first().fill('מועצה אזורית');
      await page.locator('#p-cn').fill('רכש');
      await page.getByLabel('טלפון').fill('03-1234567');
      await modal(app).getByRole('button', { name: 'הוסף לקוח' }).click();
      await expect(modal(app).getByRole('alert')).toHaveText('הטלפון לא תקין לפי השרת');
      await expect(modal(app)).toBeVisible();
    });

    test('creates with a contact and opens the new customer', async ({ app, api, page }) => {
      await app.goto('/customers');
      await page.getByRole('button', { name: 'לקוח חדש' }).click();
      await page.getByLabel(/^שם/).first().fill('בית חולים מאיר');
      await page.getByLabel('סוג', { exact: true }).selectOption('healthcare');
      await page.getByLabel('תנאי תשלום').selectOption('net30');
      await page.getByLabel('ח.פ. / ע.מ.').fill('500000005');
      await page.locator('#p-cn').fill('רכש');
      await page.getByLabel('טלפון').fill('09-7472555');
      await page.getByLabel('דוא״ל').fill('buy@meir.example');
      await modal(app).getByRole('button', { name: 'הוסף לקוח' }).click();
      await expect(app.toast('הלקוח נוסף')).toBeVisible();
      await expect(page).toHaveURL(/\/customers\/cus-\d+$/);
      await expect(app.heading()).toHaveText('בית חולים מאיר');
      expect(api.callsTo('POST', '/customers')[0]!.body).toEqual({
        name: 'בית חולים מאיר',
        kind: 'healthcare',
        payment_terms: 'net30',
        tax_id: '500000005',
        contacts: [{ name: 'רכש', phone: '09-7472555', email: 'buy@meir.example', is_primary: true }],
      });
    });

    test('Ctrl+S saves from inside a field', async ({ app, api, page }) => {
      await app.goto('/customers');
      await page.getByRole('button', { name: 'לקוח חדש' }).click();
      await page.getByLabel(/^שם/).first().fill('מועצה מקומית');
      await page.keyboard.press('Control+s');
      await expect(app.toast('הלקוח נוסף')).toBeVisible();
      expect(api.callsTo('POST', '/customers')).toHaveLength(1);
    });

    test('no contact name → no contacts (with a hint); blank tax id → null', async ({ app, api, page }) => {
      await app.goto('/customers');
      await page.getByRole('button', { name: 'לקוח חדש' }).click();
      await page.getByLabel(/^שם/).first().fill('לקוח בלי קשר');
      await page.getByLabel('טלפון').fill('050-0000000');
      await expect(modal(app)).toContainText('בלי שם, הטלפון והדוא״ל לא יישמרו');
      await modal(app).getByRole('button', { name: 'הוסף לקוח' }).click();
      await expect(page).toHaveURL(/\/customers\/cus-\d+$/);
      expect(api.callsTo('POST', '/customers')[0]!.body).toMatchObject({ tax_id: null, contacts: [] });
    });

    test('closing with changes asks first', async ({ app, page }) => {
      await app.goto('/customers');
      await page.getByRole('button', { name: 'לקוח חדש' }).click();
      await page.getByLabel(/^שם/).first().fill('טיוטה');
      await expect(modal(app)).toContainText('יש שינויים שלא נשמרו');
      await page.keyboard.press('Escape');
      const ask = app.dialog('לסגור בלי לשמור?');
      await expect(ask).toBeVisible();
      await ask.getByRole('button', { name: 'ביטול' }).click();
      await expect(app.dialog('לקוח חדש')).toBeVisible();
      await expect(page.getByLabel(/^שם/).first()).toHaveValue('טיוטה');
      await app.dialog('לקוח חדש').getByRole('button', { name: 'ביטול' }).click();
      await app.dialog('לסגור בלי לשמור?').getByRole('button', { name: 'סגור בלי לשמור' }).click();
      await expect(app.dialog()).toHaveCount(0);
    });

    test('offline: a generic failure toast', async ({ app, api, page }) => {
      api.offlineNext('POST', '/customers');
      await app.goto('/customers');
      await page.getByRole('button', { name: 'לקוח חדש' }).click();
      await page.getByLabel(/^שם/).first().fill('x');
      await modal(app).getByRole('button', { name: 'הוסף לקוח' }).click();
      await expect(app.toast('השמירה נכשלה.')).toBeVisible();
    });
  });

  test.describe('customer page', () => {
    test('details block, contacts with tel/mailto/copy, timeline', async ({ app, page }) => {
      await app.goto(`/customers/${ID.holon}`);
      await expect(app.heading()).toHaveText('עיריית חולון');
      // The kind is under the name, so the details block does not repeat it.
      await expect(app.page.getByRole('main')).toContainText('רשות מקומית');
      await expect(details(app)).not.toContainText('סוג');
      await expect(details(app)).toContainText('תנאי תשלוםשוטף+60');
      await expect(details(app)).toContainText('ח.פ.500000005');
      // Identifiers left the KPI row (PRT-3).
      await expect(kpis(app)).not.toContainText('ח.פ.');
      await expect(page.getByRole('link', { name: '03-5027777' })).toHaveAttribute('href', 'tel:03-5027777');
      await expect(page.getByRole('link', { name: 'rechesh@holon.example' })).toHaveAttribute('href', 'mailto:rechesh@holon.example');
      // A landline gets no WhatsApp link.
      await expect(page.getByRole('link', { name: /WhatsApp/ })).toHaveCount(0);
      await page.getByRole('button', { name: 'העתק טלפון של מחלקת רכש' }).click();
      await expect(app.toast('הטלפון הועתק')).toBeVisible();
      await expect(timeline(app)).toHaveCount(2);
    });

    test('KPIs: shipped in 90 days, order rhythm, next order, last shipment (PRT-3)', async ({ app, api }) => {
      for (const d of [40, 25]) {
        const s = api.db.draft('shipment', { partner: ID.holon, occurred_at: daysAgo(d), lines: [{ item_id: ID.bag7590, qty: 2, uom_code: 'carton' }] });
        api.db.post(s, daysAgo(d));
      }
      await app.goto(`/customers/${ID.holon}`);
      const k = kpis(app);
      await expect(k).toContainText('נשלח ב-90 יום');
      await expect(k).toContainText('10 קרטונים'); // 6 + 2 + 2
      await expect(k).toContainText('3 משלוחים');
      await expect(k).toContainText('תדירות הזמנהכל ~15 ימים');
      await expect(k).toContainText('הזמנה צפויהבעוד ~5 ימים');
      await expect(k).toContainText('משלוח אחרוןלפני 10 ימים');
      const top = app.page.getByRole('region', { name: /מוצרים עיקריים/ });
      await expect(top.getByRole('listitem').first()).toContainText('שקית אשפה 75×90');
      await expect(top.getByRole('listitem').first()).toContainText('10 קרטונים · 3 משלוחים');
    });

    test('one shipment: no rhythm yet', async ({ app }) => {
      await app.goto(`/customers/${ID.holon}`);
      await expect(kpis(app)).toContainText('צריך לפחות שני משלוחים');
    });

    test('a timeline document opens it', async ({ app, api, page }) => {
      await app.goto(`/customers/${ID.holon}`);
      await timeline(app).filter({ hasText: 'SHP-000001' }).getByRole('link').click();
      const id = api.db.docs.find((d) => d.display_number === 'SHP-000001')!.id;
      await expect(page).toHaveURL(new RegExp(`/documents/${id}$`));
    });

    test('notes: add, kept on reload (server), delete with undo (PRT-5)', async ({ app, api, page }) => {
      await app.goto(`/customers/${ID.holon}`);
      const composer = page.getByLabel('הערה חדשה');
      const add = page.getByRole('button', { name: 'הוסף הערה' });
      // Collapsed to one line: no button or sharing note until the box is used.
      expect((await composer.boundingBox())!.height).toBeLessThanOrEqual(44);
      await expect(add).toBeHidden();
      await expect(page.getByText('ההערות משותפות לכל המשתמשים בעסק.')).toBeHidden();
      await composer.focus();
      await expect(page.getByText('ההערות משותפות לכל המשתמשים בעסק.')).toBeVisible();
      await expect(add).toBeDisabled();
      await composer.fill('מעדיפים משלוח בימי ראשון');
      await expect(add).toHaveClass(/bg-bag/);
      await add.click();
      await expect(timeline(app).first()).toContainText('מעדיפים משלוח בימי ראשון');
      await expect(timeline(app)).toHaveCount(3);
      await page.reload();
      await expect(timeline(app).first()).toContainText('מעדיפים משלוח בימי ראשון');
      await page.getByRole('group', { name: 'סינון ציר הזמן' }).getByRole('button', { name: /הערות/ }).click();
      await expect(timeline(app)).toHaveCount(1);
      await page.getByRole('button', { name: 'מחק הערה' }).click();
      await expect(timeline(app)).toHaveCount(0);
      await app.toast('ההערה נמחקה').getByRole('button', { name: 'בטל' }).click();
      await expect(timeline(app)).toHaveCount(1);
      expect(api.callsTo('POST', `/customers/${ID.holon}/notes`)).toHaveLength(2); // add, then undo
      expect(api.callsTo('DELETE', new RegExp(`^/customers/${ID.holon}/notes/`))).toHaveLength(1);
      await expect(timeline(app).first()).toContainText('Admin'); // the author
    });

    test('notes kept in this browser before B1 move to the server once', async ({ app, api, page }) => {
      await page.addInitScript((holon) => {
        if (sessionStorage.getItem('seeded')) return;
        sessionStorage.setItem('seeded', '1');
        localStorage.setItem(
          'pplus.partner-notes.v1',
          JSON.stringify({ [`customer:${holon}`]: [{ id: 'old-1', text: 'הערה ישנה מהדפדפן', at: '2026-10-01T10:00:00Z' }] }),
        );
      }, ID.holon);
      await app.goto(`/customers/${ID.holon}`);
      await expect(app.toast('הערה אחת שנשמרה בדפדפן הועברה לשרת')).toBeVisible();
      // Only the notes: the timeline is ordered by time, and a document from today may come first.
      const notesOnly = () => page.getByRole('group', { name: 'סינון ציר הזמן' }).getByRole('button', { name: /הערות/ }).click();
      await notesOnly();
      await expect(timeline(app)).toHaveCount(1);
      await expect(timeline(app).first()).toContainText('הערה ישנה מהדפדפן');
      expect(api.db.notes[`customer:${ID.holon}`]).toHaveLength(1);
      expect(await page.evaluate(() => localStorage.getItem('pplus.partner-notes.v1'))).toBeNull();
      await page.reload();
      await notesOnly();
      await expect(timeline(app).first()).toContainText('הערה ישנה מהדפדפן');
      expect(api.callsTo('POST', `/customers/${ID.holon}/notes`)).toHaveLength(1);
    });

    test('"ערוך פרטים" edits through PATCH, keeps other contacts, and logs the change', async ({ app, api, page }) => {
      api.db.customers.find((c) => c.id === ID.holon)!.contacts.push({ name: 'גזבר', phone: null, email: 'gizbar@holon.example', role: 'גזברות', is_primary: false });
      await app.goto(`/customers/${ID.holon}`);
      await page.getByRole('button', { name: 'ערוך פרטים' }).click();
      await expect(modal(app).getByRole('heading')).toHaveText('עריכת עיריית חולון');
      await expect(page.getByLabel(/^שם/).first()).toHaveValue('עיריית חולון');
      await expect(page.getByLabel('ח.פ. / ע.מ.')).toHaveValue('500000005');
      await page.getByLabel('תנאי תשלום').selectOption('net45');
      await modal(app).getByRole('button', { name: 'שמור פרטים' }).click();
      await expect(app.toast('הפרטים נשמרו')).toBeVisible();
      await expect(app.dialog()).toHaveCount(0);
      await expect(page).toHaveURL(new RegExp(`/customers/${ID.holon}$`));
      const body = api.callsTo('PATCH', `/customers/${ID.holon}`)[0]!.body as { payment_terms: string; contacts: { name: string }[] };
      expect(body.payment_terms).toBe('net45');
      expect(body.contacts.map((c) => c.name)).toEqual(['מחלקת רכש', 'גזבר']);
      await expect(details(app)).toContainText('שוטף+45');
      await expect(timeline(app).first()).toContainText('תנאי תשלום: שוטף+45 (היה שוטף+60)');
    });

    test('"משלוח ללקוח" and the back link', async ({ app, page }) => {
      await app.goto(`/customers/${ID.holon}`);
      // Opens the quick-shipment panel for this customer (quick-shipment.spec.ts covers the panel).
      await page.getByRole('button', { name: 'משלוח ללקוח' }).click();
      await expect(app.dialog('עיריית חולון')).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(app.dialog()).toHaveCount(0);
      await page.locator('main').getByRole('link', { name: 'לקוחות' }).first().click();
      await expect(page).toHaveURL(/\/customers$/);
    });

    test('a mobile number gets a WhatsApp link in 972 form (PRT-4)', async ({ app, api, page }) => {
      api.db.customers.find((c) => c.id === ID.sheba)!.contacts = [{ name: 'אורית', phone: '052-7654321', email: null, is_primary: true }];
      await app.goto(`/customers/${ID.sheba}`);
      await expect(page.getByRole('link', { name: 'WhatsApp לאורית' })).toHaveAttribute('href', 'https://wa.me/972527654321');
    });

    test('no history yet', async ({ app, api }) => {
      api.db.docs = api.db.docs.filter((d) => d.customer_id !== ID.sheba);
      await app.goto(`/customers/${ID.sheba}`);
      await expect(app.page.getByText('עוד לא נשלחה סחורה ללקוח הזה.')).toBeVisible();
      await expect(kpis(app)).toContainText('אין משלוחים בתקופה');
    });

    test('unknown id', async ({ app }) => {
      await app.goto('/customers/cus-missing');
      await expect(app.heading()).toHaveText('הלקוח לא נמצא');
      await expect(app.page.getByRole('link', { name: 'לכל הלקוחות' })).toBeVisible();
    });
  });
});

test.describe('suppliers', () => {
  test('list shows lead time, the inactive chip and receipts in 90 days', async ({ app, api, page }) => {
    api.db.suppliers.find((s) => s.id === ID.alfa)!.is_active = false;
    await app.goto('/suppliers');
    await expect(page.getByRole('columnheader', { name: 'זמן אספקה' })).toBeVisible();
    await expect(page.getByRole('columnheader', { name: 'קבלות (90 יום)' })).toBeVisible();
    await expect(page.getByRole('group', { name: 'סוג לקוח' })).toHaveCount(0);
    const plasto = app.rows().filter({ hasText: 'פלסטופק' });
    await expect(plasto).toContainText('7 ימים');
    await expect(plasto).toContainText('דנה כהן');
    await expect(plasto).toContainText('לפני 4 שבועות');
    await expect(plasto.locator('td.num').last()).toHaveText('1');
    await expect(plasto.getByRole('button', { name: 'קבלה מפלסטופק' })).toBeVisible();
    // Alfa's only receipt was reversed: it does not count.
    const alfa = app.rows().filter({ hasText: 'אלפא פלסט' });
    await expect(alfa).toContainText('לא פעיל');
    await expect(alfa.locator('td.num').last()).toHaveText('0');
    await expect(alfa.getByRole('button', { name: /^קבלה מ/ })).toHaveCount(0);
  });

  test('create a supplier; lead time is validated on blur', async ({ app, api, page }) => {
    await app.goto('/suppliers');
    await page.getByRole('button', { name: 'ספק חדש' }).click();
    await expect(modal(app).getByRole('heading')).toHaveText('ספק חדש');
    await expect(page.getByLabel('זמן אספקה')).toHaveValue('7');
    await page.getByLabel(/^שם/).first().fill('פולימר בע״מ');
    await page.getByLabel('זמן אספקה').fill('שבוע');
    await page.locator('#p-cn').focus();
    await expect(modal(app).getByRole('alert')).toHaveText('הזן מספר ימים שלם');
    await page.getByLabel('זמן אספקה').fill('12');
    await modal(app).getByRole('button', { name: 'הוסף ספק' }).click();
    await expect(app.toast('הספק נוסף')).toBeVisible();
    await expect(page).toHaveURL(/\/suppliers\/sup-\d+$/);
    expect(api.callsTo('POST', '/suppliers')[0]!.body).toEqual({ name: 'פולימר בע״מ', lead_time_days: 12, contacts: [] });
    await expect(page.getByText('עוד לא התקבלה סחורה מהספק הזה.')).toBeVisible();
  });

  test('supplier page: KPIs, details, contacts, timeline, edit, new receipt', async ({ app, api, page }) => {
    await app.goto(`/suppliers/${ID.plastopack}`);
    const k = kpis(app);
    await expect(k).toContainText('זמן אספקה7 ימים');
    await expect(k).toContainText('מה שהספק מתחייב לו');
    await expect(k).toContainText('קבלה אחת');
    await expect(k).toContainText('מוצרים מהספק12');
    await expect(k).toContainText('קבלה אחרונהלפני 4 שבועות');
    await expect(page.getByRole('region', { name: 'אנשי קשר' })).toContainText('מכירות');
    await expect(timeline(app)).toHaveCount(2);
    await page.getByRole('button', { name: 'ערוך פרטים' }).click();
    await page.getByLabel('זמן אספקה').fill('5');
    await modal(app).getByRole('button', { name: 'שמור פרטים' }).click();
    await expect(app.toast('הפרטים נשמרו')).toBeVisible();
    expect(api.callsTo('PATCH', `/suppliers/${ID.plastopack}`)[0]!.body).toMatchObject({ lead_time_days: 5 });
    await expect(k).toContainText('זמן אספקה5 ימים');
    await expect(details(app)).not.toContainText('זמן אספקה');
    await page.getByRole('button', { name: 'קבלה מהספק' }).click();
    await expect(page).toHaveURL(/\/receipts\/new\?partner=/);
    await expect(page.getByRole('combobox', { name: /^ספק/ })).not.toHaveValue('');
  });

  test('back link returns to suppliers; unknown id', async ({ app, page }) => {
    await app.goto(`/suppliers/${ID.alfa}`);
    await page.locator('main').getByRole('link', { name: 'ספקים' }).first().click();
    await expect(page).toHaveURL(/\/suppliers$/);
    await app.goto('/suppliers/sup-missing');
    await expect(app.heading()).toHaveText('הספק לא נמצא');
  });
});
