import type { Locator, Page } from '@playwright/test';
import { defaultLayout } from '@/features/warehouse/template';
import { expect, test, type App } from '../fixtures';

// Drives the 3D map, which GPU-less CI runners draw on the CPU: these tests get three times the timeout.
test.slow();

/*
 * Build module "brush" (src/features/warehouse/build/brush.tsx): paint products into slots,
 * erase them, paint the suggested slots, and drag a product from the side list onto the map.
 * Seed (mock/db.ts): BAG-100x120-40 has no stock; the proposal leaves the floor block D-01
 * (3 bays, 1 level, in קבלה ומשלוח) empty. The painting rules are unit-tested in
 * e2e/unit/warehouse-brush.spec.ts; these tests drive the real pointer through WebGL picking.
 */

const panel = (page: Page) => page.getByRole('complementary', { name: 'פרטים' });

test.beforeEach(async ({ page }) => {
  // Labs that also listen to the pointer or the side panel would only add noise here.
  await page.addInitScript(() =>
    localStorage.setItem('pplus.warehouse.labs.v1', JSON.stringify({ plan: false, radial: false, multiselect: false })),
  );
});

function collectErrors(page: Page) {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  return errors;
}

/** Waits until a label stops moving (the camera flight has settled) and returns its centre. */
async function settledCentre(page: Page, label: Locator) {
  await expect(label).toBeVisible();
  let box = (await label.boundingBox())!;
  await expect
    .poll(async () => {
      const prev = box;
      await page.waitForTimeout(150);
      box = (await label.boundingBox())!;
      return Math.abs(box.x - prev.x) + Math.abs(box.y - prev.y);
    })
    .toBeLessThan(0.5);
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

/** Edit mode, top view, D-01 selected (the camera flies over it), brush armed with BAG-100x120-40. */
async function armOnD01(app: App, page: Page) {
  await app.goto('/warehouse');
  await expect(page.locator('canvas.wh-canvas')).toBeVisible();
  await page.getByRole('radio', { name: 'מבט־על' }).click();
  await page.getByRole('button', { name: 'ערוך פריסה' }).click();
  await page.getByRole('toolbar', { name: 'סרגל בנייה' }).getByRole('button', { name: /^מברשת מוצרים/ }).click();
  const chooser = page.getByRole('group', { name: 'בחירת מוצר למברשת' });
  await expect(chooser).toBeVisible();
  await app.pickItem(chooser.getByRole('button', { name: 'בחר מוצר למברשת' }), 'BAG-100', 'BAG-100x120-40');
  const brush = page.getByRole('group', { name: 'מברשת מוצרים' });
  await expect(brush).toContainText('מברשת: שקית אשפה 100×120');
  await panel(page).getByRole('button', { name: 'D-01', exact: true }).click();
  await expect(panel(page).getByRole('heading', { level: 2 })).toHaveText('D-01');
  return { brush, centre: await settledCentre(page, page.locator('.wh-rack', { hasText: 'D-01' })) };
}

/**
 * Press in the middle of the rack, drag to one end, then across to the other end, release. Steps of
 * 40 px: the brush paints every slot between two pointer events, and each event waits for the page,
 * which a GPU-less CI runner drawing the map on the CPU makes slow.
 */
async function sweep(page: Page, c: { x: number; y: number }, half = 200) {
  await page.mouse.move(c.x, c.y);
  await page.mouse.down();
  for (let dx = 0; dx >= -half; dx -= 40) await page.mouse.move(c.x + dx, c.y);
  for (let dx = -half; dx <= half; dx += 40) await page.mouse.move(c.x + dx, c.y);
  await page.mouse.up();
}

const slot = (page: Page, bay: string, state: string) => panel(page).getByRole('button', { name: `תא D-01-1-${bay}: ${state}` });
const RESERVED = 'שמור למוצר, אין במלאי';

test.describe('build: product brush', () => {
  test('hover previews the product; a stroke paints the rack; Ctrl+Z undoes the whole stroke', async ({ app, page }, info) => {
    const errors = collectErrors(page);
    const { centre } = await armOnD01(app, page);

    await page.mouse.move(centre.x, centre.y + 2);
    const tip = page.locator('.wh-brush-tip');
    await expect(tip).toContainText('D-01-1-02');
    await expect(tip).toContainText('שקית אשפה 100×120');
    await page.screenshot({ path: info.outputPath('brush-hover.png') });

    await sweep(page, centre);
    for (const bay of ['01', '02', '03']) await expect(slot(page, bay, RESERVED)).toBeVisible();

    // One undo step for the whole stroke.
    await page.locator('.wh-stage').focus();
    await page.keyboard.press('Control+z');
    for (const bay of ['01', '02', '03']) await expect(slot(page, bay, 'פנוי')).toBeVisible();
    await expect(page.getByRole('button', { name: 'בטל פעולה' })).toBeDisabled();
    expect(errors).toEqual([]);
  });

  test('an occupied slot previews in amber with what it replaces', async ({ app, page }) => {
    await app.goto('/warehouse');
    await page.getByRole('radio', { name: 'מבט־על' }).click();
    await page.getByRole('button', { name: 'ערוך פריסה' }).click();
    await page.getByRole('toolbar', { name: 'סרגל בנייה' }).getByRole('button', { name: /^מברשת מוצרים/ }).click();
    await app.pickItem(page.getByRole('button', { name: 'בחר מוצר למברשת' }), 'BAG-100', 'BAG-100x120-40');
    // A-01 holds the proposal's first items; its label sits over the middle of the rack.
    await panel(page).getByRole('button', { name: 'A-01', exact: true }).click();
    const c = await settledCentre(page, page.locator('.wh-rack', { hasText: 'A-01' }));
    await page.mouse.move(c.x + 15, c.y + 2); // off the gap between bays 3 and 4
    await expect(page.locator('.wh-brush-tip')).toContainText('יחליף את');
  });

  test('the eraser clears a stroke', async ({ app, page }) => {
    const { brush, centre } = await armOnD01(app, page);
    await sweep(page, centre);
    for (const bay of ['01', '02', '03']) await expect(slot(page, bay, RESERVED)).toBeVisible();

    await brush.getByRole('button', { name: 'מחק' }).click();
    await expect(page.getByRole('group', { name: 'מחק שיבוצים' })).toBeVisible();
    await sweep(page, centre);
    for (const bay of ['01', '02', '03']) await expect(slot(page, bay, 'פנוי')).toBeVisible();
  });

  test('suggested slots light up and paint in one step', async ({ app, page }, info) => {
    const { brush, centre } = await armOnD01(app, page);
    // Out of stock: still one slot to keep for it. The suggestion pulses on the map.
    const suggest = brush.getByRole('button', { name: 'שבץ במקומות המומלצים (1)' });
    await expect(suggest).toBeEnabled();
    await page.mouse.move(centre.x + 60, centre.y + 2); // a preview next to the suggestion
    await expect(page.locator('.wh-brush-tip')).toBeVisible();
    await page.waitForTimeout(400);
    await page.screenshot({ path: info.outputPath('brush-suggestions.png') });

    await suggest.click();
    await expect(app.toast('שובץ לתא אחד')).toBeVisible();
    await expect(brush).toContainText('משובץ בתא אחד');
    await expect(page.getByRole('button', { name: 'בטל פעולה' })).toBeEnabled();
    // BAG-100 moved in the last 30 days (a shipment), so its slot is the free one nearest the dock: D-01.
    await expect(slot(page, '01', RESERVED)).toBeVisible();
  });

  test('Escape puts the brush down', async ({ app, page }) => {
    await armOnD01(app, page);
    await page.locator('.wh-stage').focus();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('group', { name: 'מברשת מוצרים' })).toHaveCount(0);
  });
});

