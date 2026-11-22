import { expect, ID, test } from '../fixtures';

/* Below 768 px the sidebar is replaced by four bottom tabs and an "עוד" sheet (02 §3). */
test.describe('mobile navigation', () => {
  test('sidebar is hidden; bottom tabs are shown', async ({ app, page }) => {
    await app.goto('/today');
    await expect(app.sidebar()).toBeHidden();
    const tabs = page.getByRole('navigation', { name: 'ניווט', exact: true });
    await expect(tabs.getByRole('link')).toHaveText(['היום', 'מוצרים', 'קבלה']);
    await expect(tabs.getByRole('button', { name: 'עוד' })).toBeVisible();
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

  test('"עוד" opens every screen; choosing one navigates and closes the sheet', async ({ app, page }) => {
    await app.goto('/today');
    await page.getByRole('button', { name: 'עוד' }).click();
    const sheet = app.dialog('עוד');
    await expect(sheet).toBeVisible();
    await expect(sheet.getByRole('link')).toHaveCount(10);
    await expect(sheet.getByRole('link', { name: /מוצרים/ })).toContainText('2');
    await sheet.getByRole('link', { name: 'לקוחות' }).click();
    await expect(page).toHaveURL(/\/customers$/);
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
    test('"מוצר חדש" is a FAB and CSV sits in ⋯', async ({ app, page }) => {
      await app.goto('/items');
      await expect(app.rows()).toHaveCount(12);
      await expect(page.getByRole('button', { name: 'מוצר חדש' })).toHaveCSS('position', 'fixed');
      await expect(page.getByRole('button', { name: 'ייצוא CSV' })).toHaveCount(0);
      await page.getByRole('button', { name: 'פעולות נוספות' }).click();
      await expect(page.getByRole('menuitem', { name: 'ייצוא CSV' })).toBeVisible();
      await page.keyboard.press('Escape');
      await page.getByRole('button', { name: 'מוצר חדש' }).click();
      await expect(page).toHaveURL(/\/items\/new$/);
    });

    test('quick chips stay on one scrolling row', async ({ app, page }) => {
      await app.goto('/items');
      const group = page.getByRole('group', { name: 'סינון מהיר' });
      await expect(group).toHaveCSS('overflow-x', 'auto');
      const ys = await group.getByRole('button').evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().top)));
      expect(new Set(ys).size).toBe(1);
      // Categories are not chips here; they live in the filter sheet.
      await expect(group.getByRole('button', { name: 'שקיות גופיה' })).toHaveCount(0);
    });

    test('category is chosen in the "סינון" bottom sheet', async ({ app, page }) => {
      await app.goto('/items');
      await page.getByRole('button', { name: 'סינון', exact: true }).click();
      const sheet = app.dialog('סינון');
      await sheet.getByRole('radio', { name: 'שקיות גופיה' }).click();
      await expect(sheet).toHaveCount(0);
      await expect(page).toHaveURL(/category=cat-vest/);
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
