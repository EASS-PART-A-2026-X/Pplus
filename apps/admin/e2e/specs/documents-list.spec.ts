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
      await group.getByRole('button', { name: 'בוטלו' }).click();
      await expect(page.getByText('אין מסמכים במצב הזה.')).toBeVisible();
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

    test('CSV export', async ({ app, page }) => {
      await app.goto(k.path);
      await expect(app.rows()).toHaveCount(k.all);
      const { file, text } = await app.csv(() => page.getByRole('button', { name: 'ייצוא CSV' }).click());
      expect(file.suggestedFilename()).toMatch(new RegExp(`^pplus-${k.title}-\\d{4}-\\d{2}-\\d{2}\\.csv$`));
      const lines = text.slice(1).split('\r\n');
      expect(lines[0]).toBe(`מספר,תאריך,${k.partnerHead},אסמכתא,שורות,מצב`);
      expect(lines).toHaveLength(k.all + 1);
    });

    test('no documents at all: the kind-specific empty text', async ({ app, api, page }) => {
      api.db.docs = api.db.docs.filter((d) => d.kind !== k.kind);
      await app.goto(k.path);
      await expect(page.getByText(/^עדיין אין/)).toBeVisible();
      await expect(page.getByRole('button', { name: 'ייצוא CSV' })).toBeDisabled();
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
    await expect(posted).toContainText('12');
    await expect(posted).toContainText('נרשם');
  });

  test('the drafts chip shows the draft count', async ({ app, page }) => {
    await app.goto('/receipts');
    await expect(page.getByRole('button', { name: /^טיוטות/ })).toContainText('1');
  });

  test('adjustments show the reason, read from the document', async ({ app }) => {
    await app.goto('/adjustments');
    await expect(app.rows().first()).toContainText('פחת או נזק');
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
