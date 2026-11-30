import { expect, ID, test } from '../fixtures';

/* Below 768 px the sidebar is replaced by four bottom tabs and an "עוד" sheet (02 §3). */
test.describe('mobile navigation', () => {
  test('sidebar is hidden; bottom tabs are shown', async ({ app, page }) => {
    await app.goto('/today');
    await expect(app.sidebar()).toBeHidden();
    const tabs = page.getByRole('navigation', { name: 'ניווט', exact: true });
    await expect(tabs.getByRole('link')).toHaveText(['היום', /^מוצרים/, 'קבלה']);
    await expect(tabs.getByRole('button', { name: 'עוד' })).toBeVisible();
  });

  test('the tabs carry the sidebar badges: low stock on "מוצרים", open drafts on "עוד"', async ({ app, page }) => {
    await app.goto('/today');
    const tabs = page.getByRole('navigation', { name: 'ניווט', exact: true });
    await expect(tabs.getByLabel('2 מוצרים מתחת לנקודת הזמנה')).toHaveText('2');
    await expect(tabs.getByRole('button', { name: /^עוד/ }).getByLabel(/טיוטות פתוחות|טיוטה אחת פתוחה/)).toBeVisible();
  });

  test('the top bar has no logo on a phone; the search keeps its hint', async ({ app, page }) => {
    await app.goto('/today');
    await expect(page.locator('header svg[viewBox="0 0 32 32"]')).toHaveCount(0);
    await expect(page.getByRole('button', { name: /חיפוש מוצר/ })).toBeVisible();
  });

  const tabs: [string, RegExp][] = [
    ['מוצרים', /\/items$/],
    ['קבלה', /\/receipts\/new$/],
    ['היום', /\/today$/],
  ];
  for (const [label, url] of tabs) {
    test(`tab "${label}" navigates`, async ({ app, page }) => {
      await app.goto('/moves');
      await page.getByRole('navigation', { name: 'ניווט', exact: true }).getByRole('link', { name: label }).click();
      await expect(page).toHaveURL(url);
    });
  }

  test('"עוד" groups the screens the tabs do not show; choosing one navigates and closes the sheet', async ({ app, page }) => {
    await app.goto('/today');
    await page.getByRole('button', { name: /^עוד/ }).click();
    const sheet = app.dialog('עוד');
    await expect(sheet).toBeVisible();
    // Today and items are tabs already, so the sheet leaves them out.
    await expect(sheet.getByRole('link')).toHaveCount(8);
    await expect(sheet.getByRole('link', { name: /מוצרים/ })).toHaveCount(0);
    await expect(sheet.getByRole('region', { name: 'פעולות' })).toBeVisible();
    await expect(sheet.getByRole('region', { name: 'רשומות' })).toBeVisible();
    await sheet.getByRole('link', { name: 'לקוחות' }).click();
    await expect(page).toHaveURL(/\/customers$/);
    await expect(sheet).toHaveCount(0);
  });

  test('"עוד" opens a new document from its first row', async ({ app, page }) => {
    await app.goto('/today');
    await page.getByRole('button', { name: /^עוד/ }).click();
    const sheet = app.dialog('עוד');
    await sheet.getByRole('region', { name: 'פתח מסמך חדש' }).getByRole('button', { name: /משלוח/ }).click();
    await expect(page).toHaveURL(/\/shipments\/new$/);
    await expect(sheet).toHaveCount(0);
  });

  test('the sheet closes with its X and with the backdrop', async ({ app, page }) => {
    await app.goto('/today');
    await page.getByRole('button', { name: 'עוד' }).click();
    const sheet = app.dialog('עוד');
    await sheet.getByRole('button', { name: 'סגור' }).last().click();
    await expect(sheet).toHaveCount(0);
    await page.getByRole('button', { name: 'עוד' }).click();
    await sheet.getByRole('button', { name: 'סגור' }).first().click({ position: { x: 20, y: 20 } });
    await expect(sheet).toHaveCount(0);
  });

  test('"חדש" keeps an accessible name when its label is hidden', async ({ app, page }) => {
    await app.goto('/today');
    await page.getByRole('button', { name: 'צור מסמך חדש' }).click();
    await page.getByRole('menuitem', { name: /משלוח ללקוח/ }).click();
    await expect(page).toHaveURL(/\/shipments\/new$/);
  });

  test.describe('items list on a phone (ITM-7)', () => {
    test('no page FAB covers the list (the top bar creates a product) and CSV sits in ⋯', async ({ app, page }) => {
      await app.goto('/items');
      await expect(app.rows()).toHaveCount(12);
      await expect(page.getByRole('button', { name: 'מוצר חדש' })).toHaveCount(0);
      await expect(page.getByRole('button', { name: 'ייצוא CSV' })).toHaveCount(0);
      await page.getByRole('button', { name: 'פעולות נוספות' }).click();
      await expect(page.getByRole('menuitem', { name: 'ייצוא CSV' })).toBeVisible();
      await page.keyboard.press('Escape');
      await page.getByRole('button', { name: 'צור מסמך חדש' }).click();
      await page.getByRole('menuitem', { name: /^מוצר/ }).click();
      await expect(page).toHaveURL(/\/items\/new$/);
    });

    test('"צריך להזמין" sits next to the search; the icon panel is not on the page', async ({ app, page }) => {
      await app.goto('/items');
      await expect(page.getByRole('button', { name: /^צריך להזמין/ })).toBeVisible();
      await expect(page.getByRole('group', { name: 'קטגוריה', exact: true })).toHaveCount(0);
    });

    test('icon filters are in the "סינון" bottom sheet', async ({ app, page }) => {
      await app.goto('/items');
      await page.getByRole('button', { name: 'סינון', exact: true }).click();
      const sheet = app.dialog('סינון');
      await sheet.getByRole('group', { name: 'קטגוריה', exact: true }).getByRole('button', { name: /^שקיות גופיה \d/ }).click();
      await expect(page).toHaveURL(/category=cat-vest/);
      await page.keyboard.press('Escape');
      await expect(sheet).toHaveCount(0);
      await expect(app.rows()).toHaveCount(9);
      await expect(page.getByRole('button', { name: 'סינון (1 פעיל)' })).toBeVisible();
      await page.getByRole('button', { name: 'הסר סינון: קטגוריה: שקיות גופיה' }).click();
      await expect(app.rows()).toHaveCount(12);
    });

    test('a row tap opens the item; there is no side preview', async ({ app, page }) => {
      await app.goto('/items');
      await app.rows().nth(1).getByText('נמוך').click();
      await expect(page).toHaveURL(new RegExp(`/items/${ID.bag5060}$`));
    });

    test('the camera button in the search scans a barcode into the filter', async ({ app, page }) => {
      await page.addInitScript(() => {
        class FakeDetector {
          async detect() {
            return [{ rawValue: '7290000000024' }];
          }
        }
        (window as unknown as { BarcodeDetector: unknown }).BarcodeDetector = FakeDetector;
        Object.defineProperty(navigator, 'mediaDevices', {
          configurable: true,
          value: {
            getUserMedia: async () => {
              const c = document.createElement('canvas');
              c.width = 64;
              c.height = 48;
              const ctx = c.getContext('2d')!;
              ctx.fillStyle = '#888';
              ctx.fillRect(0, 0, 64, 48);
              const stream = c.captureStream(10);
              setInterval(() => ctx.fillRect(0, 0, 64, 48), 100);
              return stream;
            },
          },
        });
      });
      await app.goto('/items');
      await page.getByRole('button', { name: 'סריקת ברקוד במצלמה' }).click();
      await expect(page.getByLabel('סינון מוצרים')).toHaveValue('7290000000024');
      await expect(app.dialog('סריקת ברקוד')).toHaveCount(0);
      await expect(app.rows()).toHaveCount(1);
      await expect(app.rows().first()).toContainText('50×60');
    });

    test('without BarcodeDetector there is no camera button', async ({ app, page }) => {
      await page.addInitScript(() => delete (window as { BarcodeDetector?: unknown }).BarcodeDetector);
      await app.goto('/items');
      await expect(app.rows()).toHaveCount(12);
      await expect(page.getByRole('button', { name: 'סריקת ברקוד במצלמה' })).toHaveCount(0);
    });
  });

  test('document lines render as cards and the editor still posts', async ({ app, api, page }) => {
    await app.goto(`/receipts/new?items=${ID.bag7590}`);
    await page.getByRole('combobox', { name: /^ספק/ }).selectOption(ID.alfa);
    await page.getByLabel('כמות בשורה 1').fill('2');
    await page.getByRole('button', { name: 'רשום קבלה' }).click();
    await app.dialog('רשום קבלה?').getByRole('button', { name: 'רשום קבלה: שורה אחת' }).click();
    await expect(app.toast(/קבלה RCT-000004 נרשמה/)).toBeVisible();
    expect(api.db.items.find((i) => i.id === ID.bag7590)!.on_hand).toBe(8000);
  });
});
