import { ID, expect, test } from '../fixtures';

// Drives the 3D map, which GPU-less CI runners draw on the CPU: these tests get three times the timeout.
test.slow();

/*
 * How a product looks on the warehouse map (colour, packaging), kept on this device.
 * Seed (mock/db.ts) with no saved plan: A-01-1-01/02 hold BAG-50x60 (display unit roll → default
 * "wrapped"), A-01-1-03 holds BAG-75x90 (carton).
 */
test.describe('warehouse map: product looks', () => {
  const panel = (page: import('@playwright/test').Page) => page.getByRole('complementary', { name: 'פרטים' });

  const openSlot = async (page: import('@playwright/test').Page) => {
    await panel(page).getByRole('button', { name: 'A-01', exact: true }).click();
    await panel(page).getByRole('button', { name: 'תא A-01-1-01: ≈ 40' }).click();
    await expect(panel(page).getByRole('heading', { level: 2 })).toHaveText('A-01-1-01');
  };

  test('choose a colour and packaging, keep them after a reload, reset to the default', async ({ app, page }) => {
    await app.goto('/warehouse');
    await expect(page.locator('.wh-stage')).toContainText('כל משטח הוא תא; הגובה לפי הכמות שבו');
    await expect(page.locator('.wh-stage')).toContainText('שמור למוצר, אין במלאי');
    await openSlot(page);

    const look = panel(page).getByRole('region', { name: 'מראה במפה' });
    await expect(look).toBeVisible();
    const colours = look.getByRole('radiogroup', { name: 'צבע' });
    const packs = look.getByRole('radiogroup', { name: 'מה יש על המשטח' });
    // Rolls default to a shrink-wrapped bundle; no colour is chosen yet.
    await expect(packs.getByRole('radio', { name: 'ניילון עטוף (שק של שקים)' })).toHaveAttribute('aria-checked', 'true');
    await expect(colours.getByRole('radio', { checked: true })).toHaveCount(0);
    await expect(look.getByRole('button', { name: 'ברירת מחדל' })).toBeDisabled();

    await colours.getByRole('radio', { name: 'כחול פלדה' }).click();
    await packs.getByRole('radio', { name: 'שקים', exact: true }).click();
    await expect(colours.getByRole('radio', { name: 'כחול פלדה' })).toHaveAttribute('aria-checked', 'true');
    await expect(packs.getByRole('radio', { name: 'שקים', exact: true })).toHaveAttribute('aria-checked', 'true');
    // The legend lists the product with a colour of its own, as a swatch, beside the default carton shade.
    const legend = page.locator('.wh-stage .wh-float', { hasText: 'כל משטח הוא תא' });
    await expect(legend).toContainText('מוצר בלי צבע שנבחר');
    const swatch = legend.locator('span', { hasText: /BAG-50x60|שק/ }).first().locator('span[aria-hidden]').first();
    await expect(swatch).toHaveCSS('background-color', 'rgb(91, 127, 163)');
    expect(await page.evaluate(() => localStorage.getItem('pplus.warehouse.looks.v1'))).toBe(
      JSON.stringify({ [ID.bag5060]: { color: '#5B7FA3', pack: 'bag' } }),
    );

    await page.reload();
    await expect(app.heading()).toHaveText('מפת המחסן');
    await openSlot(page);
    await expect(colours.getByRole('radio', { name: 'כחול פלדה' })).toHaveAttribute('aria-checked', 'true');
    await expect(packs.getByRole('radio', { name: 'שקים', exact: true })).toHaveAttribute('aria-checked', 'true');

    // Keyboard: arrows move the packaging choice (RTL: left is the next option).
    await packs.getByRole('radio', { name: 'שקים', exact: true }).focus();
    await page.keyboard.press('ArrowLeft');
    await expect(packs.getByRole('radio', { name: 'ניילון עטוף (שק של שקים)' })).toHaveAttribute('aria-checked', 'true');
    await expect(packs.getByRole('radio', { name: 'ניילון עטוף (שק של שקים)' })).toBeFocused();

    await look.getByRole('button', { name: 'ברירת מחדל' }).click();
    await expect(colours.getByRole('radio', { checked: true })).toHaveCount(0);
    await expect(packs.getByRole('radio', { name: 'ניילון עטוף (שק של שקים)' })).toHaveAttribute('aria-checked', 'true');
    expect(await page.evaluate(() => localStorage.getItem('pplus.warehouse.looks.v1'))).toBeNull();
  });

  test('the editor is there in edit mode too, and a custom colour is accepted', async ({ app, page }) => {
    await app.goto('/warehouse');
    await page.getByRole('button', { name: 'ערוך פריסה' }).click();
    await openSlot(page);
    const look = panel(page).getByRole('region', { name: 'מראה במפה' });
    await look.getByLabel('צבע אחר').fill('#336699');
    await expect(look.getByRole('radiogroup', { name: 'צבע' }).getByRole('radio', { checked: true })).toHaveCount(0);
    expect(await page.evaluate(() => localStorage.getItem('pplus.warehouse.looks.v1'))).toContain('#336699');
  });

  test('a stored look that is malformed is ignored, not fatal', async ({ app, page }) => {
    await page.addInitScript(() => localStorage.setItem('pplus.warehouse.looks.v1', '{"item-bag-5060":{"color":"javascript:1","pack":"crate"}}'));
    await app.goto('/warehouse');
    await openSlot(page);
    const packs = panel(page).getByRole('radiogroup', { name: 'מה יש על המשטח' });
    await expect(packs.getByRole('radio', { name: 'ניילון עטוף (שק של שקים)' })).toHaveAttribute('aria-checked', 'true');
  });

  test('screenshot: sacks, a film-wrapped bundle and a reserved placeholder side by side', async ({ app, page }, info) => {
    await page.addInitScript(
      ([a, b]) => {
        localStorage.setItem(
          'pplus.warehouse.looks.v1',
          JSON.stringify({ [a!]: { pack: 'bag', color: '#E6E1D6' }, [b!]: { pack: 'wrapped', color: '#5B7FA3' } }),
        );
        // No ghosting of the racks in front, so the picture shows the slots themselves.
        localStorage.setItem('pplus.warehouse.labs.v1', JSON.stringify({ xray: false }));
        localStorage.setItem('pplus.warehouse.view.v1', '3d'); // the picture is a 3D orbit (the map opens from above)
      },
      [ID.bag5060, ID.bag7590],
    );
    await app.goto('/warehouse');
    // Keep A-01-1-04 for an item with no stock: it draws as a placeholder.
    await page.getByRole('button', { name: 'ערוך פריסה' }).click();
    await panel(page).getByRole('button', { name: 'A-01', exact: true }).click();
    await panel(page).getByRole('button', { name: /^תא A-01-1-04:/ }).click();
    await app.pickItem(panel(page).getByRole('button', { name: /מוצר לתא/ }), 'BAG-100', 'BAG-100x120-40');
    await page.getByRole('button', { name: 'שמור פריסה' }).click();
    await expect(app.toast('הפריסה נשמרה במכשיר הזה')).toBeVisible(); // labs (and the "plan" summary) are off: WH-2

    await panel(page).getByRole('button', { name: /^תא A-01-1-02:/ }).click();
    await page.waitForTimeout(1000); // camera flight
    // Orbit to look down the aisle at A-01's face, then come closer.
    const box = (await page.locator('canvas.wh-canvas').boundingBox())!;
    await page.mouse.move(box.x + 150, box.y + box.height * 0.7);
    await page.mouse.down();
    await page.mouse.move(box.x - 50, box.y + box.height * 0.7 - 30, { steps: 20 });
    await page.mouse.up();
    // Zoom steps are an editing tool now (WH-1); looking zooms with the wheel.
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    for (let i = 0; i < 4; i++) await page.mouse.wheel(0, -240);
    await page.waitForTimeout(900);
    await page.locator('.wh-stage').screenshot({ path: info.outputPath('warehouse-looks.png') });
  });
});
