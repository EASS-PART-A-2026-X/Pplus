import AxeBuilder from '@axe-core/playwright';
import type { Locator, Page } from '@playwright/test';
import { expect, test } from '../fixtures';

// Drives the 3D map, which GPU-less CI runners draw on the CPU: these tests get three times the timeout.
test.slow();

/*
 * The warehouse map's map-app layout in the other modes: a phone turned to landscape, a touch tablet
 * (both orientations), and building on a phone. Runs on the touch (Pixel 7) project, so the browser
 * reports a coarse pointer and the layout picks itself from the viewport alone.
 */
const SIZES = [
  { name: 'phone landscape 667×375', width: 667, height: 375, mapShare: 0.55 },
  { name: 'phone landscape 844×390', width: 844, height: 390, mapShare: 0.6 },
  { name: 'tablet portrait 820×1180', width: 820, height: 1180, mapShare: 0.8 },
  { name: 'tablet landscape 1180×820', width: 1180, height: 820, mapShare: 0.7 },
];

async function open(page: Page, app: { goto: (p: string) => Promise<void> }, size: { width: number; height: number }) {
  const errors: string[] = [];
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  page.on('pageerror', (e) => errors.push(e.message));
  await page.setViewportSize(size);
  await app.goto('/warehouse');
  await expect(page.locator('.wh-full.is-phone')).toBeVisible();
  await expect(page.locator('.wh-rack', { hasText: 'A-04' })).toBeVisible();
  await page.waitForTimeout(400);
  return errors;
}

/** A real touch tap on the middle of an element (the map's labels let it through to the rack). */
async function tap(page: Page, l: Locator) {
  const b = (await l.boundingBox())!;
  const cdp = await page.context().newCDPSession(page);
  const p = { x: b.x + b.width / 2, y: b.y + b.height / 2 };
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ ...p, id: 0 }] });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
}

/** The share of the screen where the map itself is topmost (sampled every 6 px). */
async function mapShare(page: Page) {
  return page.evaluate(() => {
    const off = document.createElement('style');
    off.textContent = '.wh-chip::after { display: none }';
    document.head.append(off);
    let on = 0;
    let n = 0;
    for (let y = 3; y < innerHeight; y += 6)
      for (let x = 3; x < innerWidth; x += 6) {
        n++;
        if (document.elementFromPoint(x, y)?.classList.contains('wh-canvas')) on++;
      }
    off.remove();
    return on / n;
  });
}

