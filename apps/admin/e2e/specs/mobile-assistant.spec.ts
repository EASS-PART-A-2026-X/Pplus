import AxeBuilder from '@axe-core/playwright';
import { expect, ID, test } from '../fixtures';
import { stubAssistant } from '../assistant-stubs';

/* The assistant on a phone: a floating launcher above the tab bar and a full-screen sheet. */
test.describe('assistant on a phone', () => {
  test('the launcher clears the last row of the list and the tab bar', async ({ app, page }) => {
    await app.goto('/items');
    await expect(app.rows()).toHaveCount(12);
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    await page.waitForTimeout(300);
    const launcher = page.getByRole('button', { name: 'פתח את העוזר' });
    await expect(launcher).toBeVisible();
    const l = (await launcher.boundingBox())!;
    const tabs = (await page.getByRole('navigation', { name: 'ניווט', exact: true }).boundingBox())!;
    expect(l.y + l.height).toBeLessThanOrEqual(tabs.y); // above the tab bar
    // No visible control of the last row sits under the launcher.
    const last = app.rows().last();
    const controls = last.locator('a, button');
    const n = await controls.count();
    const rowBox = (await last.boundingBox())!;
    expect(rowBox.y + rowBox.height).toBeLessThanOrEqual(l.y + 1); // the row ends above it
    // And so does everything the page ends with (its footer, a bulk bar): scrolled to the end, nothing hides behind the button.
    const end = (await page.locator('main').evaluate((m) => Math.max(...[...m.querySelectorAll('*')].map((e) => e.getBoundingClientRect().bottom))));
    expect(end).toBeLessThanOrEqual(l.y + 1);
    for (let i = 0; i < n; i++) {
      const b = await controls.nth(i).boundingBox();
      if (!b) continue;
      const apart = b.x + b.width <= l.x || l.x + l.width <= b.x || b.y + b.height <= l.y || l.y + l.height <= b.y;
      expect(apart, `control ${i} of the last row overlaps the launcher`).toBe(true);
    }
  });

  test('opens a full-screen sheet; axe is clean; close returns to the page', async ({ app, api, page }) => {
    await stubAssistant(page, api);
    await app.goto(`/items/${ID.bag7590}`);
    await page.getByRole('button', { name: 'פתח את העוזר' }).click();
    const sheet = page.getByRole('dialog', { name: 'העוזר' });
    await expect(sheet).toBeVisible();
    const vp = page.viewportSize()!;
    const box = (await sheet.boundingBox())!;
    expect([box.x, box.y, Math.round(box.width), Math.round(box.height)]).toEqual([0, 0, vp.width, vp.height]);

    await sheet.getByRole('textbox', { name: 'הודעה לעוזר' }).fill('הורד 2 קרטונים');
    await sheet.getByRole('button', { name: 'שלח' }).click();
    await expect(sheet.getByRole('group', { name: /התאמת מלאי/ })).toBeVisible();
    await page.waitForTimeout(400);
    await page.screenshot({ path: 'test-results/assistant-mobile-card.png' });

    const axe = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).exclude('[data-sonner-toaster]').analyze();
    expect(axe.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical')).toEqual([]);

    await sheet.getByRole('button', { name: 'סגור' }).click();
    await expect(sheet).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'פתח את העוזר' })).toBeVisible();
  });
});
