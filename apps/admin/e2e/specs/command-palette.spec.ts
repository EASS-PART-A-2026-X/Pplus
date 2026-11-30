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
    await expect(dlg.getByRole('group', { name: 'פעולות ומסכים' }).getByRole('option')).toHaveCount(15);
    await expect(dlg.getByRole('group', { name: 'כלים' }).getByRole('option')).toHaveText([/קיצורי מקלדת/, /מעבר למצב (כהה|בהיר)/]);
    // Nothing visited yet besides this page: no "recent" group.
    await expect(dlg.getByRole('group', { name: 'אחרונים' })).toHaveCount(0);
  });

  test('G-6: every screen with a shortcut shows its keys beside it', async ({ app }) => {
    const dlg = await open(app);
    const group = dlg.getByRole('group', { name: 'פעולות ומסכים' });
    const keys = async (name: string) =>
      (await group.getByRole('option', { name, exact: true }).locator('kbd').allTextContents()).join(' ');
    expect(await keys('קבלת סחורה חדשה')).toBe('N R');
    expect(await keys('מוצרים')).toBe('G I');
    expect(await keys('קבלות')).toBe('G R');
    expect(await keys('היום')).toBe('G T');
    expect(await keys('מדריך למשתמש')).toBe('');
  });

  const actions: [string, RegExp][] = [
    ['קבלת סחורה חדשה', /\/receipts\/new$/],
    ['משלוח חדש', /\/shipments\/new$/],
    ['התאמת מלאי', /\/adjustments\/new$/],
    ['מוצר חדש', /\/items\/new$/],
    ['היום', /\/today$/],
    ['מפת המחסן', /\/warehouse$/],
    ['מוצרים', /\/items$/],
    ['קבלות', /\/receipts$/],
    ['משלוחים', /\/shipments$/],
    ['התאמות', /\/adjustments$/],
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

  test('PAL-1: an exact barcode is marked and Enter jumps straight to the item', async ({ app, page }) => {
    const dlg = await open(app);
    const input = dlg.getByRole('combobox');
    // A scanner types fast and ends with Enter.
    await input.pressSequentially('7290000000024', { delay: 5 });
    await expect(dlg.getByRole('option').first()).toContainText('ברקוד מלא');
    await input.press('Enter');
    await expect(page).toHaveURL(new RegExp(`/items/${ID.bag5060}$`));
  });

  test('PAL-1: item results show the SKU; an exact SKU is marked', async ({ app }) => {
    const dlg = await open(app);
    await dlg.getByRole('combobox').fill('BAG-100');
    const opt = dlg.getByRole('group', { name: 'מוצרים' }).getByRole('option');
    await expect(opt).toHaveCount(1);
    await expect(opt).toContainText('BAG-100');
    await dlg.getByRole('combobox').fill('בג');
    await expect(dlg.getByText('מק״ט מלא')).toHaveCount(0);
  });

  test('PAL-2: recent pages when the field is empty, newest first, without the current page', async ({ app, page }) => {
    await app.goto('/moves');
    await page.goto(`/items/${ID.bag7590}`);
    await expect(app.heading()).toContainText('שקית אשפה');
    await page.goto('/customers');
    await expect(app.heading()).toHaveText('לקוחות');
    await page.keyboard.press('Control+k');
    const dlg = app.dialog('חיפוש ופעולות');
    const recent = dlg.getByRole('group', { name: 'אחרונים' }).getByRole('option');
    await expect(recent).toHaveText([/שקית אשפה 75×90.*מוצר/, /תנועות מלאי/]);
    await recent.first().click();
    await expect(page).toHaveURL(new RegExp(`/items/${ID.bag7590}$`));
    // Typing hides recents in favour of results.
    await page.keyboard.press('Control+k');
    await app.dialog('חיפוש ופעולות').getByRole('combobox').fill('לקוחות');
    await expect(app.dialog('חיפוש ופעולות').getByRole('group', { name: 'אחרונים' })).toHaveCount(0);
  });

  test('PAL-2: on an item page — receipt / shipment for this item, copy SKU', async ({ app, api, page, context }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await app.goto(`/items/${ID.bag7590}`);
    await expect(app.heading()).toContainText('שקית אשפה');
    await page.keyboard.press('Control+k');
    let dlg = app.dialog('חיפוש ופעולות');
    const ctx = dlg.getByRole('group', { name: /^במוצר הזה/ });
    await expect(ctx.getByRole('option').first()).toHaveText('קבלה למוצר הזה');
    await ctx.getByRole('option', { name: /העתק מק״ט/ }).click();
    await expect(app.toast(/המק״ט .* הועתק/)).toBeVisible();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(api.db.items.find((i) => i.id === ID.bag7590)!.sku);
    await page.keyboard.press('Control+k');
    dlg = app.dialog('חיפוש ופעולות');
    await dlg.getByRole('combobox').fill('משלוח למוצר');
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(new RegExp(`/shipments/new\\?items=${ID.bag7590}$`));
    await expect(page.getByRole('button', { name: /^מוצר: שקית אשפה 75×90/ })).toBeVisible();
  });

  test('PAL-2: on a draft — post opens the page’s own confirm dialog; duplicate makes a new draft', async ({ app, api, page }) => {
    const draft = api.db.docs.find((d) => d.status === 'draft' && d.kind === 'receipt')!;
    await app.goto(`/documents/${draft.id}`);
    await expect(page.getByRole('button', { name: 'רשום קבלה' })).toBeVisible();
    await page.keyboard.press('Control+k');
    let dlg = app.dialog('חיפוש ופעולות');
    const ctx = dlg.getByRole('group', { name: /^במסמך הזה/ });
    await expect(ctx.getByRole('option', { name: 'רשום קבלה' })).toBeVisible();
    await ctx.getByRole('option', { name: 'רשום קבלה' }).click();
    await expect(dlg).toHaveCount(0);
    await expect(page.getByRole('dialog')).toBeVisible();
    await expect(page.getByRole('dialog')).not.toHaveAccessibleName('חיפוש ופעולות');
    // Nothing is posted until the person confirms in that dialog.
    expect(api.callsTo('POST', `/documents/${draft.id}/post`)).toHaveLength(0);
    await page.keyboard.press('Escape');

    await page.keyboard.press('Control+k');
    dlg = app.dialog('חיפוש ופעולות');
    await dlg.getByRole('option', { name: /שכפל כטיוטה חדשה/ }).click();
    await expect(page).toHaveURL(new RegExp(`/receipts/new\\?items=${ID.bag5060}$`));
  });

  test('PAL-2: a posted document offers the ledger and copying its number, not posting', async ({ app, api, page }) => {
    const doc = api.db.docs.find((d) => d.display_number === 'RCT-000001')!;
    await app.goto(`/documents/${doc.id}`);
    await expect(app.heading()).toContainText('RCT-000001');
    await page.keyboard.press('Control+k');
    const ctx = app.dialog('חיפוש ופעולות').getByRole('group', { name: /^במסמך הזה/ });
    await expect(ctx.getByRole('option', { name: 'רשום קבלה' })).toHaveCount(0);
    await ctx.getByRole('option', { name: 'תנועות המלאי של המסמך' }).click();
    await expect(page).toHaveURL(new RegExp(`/moves\\?document=${doc.id}$`));
  });

  test('theme command switches dark mode', async ({ app, page }) => {
    await page.emulateMedia({ colorScheme: 'light' });
    const dlg = await open(app);
    await dlg.getByRole('combobox').fill('dark');
    await dlg.getByRole('option', { name: 'מעבר למצב כהה' }).click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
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
