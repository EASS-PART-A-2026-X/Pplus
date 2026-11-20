import { expect, ID, test, type App } from '../fixtures';

const modal = (app: App) => app.page.getByRole('dialog');

test.describe('customers', () => {
  test('list: newest activity first, kind, terms, contact, counts', async ({ app, page }) => {
    await app.goto('/customers');
    await expect(page.locator('main header')).toContainText('2 לקוחות');
    await expect(app.rows()).toHaveCount(2);
    await expect(app.rows().nth(0)).toContainText('מרכז רפואי שיבא');
    await expect(app.rows().nth(0)).toContainText('בריאות');
    await expect(app.rows().nth(0)).toContainText('שוטף+90');
    await expect(app.rows().nth(1)).toContainText('עיריית חולון');
    await expect(app.rows().nth(1)).toContainText('מחלקת רכש');
    await expect(app.rows().nth(1)).toContainText('03-5027777');
    await expect(app.rows().nth(1).locator('td').last()).toHaveText('1');
  });

  test('name filter and empty state', async ({ app, page }) => {
    await app.goto('/customers');
    await page.getByLabel('סינון לפי שם').fill('חולון');
    await expect(app.rows()).toHaveCount(1);
    await page.getByLabel('סינון לפי שם').fill('zzz');
    await expect(page.getByText('אין לקוחות בשם „zzz”.')).toBeVisible();
    await page.locator('main').getByRole('button', { name: 'לקוח חדש' }).last().click();
    await expect(modal(app)).toBeVisible();
  });

  test('kind chips filter', async ({ app, page }) => {
    await app.goto('/customers');
    const group = page.getByRole('group', { name: 'סוג לקוח' });
    await expect(group.getByRole('button')).toHaveText(['הכול', 'רשות מקומית', 'בריאות', 'גינון ונוף', 'מוסד', 'אחר']);
    await group.getByRole('button', { name: 'רשות מקומית' }).click();
    await expect(group.getByRole('button', { name: 'רשות מקומית' })).toHaveAttribute('aria-pressed', 'true');
    await expect(app.rows()).toHaveCount(1);
    await expect(app.rows().first()).toContainText('עיריית חולון');
    await group.getByRole('button', { name: 'גינון ונוף' }).click();
    await expect(page.getByText('עוד אין לקוחות.')).toBeVisible();
    await group.getByRole('button', { name: 'הכול' }).click();
    await expect(app.rows()).toHaveCount(2);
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
      await expect(modal(app)).toHaveCount(0);
      await page.getByRole('button', { name: 'לקוח חדש' }).click();
      // Reopening starts clean.
      await expect(modal(app).getByRole('alert')).toHaveCount(0);
      await page.keyboard.press('Escape');
      await expect(modal(app)).toHaveCount(0);
    });

    test('kind and payment-term options', async ({ app, page }) => {
      await app.goto('/customers');
      await page.getByRole('button', { name: 'לקוח חדש' }).click();
      await expect(page.getByLabel('סוג', { exact: true })).toHaveValue('municipality');
      await expect(page.getByLabel('סוג', { exact: true }).locator('option')).toHaveCount(5);
      await expect(page.getByLabel('תנאי תשלום')).toHaveValue('net60');
      await expect(page.getByLabel('תנאי תשלום').locator('option')).toHaveText(['מיידי', 'שוטף+30', 'שוטף+45', 'שוטף+60', 'שוטף+90']);
    });

    test('an invalid tax id comes back under the field', async ({ app, page }) => {
      await app.goto('/customers');
      await page.getByRole('button', { name: 'לקוח חדש' }).click();
      await page.getByLabel(/^שם/).first().fill('מועצה אזורית');
      await page.getByLabel('ח.פ. / ע.מ.').fill('123456789');
      await modal(app).getByRole('button', { name: 'הוסף לקוח' }).click();
      await expect(modal(app).getByRole('alert')).toHaveText('מספר ח.פ. לא תקין');
      await expect(app.toast('מספר ח.פ. לא תקין')).toBeVisible();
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

    test('no contact name → no contacts; blank tax id → null', async ({ app, api, page }) => {
      await app.goto('/customers');
      await page.getByRole('button', { name: 'לקוח חדש' }).click();
      await page.getByLabel(/^שם/).first().fill('לקוח בלי קשר');
      await page.getByLabel('טלפון').fill('050-0000000');
      await modal(app).getByRole('button', { name: 'הוסף לקוח' }).click();
      await expect(page).toHaveURL(/\/customers\/cus-\d+$/);
      expect(api.callsTo('POST', '/customers')[0]!.body).toMatchObject({ tax_id: null, contacts: [] });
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
    test('facts, contacts with tel/mailto, history', async ({ app, page }) => {
      await app.goto(`/customers/${ID.holon}`);
      await expect(app.heading()).toHaveText('עיריית חולון');
      const facts = page.locator('main dl').first();
      await expect(facts).toContainText('סוגרשות מקומית');
      await expect(facts).toContainText('תנאי תשלוםשוטף+60');
      await expect(facts).toContainText('ח.פ.500000005');
      await expect(facts).toContainText('משלוחים1');
      await expect(page.getByRole('link', { name: '03-5027777' })).toHaveAttribute('href', 'tel:03-5027777');
      await expect(page.getByRole('link', { name: 'rechesh@holon.example' })).toHaveAttribute('href', 'mailto:rechesh@holon.example');
      await expect(app.rows()).toHaveCount(2);
    });

    test('a history row opens the document', async ({ app, api, page }) => {
      await app.goto(`/customers/${ID.holon}`);
      await app.rows().filter({ hasText: 'SHP-000001' }).click();
      const id = api.db.docs.find((d) => d.display_number === 'SHP-000001')!.id;
      await expect(page).toHaveURL(new RegExp(`/documents/${id}$`));
    });

    test('"ערוך פרטים" edits through PATCH', async ({ app, api, page }) => {
      await app.goto(`/customers/${ID.holon}`);
      await page.getByRole('button', { name: 'ערוך פרטים' }).click();
      await expect(modal(app).getByRole('heading')).toHaveText('עריכת עיריית חולון');
      await expect(page.getByLabel(/^שם/).first()).toHaveValue('עיריית חולון');
      await expect(page.getByLabel('ח.פ. / ע.מ.')).toHaveValue('500000005');
      await page.getByLabel('תנאי תשלום').selectOption('net45');
      await modal(app).getByRole('button', { name: 'שמור פרטים' }).click();
      await expect(app.toast('הפרטים נשמרו')).toBeVisible();
      await expect(modal(app)).toHaveCount(0);
      await expect(page).toHaveURL(new RegExp(`/customers/${ID.holon}$`));
      expect(api.callsTo('PATCH', `/customers/${ID.holon}`)[0]!.body).toMatchObject({ payment_terms: 'net45' });
      await expect(page.locator('main dl').first()).toContainText('שוטף+45');
    });

    test('"משלוח ללקוח" and the back link', async ({ app, page }) => {
      await app.goto(`/customers/${ID.holon}`);
      await page.getByRole('button', { name: 'משלוח ללקוח' }).click();
      await expect(page).toHaveURL(/\/shipments\/new$/);
      await app.goto(`/customers/${ID.holon}`);
      await page.locator('main').getByRole('link', { name: 'לקוחות' }).click();
      await expect(page).toHaveURL(/\/customers$/);
    });

    test('no history yet', async ({ app, api }) => {
      api.db.docs = api.db.docs.filter((d) => d.customer_id !== ID.sheba);
      await app.goto(`/customers/${ID.sheba}`);
      await expect(app.page.getByText('עוד לא נשלחה סחורה ללקוח הזה.')).toBeVisible();
    });

    test('unknown id', async ({ app }) => {
      await app.goto('/customers/cus-missing');
      await expect(app.page.getByText('הרשומה לא נמצאה.')).toBeVisible();
    });
  });
});

test.describe('suppliers', () => {
  test('list shows lead time and the inactive chip', async ({ app, api, page }) => {
    api.db.suppliers.find((s) => s.id === ID.alfa)!.is_active = false;
    await app.goto('/suppliers');
    await expect(page.getByRole('columnheader', { name: 'זמן אספקה' })).toBeVisible();
    await expect(page.getByRole('group', { name: 'סוג לקוח' })).toHaveCount(0);
    await expect(app.rows().filter({ hasText: 'פלסטופק' })).toContainText('7 ימים');
    await expect(app.rows().filter({ hasText: 'אלפא פלסט' })).toContainText('לא פעיל');
    await expect(app.rows().filter({ hasText: 'פלסטופק' })).toContainText('דנה כהן');
  });

  test('create a supplier', async ({ app, api, page }) => {
    await app.goto('/suppliers');
    await page.getByRole('button', { name: 'ספק חדש' }).click();
    await expect(modal(app).getByRole('heading')).toHaveText('ספק חדש');
    await expect(page.getByLabel('זמן אספקה')).toHaveValue('7');
    await page.getByLabel(/^שם/).first().fill('פולימר בע״מ');
    await page.getByLabel('זמן אספקה').fill('12');
    await modal(app).getByRole('button', { name: 'הוסף ספק' }).click();
    await expect(app.toast('הספק נוסף')).toBeVisible();
    await expect(page).toHaveURL(/\/suppliers\/sup-\d+$/);
    expect(api.callsTo('POST', '/suppliers')[0]!.body).toEqual({ name: 'פולימר בע״מ', lead_time_days: 12, contacts: [] });
    await expect(page.getByText('עוד לא התקבלה סחורה מהספק הזה.')).toBeVisible();
  });

  test('supplier page: facts, history, edit, new receipt', async ({ app, api, page }) => {
    await app.goto(`/suppliers/${ID.plastopack}`);
    const facts = page.locator('main dl').first();
    await expect(facts).toContainText('זמן אספקה7 ימים');
    await expect(facts).toContainText('קבלות1');
    await expect(page.getByRole('region').or(page.locator('section')).filter({ hasText: 'אנשי קשר' })).toContainText('מכירות');
    await expect(app.rows()).toHaveCount(2);
    await page.getByRole('button', { name: 'ערוך פרטים' }).click();
    await page.getByLabel('זמן אספקה').fill('5');
    await modal(app).getByRole('button', { name: 'שמור פרטים' }).click();
    await expect(app.toast('הפרטים נשמרו')).toBeVisible();
    expect(api.callsTo('PATCH', `/suppliers/${ID.plastopack}`)[0]!.body).toMatchObject({ lead_time_days: 5 });
    await expect(facts).toContainText('זמן אספקה5 ימים');
    await page.getByRole('button', { name: 'קבלה מהספק' }).click();
    await expect(page).toHaveURL(/\/receipts\/new$/);
  });

  test('back link returns to suppliers', async ({ app, page }) => {
    await app.goto(`/suppliers/${ID.alfa}`);
    await page.locator('main').getByRole('link', { name: 'ספקים' }).click();
    await expect(page).toHaveURL(/\/suppliers$/);
  });
});
