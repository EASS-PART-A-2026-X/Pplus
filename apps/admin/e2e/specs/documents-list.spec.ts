import { expect, ID, problem, test } from '../fixtures';

const kinds = [
  { kind: 'receipt', path: '/receipts', title: 'קבלות', create: 'קבלה חדשה', partnerHead: 'ספק', all: 4, posted: 3 },
  { kind: 'shipment', path: '/shipments', title: 'משלוחים', create: 'משלוח חדש', partnerHead: 'לקוח', all: 3, posted: 2 },
  { kind: 'adjustment', path: '/adjustments', title: 'התאמות', create: 'התאמה חדשה', partnerHead: 'סיבה', all: 1, posted: 1 },
] as const;

for (const k of kinds) {
  test.describe(`${k.title} list`, () => {
    test('lists every document of the kind', async ({ app }) => {
      await app.goto(k.path);
      await expect(app.heading()).toHaveText(k.title);
      await expect(app.rows()).toHaveCount(k.all);
      await expect(app.page.getByRole('columnheader', { name: k.partnerHead, exact: true })).toBeVisible();
    });

    test('status chips filter and update the URL', async ({ app, page }) => {
      await app.goto(k.path);
      const group = page.getByRole('group', { name: 'סינון לפי מצב' });
      await group.getByRole('button', { name: 'נרשמו' }).click();
      await expect(page).toHaveURL(new RegExp(`${k.path}\\?status=posted$`));
      await expect(app.rows()).toHaveCount(k.posted);
      await group.getByRole('button', { name: /^טיוטות/ }).click();
      await expect(page).toHaveURL(/status=draft$/);
      await expect(app.rows()).toHaveCount(k.all - k.posted);
      // Nothing is cancelled, so that chip is hidden; reached by URL it stays, active, to be turned off.
      await expect(group.getByRole('button', { name: /^בוטלו/ })).toHaveCount(0);
      await app.goto(`${k.path}?status=cancelled`);
      await expect(page.getByText('אין מסמכים במצב הזה.')).toBeVisible();
      await expect(group.getByRole('button', { name: /^בוטלו/ })).toBeVisible();
      await group.getByRole('button', { name: 'הכול' }).click();
      await expect(page).toHaveURL(new RegExp(`${k.path}$`));
      await expect(app.rows()).toHaveCount(k.all);
    });

    test(`"${k.create}" opens a new document (header and empty-state buttons)`, async ({ app, page }) => {
      await app.goto(k.path);
      await page.locator('main header').getByRole('button', { name: k.create }).click();
      await expect(page).toHaveURL(new RegExp(`${k.path}/new$`));
      await app.goto(`${k.path}?status=cancelled`);
      await page.locator('main').getByRole('button', { name: k.create }).last().click();
      await expect(page).toHaveURL(new RegExp(`${k.path}/new$`));
    });

    test('row click and Enter open the document', async ({ app, api, page }) => {
      await app.goto(k.path);
      const first = api.db.docs.filter((d) => d.kind === k.kind).sort((a, b) => b.occurred_at.localeCompare(a.occurred_at))[0]!;
      await app.rows().first().locator('td').nth(4).click();
      await expect(page).toHaveURL(new RegExp(`/documents/${first.id}$`));
      await page.goBack();
      await app.rows().first().focus();
      await page.keyboard.press('Enter');
      await expect(page).toHaveURL(new RegExp(`/documents/${first.id}$`));
    });

    test('CSV export (in ⋯, like every list)', async ({ app, page }) => {
      await app.goto(k.path);
      await expect(app.rows()).toHaveCount(k.all);
      await page.getByRole('button', { name: 'פעולות נוספות' }).click();
      const { file, text } = await app.csv(() => page.getByRole('menuitem', { name: 'ייצוא CSV' }).click());
      expect(file.suggestedFilename()).toMatch(new RegExp(`^pplus-${k.title}-\\d{4}-\\d{2}-\\d{2}\\.csv$`));
      const lines = text.slice(1).split('\r\n');
      expect(lines[0]).toBe(`מספר,תאריך,${k.partnerHead},אסמכתא,שורות,מצב`);
      expect(lines).toHaveLength(k.all + 1);
    });

    test('no documents at all: the kind-specific empty text', async ({ app, api, page }) => {
      api.db.docs = api.db.docs.filter((d) => d.kind !== k.kind);
      await app.goto(k.path);
      await expect(page.getByText(/^עדיין אין/)).toBeVisible();
      await page.getByRole('button', { name: 'פעולות נוספות' }).click();
      await expect(page.getByRole('menuitem', { name: 'ייצוא CSV' })).toHaveAttribute('aria-disabled', 'true');
    });
  });
}

