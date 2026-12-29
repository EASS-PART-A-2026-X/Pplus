import { expect, ID, test } from '../fixtures';

/* The document editor on a phone (EDT-6). Runs in the mobile project (Pixel 7). */

test.describe('document editor on a phone', () => {
  test('a focused task screen: the bottom tabs step back while editing and return on a posted document', async ({ app, api, page }) => {
    await app.goto('/today');
    const tabs = page.getByRole('navigation', { name: 'ניווט' });
    await expect(tabs).toBeVisible();
    await app.goto('/receipts/new');
    await expect(page.locator('body')).toHaveAttribute('data-focus-mode', 'task');
    await expect(tabs).toHaveCount(0);
    await app.goto(`/documents/${api.db.docs.find((d) => d.display_number === 'RCT-000001')!.id}`);
    await expect(page.locator('body')).not.toHaveAttribute('data-focus-mode', /.*/);
    await expect(tabs).toBeVisible();
  });

  test('only the supplier shows; the rest folds under "פרטים נוספים"', async ({ app, page }) => {
    await app.goto('/receipts/new');
    await expect(page.getByRole('combobox', { name: /^ספק/ })).toBeVisible();
    await expect(page.getByLabel('מס׳ תעודת משלוח של הספק')).toBeHidden();
    await page.getByText('פרטים נוספים').click();
    await page.getByLabel('מס׳ תעודת משלוח של הספק').fill('DN-77');
    await page.getByText('פרטים נוספים').click();
    await expect(page.getByLabel('מס׳ תעודת משלוח של הספק')).toBeHidden();
    await expect(page.locator('summary')).toContainText('DN-77');
  });

  test('a required note opens the fold when posting', async ({ app, page }) => {
    await app.goto(`/adjustments/new?item=${ID.vest1}`);
    await page.getByRole('combobox', { name: /^סיבה/ }).selectOption('other');
    await page.getByLabel('כמות בשורה 1', { exact: true }).fill('1');
    await page.getByRole('button', { name: 'רשום התאמה' }).click();
    await expect(page.getByLabel('הערות')).toBeVisible();
  });

  test('the big scan button adds a scanned item', async ({ app, api, page }) => {
    await app.goto('/shipments/new');
    await page.getByRole('button', { name: 'סרוק ברקוד' }).click();
    const dlg = app.dialog('סריקת ברקוד');
    await dlg.getByLabel('ברקוד').fill('7290000000017');
    await dlg.getByLabel('ברקוד').press('Enter');
    await expect(dlg).toContainText('שקית אשפה 75×90');
    await dlg.getByLabel('ברקוד').fill('7290000000017');
    await dlg.getByLabel('ברקוד').press('Enter');
    await dlg.getByRole('button', { name: 'סיום' }).click();
    await expect(page.getByLabel('כמות בשורה 1', { exact: true })).toHaveValue('2');
    expect(api.callsTo('GET', '/items').filter((c) => c.query.barcode === '7290000000017')).toHaveLength(2);
  });

  test('the scan dialog uses the phone camera where the browser can read barcodes', async ({ app, page }) => {
    await page.addInitScript(() => {
      class FakeDetector {
        async detect() {
          return [{ rawValue: '7290000000017' }];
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
    await app.goto('/shipments/new');
    await page.getByRole('button', { name: 'סרוק ברקוד' }).click();
    await page.getByRole('button', { name: 'סריקת ברקוד במצלמה' }).click();
    // The camera reads the code and the line is added; the typing dialog stays open for the next scan.
    await expect(page.getByRole('dialog').filter({ hasText: 'שקית אשפה 75×90' })).toBeVisible();
    await page.getByRole('button', { name: 'סיום' }).click();
    await expect(page.getByLabel('כמות בשורה 1', { exact: true })).toHaveValue('1');
  });
});

test.describe('lines as stacked cards (ADM-P0-2)', () => {
  test('each line is a card with labelled fields and the page does not scroll sideways', async ({ app, page }) => {
    await app.goto('/receipts/new');
    await expect(page.locator('table.doc-lines thead')).toBeHidden();
    const row = page.locator('table.doc-lines tbody tr').first();
    await expect(row.getByLabel('כמות בשורה 1', { exact: true })).toBeVisible();
    expect(await row.locator('td[data-label="כמות"]').evaluate((e) => getComputedStyle(e, '::before').content)).toContain('כמות');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
  });

  test('the line quantity box shows 99,999.999 unclipped on a phone', async ({ app, page }) => {
    await app.goto('/receipts/new');
    const q = page.getByLabel('כמות בשורה 1', { exact: true });
    // Disabled until an item is picked; the box's size is what is under test, not the item flow.
    await q.evaluate((el: HTMLInputElement) => el.removeAttribute('disabled'));
    await q.fill('99999.999');
    const m = await q.evaluate((el: HTMLInputElement) => ({ sw: el.scrollWidth, cw: el.clientWidth, w: el.getBoundingClientRect().width }));
    expect(m.sw).toBeLessThanOrEqual(m.cw);
    expect(m.w).toBeGreaterThanOrEqual(96);
  });
});
