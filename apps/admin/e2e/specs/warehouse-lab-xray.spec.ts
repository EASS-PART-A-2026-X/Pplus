import { expect, test } from '../fixtures';

// Drives the 3D map, which GPU-less CI runners draw on the CPU: these tests get three times the timeout.
test.slow();

// Labs are hidden behind a flag (WH-2); these specs exercise them.
test.use({ labs: true });

/*
 * Lab "xray": occluding racks fade, X ghosts everything, and a level slicer cuts the racks off.
 * Other labs are switched off so this spec only sees its own feature.
 */
const LAB_NAME = 'שקיפות וחיתוך קומות';

test.describe('warehouse lab: xray', () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => {
      const ids = ['lenses', 'placement', 'plan', 'multiselect', 'minimap', 'copy', 'radial', 'route', 'live'];
      if (!sessionStorage.getItem('xray-spec-init')) {
        localStorage.setItem('pplus.warehouse.labs.v1', JSON.stringify(Object.fromEntries(ids.map((i) => [i, false]))));
        sessionStorage.setItem('xray-spec-init', '1');
      }
    });
  });

  test('level slicer follows PageDown/PageUp, X toggles x-ray, and switching the lab off removes it', async ({ app, page }) => {
    await app.goto('/warehouse');
    await expect(page.locator('canvas.wh-canvas')).toBeVisible();
    const slicer = page.getByRole('radiogroup', { name: 'הצג עד קומה' });
    await expect(slicer).toBeVisible();
    const n = (await slicer.getByRole('radio').count()) - 1;
    expect(n).toBeGreaterThan(0);
    const all = slicer.getByRole('radio', { name: 'כל הקומות' });
    await expect(all).toHaveAttribute('aria-checked', 'true');

    const stage = page.locator('.wh-stage');
    await stage.focus();
    await page.keyboard.press('PageDown');
    await expect(slicer.getByRole('radio', { name: `עד קומה ${n}` })).toHaveAttribute('aria-checked', 'true');
    if (n > 1) {
      await page.keyboard.press('PageDown');
      await expect(slicer.getByRole('radio', { name: `עד קומה ${n - 1}` })).toHaveAttribute('aria-checked', 'true');
      await page.keyboard.press('PageUp');
      await expect(slicer.getByRole('radio', { name: `עד קומה ${n}` })).toHaveAttribute('aria-checked', 'true');
    }
    await page.keyboard.press('PageUp');
    await expect(all).toHaveAttribute('aria-checked', 'true');

    // Clicking a level works too.
    await slicer.getByRole('radio', { name: 'עד קומה 1' }).click();
    await expect(slicer.getByRole('radio', { name: 'עד קומה 1' })).toHaveAttribute('aria-checked', 'true');

    const chip = page.getByRole('button', { name: /שקוף הכל/ });
    await expect(chip).toHaveAttribute('aria-pressed', 'false');
    await stage.focus();
    await page.keyboard.press('x');
    await expect(chip).toHaveAttribute('aria-pressed', 'true');
    await page.keyboard.press('x');
    await expect(chip).toHaveAttribute('aria-pressed', 'false');

    await page.getByRole('button', { name: /ניסיוני/ }).click();
    await page.getByRole('switch', { name: LAB_NAME }).click();
    await page.keyboard.press('Escape');
    await expect(slicer).toHaveCount(0);
    await expect(chip).toHaveCount(0);
    await expect(page.locator('canvas.wh-canvas')).toBeVisible();
  });

  test('with a rack selected, x-ray and slicing keep the map working', async ({ app, page }, info) => {
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await app.goto('/warehouse');
    const panel = page.getByRole('complementary', { name: 'פרטים' });
    await panel.getByRole('button', { name: 'A-01', exact: true }).click();
    await expect(panel.getByRole('heading', { level: 2 })).toHaveText('A-01');
    await page.locator('.wh-stage').focus();
    await page.keyboard.press('x');
    await page.keyboard.press('PageDown');
    await expect(page.getByRole('button', { name: /שקוף הכל/ })).toHaveAttribute('aria-pressed', 'true');
    await panel.getByRole('button', { name: 'תא A-01-1-01: ≈ 40' }).click();
    await expect(panel.getByRole('heading', { level: 2 })).toHaveText('A-01-1-01');
    await page.waitForTimeout(300); // a few frames of fading
    await page.screenshot({ path: info.outputPath('xray.png') });
    expect(errors).toEqual([]);
  });
});