test.describe('documents lists: details', () => {
  test('receipt rows: number, partner, reference, lines, status; drafts read "טיוטה"', async ({ app }) => {
    await app.goto('/receipts');
    const draft = app.rows().filter({ hasText: 'DN-4471' });
    await expect(draft).toContainText('טיוטה');
    await expect(draft).toContainText('פלסטופק');
    const posted = app.rows().filter({ hasText: 'RCT-000001' });
    await expect(posted).toContainText('DN-1001');
    // DOC-3: main items and the total per unit instead of a bare line count.
    await expect(posted).toContainText('שקית אשפה 75×90 ס״מ +11 נוספים');
    // One chip per unit, so quantities compare across rows.
    await expect(posted.getByTestId('qty-chips').locator('> span')).toHaveText(['40 קר׳', '75 גל׳', '9,200 יח׳']);
    await expect(posted).toContainText('נרשם');
  });

  test('a draft row: "ללא מספר", the date with its age (amber when stale), pinned on top (DOC-1)', async ({ app, api }) => {
    // An older draft still sorts above newer posted documents.
    api.db.draft('receipt', { partner: ID.alfa, external_ref: 'OLD-DRAFT', occurred_at: new Date(Date.now() - 3 * 86_400_000).toISOString(), lines: [{ item_id: ID.vest1, qty: 1, uom_code: 'unit' }] });
    await app.goto('/receipts');
    const rows = app.rows();
    await expect(rows).toHaveCount(5);
    await expect(rows.nth(0)).toHaveClass(/\bdoc-draft\b/);
    await expect(rows.nth(1)).toHaveClass(/\bdoc-draft\b/);
    await expect(rows.nth(2)).not.toHaveClass(/\bdoc-draft\b/);
    const old = rows.filter({ hasText: 'OLD-DRAFT' });
    const number = old.locator('td').first();
    await expect(number).toContainText('ללא מספר');
    await expect(number).not.toContainText('טיוטה');
    const date = old.locator('time');
    await expect(date).toContainText(/\d{1,2}\.\d{1,2}\.\d{4}/);
    await expect(date.locator('span').last()).toHaveClass(/text-signal/);
    await expect(old.locator('td').last()).toHaveText('טיוטה');
    // A draft open for more than a day is called out above the table.
    await expect(app.page.getByTestId('stale-drafts')).toContainText('המשך את הוותיקה');
  });

  test('every date reads the same way: the full date, with how long ago under it', async ({ app }) => {
    await app.goto('/receipts');
    const dates = app.page.locator('tbody time');
    await expect(dates).toHaveCount(4);
    for (const d of await dates.all()) await expect(d.locator('span').first()).toHaveText(/^\d{1,2}\.\d{1,2}\.\d{4}$/);
  });

  test('a short list: the count in its own noun, and how the kind works under it', async ({ app, page }) => {
    await app.goto('/receipts');
    await expect(page.getByText('4 קבלות', { exact: true })).toBeVisible();
    const guide = page.getByTestId('list-guide');
    await expect(guide).toContainText('איך עובדים עם קבלות');
    await expect(guide.getByRole('listitem')).toHaveCount(3);
    await page.getByRole('searchbox', { name: 'סינון קבלות' }).fill('DN-1001');
    await expect(guide).toHaveCount(0);
  });

  test('the guide can be dismissed, stays gone after a reload, and comes back from its link', async ({ app, page }) => {
    await app.goto('/receipts');
    await page.getByRole('button', { name: 'הסתר את ההסבר' }).click();
    await expect(page.getByTestId('list-guide')).toHaveCount(0);
    await page.reload();
    await expect(page.getByText('4 קבלות', { exact: true })).toBeVisible();
    await expect(page.getByTestId('list-guide')).toHaveCount(0);
    await page.getByRole('button', { name: /הצג הסבר/ }).click();
    await expect(page.getByTestId('list-guide')).toBeVisible();
  });

  test('every list shares one header: title, subtitle, summary, the same tabs', async ({ app, page }) => {
    for (const path of ['/receipts', '/shipments', '/adjustments']) {
      await app.goto(path);
      await expect(page.locator('main header h1 + div')).not.toBeEmpty();
      await expect(page.getByTestId('list-summary')).toBeVisible();
      const group = page.getByRole('group', { name: 'סינון לפי מצב' });
      for (const tab of [/^הכול/, /^טיוטות/, /^נרשמו/]) await expect(group.getByRole('button', { name: tab })).toBeVisible();
    }
  });

  test('the drafts chip shows the draft count', async ({ app, page }) => {
    await app.goto('/receipts');
    await expect(page.getByRole('button', { name: /^טיוטות/ })).toContainText('1');
  });

  test('adjustments show the reason as a badge, read from the document', async ({ app }) => {
    await app.goto('/adjustments');
    await expect(app.rows().first().locator('td').nth(2)).toHaveText('פחת או נזק');
    // The note stays on the document; the list has no notes column for adjustments.
    await expect(app.rows().first()).not.toContainText('נקרע במחסן');
    await expect(app.rows().first().getByTestId('qty-chips')).toHaveText('−10 יח׳');
    await expect(app.page.locator('main header')).toContainText('תיקוני יתרה עם סיבה');
  });

  test('"טען עוד" fetches the next page', async ({ app, api, page }) => {
    for (let i = 0; i < 100; i++) {
      api.db.draft('receipt', { partner: ID.alfa, external_ref: `BULK-${i}`, occurred_at: new Date(Date.now() - 40 * 86_400_000 - i * 60_000).toISOString(), lines: [{ item_id: ID.vest1, qty: 1, uom_code: 'unit' }] });
    }
    await app.goto('/receipts');
    await expect(app.rows()).toHaveCount(100);
    await page.getByRole('button', { name: 'טען עוד' }).click();
    await expect(app.rows()).toHaveCount(104);
    await expect(page.getByRole('button', { name: 'טען עוד' })).toHaveCount(0);
  });

  test('a failed load shows the error; retry recovers', async ({ app, api, page }) => {
    api.failNext({ method: 'GET', path: '/documents', status: 500, times: 3, when: (c) => c.query.kind === 'shipment' && !c.query.status, body: problem(500, 'x', 'טעינת המסמכים נכשלה') });
    await app.goto('/shipments');
    await expect(page.getByRole('alert')).toContainText('טעינת המסמכים נכשלה', { timeout: 15_000 });
    await page.getByRole('button', { name: 'נסה שוב' }).click();
    await expect(app.rows()).toHaveCount(3);
  });
});

