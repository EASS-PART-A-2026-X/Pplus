import { expect, ID, test, type App } from '../fixtures';

async function open(app: App) {
  await app.goto('/today');
  await app.page.keyboard.press('Control+k');
  const dlg = app.dialog('חיפוש ופעולות');
  await expect(dlg).toBeVisible();
  return dlg;
}

test.describe('command palette (Ctrl+K)', () => {
  test('with no query: open drafts and every screen/action', async ({ app }) => {
    const dlg = await open(app);
    const drafts = dlg.getByRole('group', { name: 'טיוטות פתוחות' });
    await expect(drafts.getByRole('option')).toHaveCount(2);
    await expect(drafts).toContainText('קבלה');
    await expect(drafts).toContainText('פלסטופק');
    await expect(dlg.getByRole('group', { name: 'פעולות ומסכים' }).getByRole('option')).toHaveCount(10);
  });

  const actions: [string, RegExp][] = [
    ['קבלת סחורה חדשה', /\/receipts\/new$/],
    ['משלוח חדש', /\/shipments\/new$/],
    ['התאמת מלאי', /\/adjustments\/new$/],
    ['מוצר חדש', /\/items\/new$/],
    ['היום', /\/today$/],
    ['תנועות מלאי', /\/moves$/],
    ['לקוחות', /\/customers$/],
    ['ספקים', /\/suppliers$/],
    ['הגדרות', /\/settings$/],
    ['מדריך למשתמש', /\/settings\/guide$/],
  ];
  for (const [label, url] of actions) {
    test(`action "${label}" navigates and closes the palette`, async ({ app, page }) => {
      const dlg = await open(app);
      await dlg.getByRole('option', { name: label, exact: true }).click();
      await expect(page).toHaveURL(url);
      await expect(dlg).toHaveCount(0);
    });
  }

  test('actions match English keywords too ("ledger")', async ({ app, page }) => {
    const dlg = await open(app);
    await dlg.getByRole('combobox').fill('ledger');
    const opts = dlg.getByRole('group', { name: 'פעולות ומסכים' }).getByRole('option');
    await expect(opts).toHaveCount(1);
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/\/moves$/);
  });

  const itemQueries: [string, string, string][] = [
    ['spec with x', '75x90', ID.bag7590],
    ['spec with ×', '50×60', ID.bag5060],
    ['SKU', 'BAG-100', ID.bag100],
    ['barcode', '7290000000024', ID.bag5060],
    ['two tokens', 'אשפה 28', ID.bag7590],
  ];
  for (const [what, q, id] of itemQueries) {
    test(`finds an item by ${what} and opens it`, async ({ app, page }) => {
      const dlg = await open(app);
      await dlg.getByRole('combobox').fill(q);
      const group = dlg.getByRole('group', { name: 'מוצרים' });
      await expect(group.getByRole('option')).toHaveCount(1);
      await expect(group.getByRole('option')).toContainText('זמין');
      await group.getByRole('option').click();
      await expect(page).toHaveURL(new RegExp(`/items/${id}$`));
    });
  }

  test('finds a document by number', async ({ app, api, page }) => {
    const dlg = await open(app);
    await dlg.getByRole('combobox').fill('RCT-000002');
    const group = dlg.getByRole('group', { name: 'מסמכים' });
    await expect(group.getByRole('option')).toHaveCount(1);
    await expect(group).toContainText('אלפא פלסט');
    await group.getByRole('option').click();
    const id = api.db.docs.find((d) => d.display_number === 'RCT-000002')!.id;
    await expect(page).toHaveURL(new RegExp(`/documents/${id}$`));
  });

  test('finds customers and suppliers by name', async ({ app, page }) => {
    let dlg = await open(app);
    await dlg.getByRole('combobox').fill('שיבא');
    let group = dlg.getByRole('group', { name: 'לקוחות וספקים' });
    await expect(group.getByRole('option')).toHaveCount(1);
    await expect(group).toContainText('לקוח');
    await group.getByRole('option').click();
    await expect(page).toHaveURL(new RegExp(`/customers/${ID.sheba}$`));

    await page.keyboard.press('Control+k');
    dlg = app.dialog('חיפוש ופעולות');
    // The query was cleared when the palette navigated.
    await expect(dlg.getByRole('combobox')).toHaveValue('');
    await dlg.getByRole('combobox').fill('פלסטופק');
    group = dlg.getByRole('group', { name: 'לקוחות וספקים' });
    await expect(group).toContainText('ספק');
    await group.getByRole('option').click();
    await expect(page).toHaveURL(new RegExp(`/suppliers/${ID.plastopack}$`));
  });

  test('keyboard: arrows move, Enter opens', async ({ app, page }) => {
    const dlg = await open(app);
    await dlg.getByRole('combobox').fill('הגדרות');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/\/settings$/);
  });

  test('no match shows the hint', async ({ app }) => {
    const dlg = await open(app);
    await dlg.getByRole('combobox').fill('zzzzqq');
    await expect(dlg).toContainText('לא נמצא דבר עבור „zzzzqq”');
    await expect(dlg.getByRole('option')).toHaveCount(0);
  });

  test('Escape and the backdrop close it', async ({ app, page }) => {
    let dlg = await open(app);
    await page.keyboard.press('Escape');
    await expect(dlg).toHaveCount(0);
    await page.keyboard.press('Control+k');
    dlg = app.dialog('חיפוש ופעולות');
    await expect(dlg).toBeVisible();
    await page.mouse.click(10, 990);
    await expect(dlg).toHaveCount(0);
  });
});