for (const size of SIZES) {
  test.describe(size.name, () => {
    test('the map fills the window; bar and sheet keep to their own columns; targets are finger-sized', async ({ app, page }, info) => {
      const errors = await open(page, app, size);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(size.width);
      const stage = (await page.locator('.wh-full').boundingBox())!;
      expect(stage.width).toBe(size.width);
      expect(stage.height).toBe(size.height);

      const share = await mapShare(page);
      info.annotations.push({ type: 'map share', description: `${(share * 100).toFixed(1)}%` });
      expect(share).toBeGreaterThanOrEqual(size.mapShare);

      // Wide windows: the bar and the sheet are columns, not strips across the whole floor.
      const bar = (await page.locator('.wh-m-top').boundingBox())!;
      const sheet = (await page.getByRole('complementary', { name: 'פרטים' }).boundingBox())!;
      expect(bar.width).toBeLessThanOrEqual(521);
      expect(sheet.width).toBeLessThanOrEqual(441);
      expect(bar.x + bar.width).toBeLessThanOrEqual(size.width);
      expect(sheet.x).toBeGreaterThanOrEqual(0);

      for (const name of ['תפריט המפה', 'הסתר את הפקדים', 'הצג את כל המחסן', 'בחירה מרובה', 'פתח את לוח הפרטים']) {
        const b = (await page.getByRole('button', { name, exact: true }).boundingBox())!;
        expect(b.width, name).toBeGreaterThanOrEqual(44);
        expect(b.height, name).toBeGreaterThanOrEqual(44);
        expect(b.x + b.width, name).toBeLessThanOrEqual(size.width);
        expect(b.y + b.height, name).toBeLessThanOrEqual(size.height + 1); // the sheet's peek rounds up
      }
      await page.screenshot({ path: info.outputPath(`peek.png`) });
      expect(errors).toEqual([]);
    });

    test('a tap on a rack opens the sheet, which stays inside the window, and the menu still opens', async ({ app, page }, info) => {
      await open(page, app, size);
      await tap(page, page.locator('.wh-rack', { hasText: 'B-03' }));
      const sheet = page.getByRole('complementary', { name: 'פרטים' });
      await expect(sheet.getByRole('heading', { level: 2 }).first()).toHaveText(/B-03/);
      await page.waitForTimeout(450);
      const box = (await sheet.boundingBox())!;
      expect(box.y).toBeGreaterThanOrEqual(0);
      expect(box.y).toBeLessThan(size.height);
      await expect.poll(async () => Math.abs((await sheet.boundingBox())!.y - size.height / 2)).toBeLessThan(3); // half way
      await page.screenshot({ path: info.outputPath(`half.png`) });

      await page.getByRole('button', { name: 'תפריט המפה' }).click();
      const menu = page.locator('#wh-m-menu');
      await expect(menu).toBeVisible();
      const m = (await menu.boundingBox())!;
      expect(m.y + m.height).toBeLessThanOrEqual(size.height);
      await expect(menu.getByRole('button', { name: 'ערוך פריסה' })).toBeVisible();
      await page.screenshot({ path: info.outputPath(`menu.png`) });
    });

    test('no serious accessibility violations', async ({ app, page }) => {
      await open(page, app, size);
      const res = await new AxeBuilder({ page })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
        .exclude('canvas.wh-canvas')
        .analyze();
      expect(res.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical')).toEqual([]);
    });
  });
}

test.describe('building on a phone', () => {
  const size = { width: 390, height: 844 };
  const sheet = (page: Page) => page.getByRole('complementary', { name: 'פרטים' });

  test('edit from the menu: strip with save, undo, redo and leave; grow a rack; save; it survives a reload', async ({ app, page }, info) => {
    const errors = await open(page, app, size);
    await page.getByRole('button', { name: 'תפריט המפה' }).click();
    await page.locator('#wh-m-menu').getByRole('button', { name: 'ערוך פריסה' }).click();

    // The four things used all the time are chips under the bar; the build tools stay in the menu.
    const strip = page.getByRole('group', { name: 'עריכת הפריסה' });
    await expect(strip).toBeVisible();
    for (const name of ['שמור פריסה', 'בטל פעולה', 'בצע שוב', 'צא בלי לשמור']) {
      const chip = strip.getByRole('button', { name, exact: true });
      await expect(chip).toBeVisible();
      if (!(await chip.isEnabled())) continue; // a disabled button takes no taps; its size is checked below
      // Just above and below the chip a tap still reaches it; otherwise this names what it lands on.
      const reach = await chip.evaluate((el) => {
        const b = el.getBoundingClientRect();
        const x = b.left + b.width / 2;
        return [b.top - 5.5, b.bottom + 5.5].map((y) => {
          const hit = document.elementFromPoint(x, y);
          return hit?.closest('button') === el ? 'chip' : `${hit?.tagName ?? 'nothing'}.${hit?.className ?? ''} at y=${y} (chip ${b.top}–${b.bottom})`;
        });
      });
      expect(reach, name).toEqual(['chip', 'chip']);
    }
    await expect(strip.getByRole('button', { name: 'בטל פעולה' })).toBeDisabled();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(size.width);

    await page.getByRole('button', { name: 'פתח את לוח הפרטים' }).click();
    const panel = sheet(page);
    await panel.getByRole('button', { name: 'D-01', exact: true }).click();
    await panel.getByRole('button', { name: 'עוד תאים לרוחב' }).click();
    await expect(strip.getByRole('button', { name: 'בטל פעולה' })).toBeEnabled();
    await expect(panel.getByRole('button', { name: /תא D-01-1-04/ })).toBeVisible();
    await page.screenshot({ path: info.outputPath('phone-edit.png') });

    // Undo and redo from the chips.
    await strip.getByRole('button', { name: 'בטל פעולה' }).click();
    await expect(panel.getByRole('button', { name: /תא D-01-1-04/ })).toHaveCount(0);
    await strip.getByRole('button', { name: 'בצע שוב' }).click();
    await expect(panel.getByRole('button', { name: /תא D-01-1-04/ })).toBeVisible();

    await strip.getByRole('button', { name: 'שמור פריסה' }).click();
    await expect(app.toast('הפריסה נשמרה במכשיר הזה')).toBeVisible();
    await expect(strip).toHaveCount(0);

    await page.reload();
    await expect(page.locator('.wh-full.is-phone')).toBeVisible();
    await page.getByRole('button', { name: 'פתח את לוח הפרטים' }).click();
    await sheet(page).getByRole('button', { name: 'D-01', exact: true }).click();
    await expect(sheet(page).getByRole('button', { name: /תא D-01-1-04/ })).toBeVisible();
    expect(errors).toEqual([]);
  });

  test('leaving without saving asks first when something changed, and drops the edit', async ({ app, page }) => {
    await open(page, app, size);
    await page.getByRole('button', { name: 'תפריט המפה' }).click();
    await page.locator('#wh-m-menu').getByRole('button', { name: 'ערוך פריסה' }).click();
    await page.getByRole('button', { name: 'פתח את לוח הפרטים' }).click();
    await sheet(page).getByRole('button', { name: 'D-01', exact: true }).click();
    await sheet(page).getByRole('button', { name: 'עוד תאים לרוחב' }).click();
    const strip = page.getByRole('group', { name: 'עריכת הפריסה' });
    await strip.getByRole('button', { name: 'צא בלי לשמור' }).click();
    await app.dialog('לצאת בלי לשמור?').getByRole('button', { name: 'צא בלי לשמור' }).click();
    await expect(strip).toHaveCount(0);
    const opener = page.getByRole('button', { name: 'פתח את לוח הפרטים' });
    if (await opener.isVisible()) await opener.click();
    await sheet(page).getByRole('button', { name: 'D-01', exact: true }).click();
    await expect(sheet(page).getByRole('button', { name: /תא D-01-1-04/ })).toHaveCount(0);
  });

  test('the edit chips pass axe in light and dark', async ({ app, page }) => {
    await open(page, app, size);
    await page.getByRole('button', { name: 'תפריט המפה' }).click();
    await page.locator('#wh-m-menu').getByRole('button', { name: 'ערוך פריסה' }).click();
    await page.getByRole('button', { name: 'תפריט המפה' }).click(); // close the menu
    for (const scheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme: scheme });
      await page.waitForTimeout(500); // colours fade; axe must not sample mid-way
      const res = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa']).exclude('canvas.wh-canvas').analyze();
      expect(res.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical'), scheme).toEqual([]);
    }
  });
});