test.describe('documents lists: search, filters and summary (DOC-2, DOC-4)', () => {
  test('every status chip has a count', async ({ app, page }) => {
    await app.goto('/receipts');
    const group = page.getByRole('group', { name: 'סינון לפי מצב' });
    await expect(group.getByRole('button', { name: /^הכול/ })).toContainText('4');
    await expect(group.getByRole('button', { name: /^טיוטות/ })).toContainText('1');
    await expect(group.getByRole('button', { name: /^נרשמו/ })).toContainText('3');
    // A status with no documents has no chip.
    await expect(group.getByRole('button', { name: /^בוטלו/ })).toHaveCount(0);
  });

  test('a supplier name in a row filters the list to that supplier', async ({ app, page }) => {
    await app.goto('/receipts');
    await app.rows().filter({ hasText: 'DN-4471' }).getByRole('button', { name: 'פלסטופק' }).click();
    await expect(page).toHaveURL(/\/receipts\?partner=/);
    await expect(page.getByLabel('סינונים פעילים')).toContainText('ספק: פלסטופק');
  });

  test('the open-drafts count in the summary filters to drafts', async ({ app, page }) => {
    await app.goto('/shipments');
    await page.getByTestId('list-summary').getByRole('button', { name: 'טיוטה אחת פתוחה' }).click();
    await expect(page).toHaveURL(/status=draft$/);
  });

  test('search by number, delivery note and supplier', async ({ app, page }) => {
    await app.goto('/receipts');
    const box = page.getByRole('searchbox', { name: 'סינון קבלות' });
    await box.fill('RCT-000001');
    await expect(app.rows()).toHaveCount(1);
    await box.fill('DN-4471');
    await expect(app.rows()).toHaveCount(1);
    await expect(app.rows().first()).toHaveClass(/doc-draft/);
    await box.fill('אלפא');
    await expect(app.rows()).toHaveCount(2);
    await expect(page).toHaveURL(/q=%D7%90%D7%9C%D7%A4%D7%90/);
    await box.fill('zzz');
    await expect(page.getByText('אין מסמכים שמתאימים לסינון.')).toBeVisible();
  });

  test('supplier and date filters go to the server, show as chips and survive a reload', async ({ app, api, page }) => {
    await app.goto('/receipts');
    await page.getByRole('button', { name: 'סינון', exact: true }).click();
    await page.getByLabel('ספק', { exact: true }).selectOption(ID.alfa);
    await page.getByRole('group', { name: 'טווח תאריכים' }).getByRole('button', { name: '7 ימים' }).click();
    await page.keyboard.press('Escape');
    await expect(app.rows()).toHaveCount(2);
    const active = page.getByLabel('סינונים פעילים');
    await expect(active).toContainText('ספק: אלפא פלסט');
    await expect(active).toContainText('תאריך: 7 ימים');
    // The chip follows the URL at once; the filtered request follows a render later, so wait for it.
    const ranged = () => api.callsTo('GET', '/documents').find((c) => c.query.partner_id === ID.alfa && c.query.occurred_from);
    await expect.poll(() => Boolean(ranged())).toBe(true);
    expect(ranged()!.query.occurred_to).toBeTruthy();
    await expect(page).toHaveURL(new RegExp(`partner=${ID.alfa}`));
    await page.reload();
    await expect(app.rows()).toHaveCount(2);
    await expect(page.getByLabel('סינונים פעילים')).toContainText('תאריך: 7 ימים');
    // Removing the date chip keeps the supplier.
    await page.getByRole('button', { name: 'הסר סינון: תאריך: 7 ימים' }).click();
    await expect(page.getByLabel('סינונים פעילים')).not.toContainText('תאריך');
    await expect(page.getByLabel('סינונים פעילים')).toContainText('ספק: אלפא פלסט');
    await page.getByRole('button', { name: 'נקה הכול' }).click();
    await expect(app.rows()).toHaveCount(4);
  });

  test('"החודש הקודם" asks the server for last month, Israel time', async ({ app, api, page }) => {
    await app.goto('/receipts');
    await page.getByRole('button', { name: 'סינון', exact: true }).click();
    await page.getByRole('group', { name: 'טווח תאריכים' }).getByRole('button', { name: 'החודש הקודם' }).click();
    await page.keyboard.press('Escape');
    await expect(page.getByLabel('סינונים פעילים')).toContainText('תאריך: החודש הקודם');
    await expect(page).toHaveURL(/from=\d{4}-\d{2}-01&to=\d{4}-\d{2}-\d{2}/);
    const call = api.callsTo('GET', '/documents').filter((c) => c.query.occurred_from).at(-1)!;
    const from = new Date(call.query.occurred_from!);
    expect(new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem' }).format(from)).toMatch(/-01$/);
    expect(new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Jerusalem', hour: '2-digit', minute: '2-digit' }).format(from)).toBe('00:00');
  });

  test('a one-line summary above the table', async ({ app, page }) => {
    await app.goto('/shipments');
    await expect(page.getByTestId('list-summary')).toHaveText(/^(החודש|בטווח): .*משלוח/);
    await expect(page.getByTestId('list-summary')).toContainText('טיוטה אחת פתוחה');
  });

  test('content is capped at a readable width on a wide screen', async ({ app, page }) => {
    await page.setViewportSize({ width: 2200, height: 1000 });
    await app.goto('/receipts');
    const box = await page.locator('main .page').first().boundingBox();
    expect(box!.width).toBeLessThanOrEqual(1320);
  });
});

