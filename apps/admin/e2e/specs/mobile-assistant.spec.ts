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

  const apart = (a: { x: number; y: number; width: number; height: number }, b: typeof a) =>
    a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y;

  test('on a page with its own FAB the launcher stacks above it, not on it', async ({ app, page }) => {
    await app.goto(`/items/${ID.bag7590}`);
    const fab = page.locator('[data-page-fab]');
    await expect(fab).toBeVisible();
    const launcher = page.getByRole('button', { name: 'פתח את העוזר' });
    await expect(launcher).toBeVisible();
    const [f, l] = [(await fab.boundingBox())!, (await launcher.boundingBox())!];
    expect(apart(f, l)).toBe(true);
    expect(l.y + l.height).toBeLessThanOrEqual(f.y);
  });

  test('with rows selected the launcher clears the selection bar', async ({ app, page }) => {
    await app.goto('/items');
    await page.getByRole('checkbox', { name: 'בחר שקית אשפה 75×90 ס״מ' }).check();
    await page.getByRole('checkbox', { name: 'בחר שקית אשפה 50×60 ס״מ' }).check();
    const bar = page.getByRole('toolbar', { name: 'פעולות על הבחירה' });
    await expect(bar).toBeVisible();
    await page.waitForTimeout(400);
    const launcher = page.getByRole('button', { name: 'פתח את העוזר' });
    const [b, l] = [(await bar.boundingBox())!, (await launcher.boundingBox())!];
    expect(apart(b, l)).toBe(true);
  });

  // No page shows a FAB and a selection bar together today; a stand-in bar (same position and --bulk-bar-h contract
  // as data-table's) proves the combined rule, for a tall bar (it wraps on a phone) and a short one.
  for (const h of [148, 40]) {
    test(`with a page FAB and a ${h}px selection bar the launcher clears both`, async ({ app, page }) => {
      await app.goto(`/items/${ID.bag7590}`);
      const fab = page.locator('[data-page-fab]');
      await expect(fab).toBeVisible();
      await page.evaluate((barH) => {
        document.documentElement.style.setProperty('--bulk-bar-h', `${barH}px`);
        const bar = document.createElement('div');
        bar.setAttribute('data-bulk-bar', '');
        bar.style.cssText = `position:fixed;inset-inline:16px;bottom:calc(68px + env(safe-area-inset-bottom) + 12px);height:${barH}px;z-index:20;background:#ddd`;
        document.body.append(bar);
      }, h);
      const bar = page.locator('[data-bulk-bar]');
      const launcher = page.getByRole('button', { name: 'פתח את העוזר' });
      await expect(launcher).toBeVisible();
      await page.waitForTimeout(300);
      const [f, b, l] = [(await fab.boundingBox())!, (await bar.boundingBox())!, (await launcher.boundingBox())!];
      expect(apart(f, l)).toBe(true);
      expect(apart(b, l)).toBe(true);
      expect(l.y + l.height).toBeLessThanOrEqual(Math.min(f.y, b.y));
    });
  }

  test('the sheet is modal: Tab stays inside it, the page is inert, and closing returns focus to the launcher', async ({ app, api, page }) => {
    await stubAssistant(page, api);
    await app.goto('/today');
    const launcher = page.getByRole('button', { name: 'פתח את העוזר' });
    await launcher.focus();
    await page.keyboard.press('Enter');
    const sheet = page.getByRole('dialog', { name: 'העוזר' });
    await expect(sheet).toBeVisible();
    await expect(launcher).toHaveAttribute('aria-expanded', 'true');
    const inside = () => page.evaluate(() => !!document.activeElement?.closest('[role=dialog][aria-label="העוזר"]'));
    for (let i = 0; i < 12; i++) {
      await page.keyboard.press('Shift+Tab');
      expect(await inside()).toBe(true);
    }
    for (let i = 0; i < 12; i++) {
      await page.keyboard.press('Tab');
      expect(await inside()).toBe(true);
    }
    expect(await page.evaluate(() => document.querySelector('main')!.closest('[inert]') !== null)).toBe(true);
    await page.keyboard.press('Escape');
    await expect(sheet).toHaveCount(0);
    await expect(launcher).toBeFocused();
  });
});