test.describe('build: products to place', () => {
  test.beforeEach(async ({ page }) => {
    // A saved plan with nothing assigned yet: every stocked product waits in the list.
    const sites = JSON.stringify({ active: 's1', sites: [{ id: 's1', name: 'מחסן ראשי', layout: defaultLayout() }] });
    await page.addInitScript((v) => {
      if (!localStorage.getItem('pplus.warehouse.sites.v1')) localStorage.setItem('pplus.warehouse.sites.v1', v);
    }, sites);
  });

  test('drag a product onto a slot: it fills the free bays next to it', async ({ app, page }, info) => {
    const errors = collectErrors(page);
    await app.goto('/warehouse');
    await page.getByRole('radio', { name: 'מבט־על' }).click();
    await page.getByRole('button', { name: 'ערוך פריסה' }).click();
    await panel(page).getByRole('tab', { name: 'שיבוץ' }).click();
    const card = panel(page).getByRole('region', { name: 'מוצרים לשיבוץ' });
    await expect(card).toBeVisible();
    const row = card.getByRole('listitem', { name: /שקית אשפה 50×60/ });
    await expect(row).toContainText('BAG-50x60-18');

    const c = await settledCentre(page, page.locator('.wh-rack', { hasText: 'D-01' }));
    const canvas = page.locator('canvas.wh-canvas');
    const cb = (await canvas.boundingBox())!;
    // 50 rolls, 40 per slot: two slots. Dropped on the middle bay, it takes the next one too.
    await row.dragTo(canvas, { targetPosition: { x: c.x - cb.x, y: c.y - cb.y + 2 } });
    await expect(app.toast('שובץ ל-2 תאים')).toBeVisible();
    await page.screenshot({ path: info.outputPath('brush-drop.png') });
    await expect(row).toHaveCount(0); // placed now

    await panel(page).getByRole('tab', { name: 'מדפים' }).click();
    await panel(page).getByRole('button', { name: 'D-01', exact: true }).click();
    await expect(slot(page, '01', 'פנוי')).toBeVisible();
    await expect(panel(page).getByRole('button', { name: /^תא D-01-1-0[23]: ≈ 40$/ })).toHaveCount(1);
    await expect(panel(page).getByRole('button', { name: /^תא D-01-1-0[23]: ≈ 10$/ })).toHaveCount(1);
    expect(errors).toEqual([]);
  });

  test('keyboard alternative: a row arms the brush; search finds any product; "הצג" marks it', async ({ app, page }) => {
    await app.goto('/warehouse');
    await page.getByRole('button', { name: 'ערוך פריסה' }).click();
    await panel(page).getByRole('tab', { name: 'שיבוץ' }).click();
    const card = panel(page).getByRole('region', { name: 'מוצרים לשיבוץ' });
    await card.getByRole('textbox', { name: 'חיפוש מוצר לשיבוץ' }).fill('BAG-100');
    const arm = card.getByRole('button', { name: 'מברשת: שקית אשפה 100×120 ס״מ, 40 מיקרון' });
    await arm.focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('group', { name: 'מברשת מוצרים' })).toContainText('מברשת: שקית אשפה 100×120');
    await card.getByRole('button', { name: 'הצג במפה: שקית אשפה 100×120 ס״מ, 40 מיקרון' }).click();
    await expect(page).toHaveURL(/item=/);
  });

  test('outside edit mode the module adds nothing', async ({ app, page }) => {
    await app.goto('/warehouse');
    await expect(page.locator('canvas.wh-canvas')).toBeVisible();
    await expect(page.getByRole('region', { name: 'מוצרים לשיבוץ' })).toHaveCount(0);
    await expect(page.getByRole('toolbar', { name: 'סרגל בנייה' })).toHaveCount(0);
  });
});
