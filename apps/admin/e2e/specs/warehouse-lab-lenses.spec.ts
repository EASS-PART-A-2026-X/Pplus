import { expect, test } from '../fixtures';

// Drives the 3D map, which GPU-less CI runners draw on the CPU: these tests get three times the timeout.
test.slow();

// Labs are hidden behind a flag (WH-2); these specs exercise them.
test.use({ labs: true });

/*
 * Lab "lenses": number keys 1–6 switch the colour lens. Other labs are switched off so this spec
 * only sees its own feature.
 */
const LAB_NAME = 'עדשות צבע (1–6)';

test.describe('warehouse lab: lenses', () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => {
      const ids = ['xray', 'placement', 'plan', 'multiselect', 'minimap', 'copy', 'radial', 'route', 'live'];
      if (!sessionStorage.getItem('lenses-spec-init')) {
        localStorage.setItem('pplus.warehouse.labs.v1', JSON.stringify(Object.fromEntries(ids.map((i) => [i, false]))));
        sessionStorage.setItem('lenses-spec-init', '1');
      }
    });
  });

  test('keys 4–6 pick the lens, the legend follows, heat loads moves, and switching off restores the colour control', async ({ api, app, page }, info) => {
    await app.goto('/warehouse');
    await expect(page.locator('canvas.wh-canvas')).toBeVisible();
    // One active lens on the map; the six are its dropdown (WH-1).
    const lens = (name: string) => page.getByRole('button', { name: `עדשה: ${name}` });
    await expect(lens('מוצר')).toBeVisible();
    await lens('מוצר').click();
    await expect(page.getByRole('menuitemradio')).toHaveCount(6);
    await expect(page.getByRole('menuitemradio', { name: /מוצר/ })).toHaveAttribute('aria-checked', 'true');
    await page.keyboard.press('Escape');
    await expect(page.getByRole('button', { name: /^צביעה:/ })).toHaveCount(0);
    expect(api.callsTo('GET', /\/moves$/)).toHaveLength(0); // fetched only when a lens needs it

    const stage = page.locator('.wh-stage');
    const legend = page.getByRole('note', { name: 'מקרא העדשה' });
    await stage.focus();

    await page.keyboard.press('4');
    await expect(lens('מלאי נמוך')).toBeVisible();
    await expect(legend).toContainText('מתחת לנקודת הזמנה');

    await page.keyboard.press('5');
    await expect(lens('תדירות ליקוט')).toBeVisible();
    await expect(legend).toContainText('ליקוטים ב־30 יום');
    await expect(legend).toContainText('לא נשלח');
    expect(api.callsTo('GET', /\/moves$/).length).toBeGreaterThan(0);
    await page.screenshot({ path: info.outputPath('heat.png') });

    await page.keyboard.press('6');
    await expect(lens('מלאי עומד')).toBeVisible();
    await expect(legend).toContainText('ללא תנועה 60 יום');

    // 1–3 are the built-in modes: the built-in legend comes back.
    await page.keyboard.press('3');
    await expect(lens('מילוי')).toBeVisible();
    await expect(legend).toHaveCount(0);
    await expect(stage).toContainText('מתחת לנקודת הזמנה');

    // The dropdown works as well as keys.
    await lens('מילוי').click();
    await page.getByRole('menuitemradio', { name: /מלאי נמוך/ }).click();
    await expect(lens('מלאי נמוך')).toBeVisible();
    await expect(legend).toBeVisible();

    await page.getByRole('button', { name: /ניסיוני/ }).click();
    await page.getByRole('switch', { name: LAB_NAME }).click();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('button', { name: /^עדשה:/ })).toHaveCount(0);
    const builtIn = page.getByRole('button', { name: 'צביעה: מילוי' });
    await expect(builtIn).toBeVisible();
    await builtIn.click();
    await expect(page.getByRole('menuitemradio')).toHaveCount(3);
    await page.keyboard.press('Escape');
    await expect(legend).toHaveCount(0);
  });
});
