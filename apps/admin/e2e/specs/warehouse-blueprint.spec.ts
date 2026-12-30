import type { Page } from '@playwright/test';
import { expect, test } from '../fixtures';

// Drives the 3D map, which GPU-less CI runners draw on the CPU: these tests get three times the timeout.
test.slow();

/*
 * Build module "blueprint": editing the building directly on the map. From above (מבט־על) the
 * floor maps to the screen by one scale and offset, read off the wall grips the module draws at
 * known floor points (east wall middle, front wall middle, their corner). Template: 48 × 30 m;
 * zone קבלה ומשלוח is x 1.5–24.5, z 20–28 (rack D-01 stands at x 16.5–20.5, z ~24); the strip
 * x 24.5–26.5 between the zones is bare floor; docks at x 5, 10.5, 16.
 * `ready()` focuses the stage and waits for the camera to settle before reading screen positions,
 * and is called again after clicking anything that may move the camera.
 * The geometry rules are unit-tested in e2e/unit/warehouse-blueprint.spec.ts.
 */
const panel = (page: Page) => page.getByRole('complementary', { name: 'פרטים' });
/** The zones tab of the edit inspector (opened by setUp); the floor and docks have tabs of their own. */
const editor = (page: Page) => panel(page).getByRole('region', { name: 'אזורים' });
const tab = (page: Page, name: string) => panel(page).getByRole('tab', { name }).click();
const toolStatus = (page: Page) => page.getByRole('status').filter({ hasText: 'כלי ציור אזור' });
const SHOTS = process.env.BLUEPRINT_SHOTS;

type Px = { x: number; y: number };

function collectErrors(page: Page) {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  return errors;
}

async function centre(page: Page, selector: string): Promise<Px> {
  const b = (await page.locator(selector).boundingBox())!;
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
}

/** Scrolls the stage into view, waits for the camera to settle; returns floor (x, z) → page pixels. */
async function ready(page: Page, W = 48, D = 30) {
  await page.locator('.wh-stage').focus();
  const sel = '.wh-bp-wall[data-wall="se"]';
  await expect(page.locator(sel)).toBeVisible();
  let prev = await centre(page, sel);
  await expect
    .poll(async () => {
      await page.waitForTimeout(120);
      const now = await centre(page, sel);
      const moved = Math.abs(now.x - prev.x) + Math.abs(now.y - prev.y);
      prev = now;
      return moved;
    })
    .toBeLessThan(0.3);
  const e = await centre(page, '.wh-bp-wall[data-wall="e"]'); // (W, D/2)
  const se = await centre(page, sel); // (W, D)
  const s = await centre(page, '.wh-bp-wall[data-wall="s"]'); // (W/2, D)
  const kz = (se.y - e.y) / (D / 2);
  const kx = (se.x - s.x) / (W / 2);
  return (x: number, z: number): Px => ({ x: s.x + (x - W / 2) * kx, y: e.y + (z - D / 2) * kz });
}

async function setUp(page: Page, app: { goto: (p: string) => Promise<void> }) {
  await page.addInitScript(() =>
    localStorage.setItem('pplus.warehouse.labs.v1', JSON.stringify({ plan: false, radial: false, multiselect: false })),
  );
  await app.goto('/warehouse');
  await page.getByRole('radio', { name: 'מבט־על' }).click();
  await page.getByRole('button', { name: 'ערוך פריסה' }).click();
  await tab(page, 'אזורים');
  return ready(page);
}

async function drag(page: Page, from: Px, to: Px, shot?: string) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  const steps = 12;
  for (let i = 1; i <= steps; i++) await page.mouse.move(from.x + ((to.x - from.x) * i) / steps, from.y + ((to.y - from.y) * i) / steps);
  if (shot && SHOTS) await page.locator('.wh-stage').screenshot({ path: `${SHOTS}/${shot}.png` });
  await page.mouse.up();
}

test.describe('warehouse blueprint: edit the building on the map', () => {
  test('draw a new zone with the zone tool; rename it on the map; Delete removes it', async ({ app, page }) => {
    const errors = collectErrors(page);
    await setUp(page, app);
    const tool = page.getByRole('toolbar', { name: 'סרגל בנייה' }).getByRole('button', { name: /^צייר אזור/ });

    await tool.click();
    await expect(toolStatus(page)).toHaveCount(1);
    await page.locator('.wh-stage').press('Escape');
    await expect(toolStatus(page)).toHaveCount(0);

    await tool.click();
    const at = await ready(page);
    await page.mouse.move(at(25.5, 10).x, at(25.5, 10).y);
    await expect(page.locator('.wh-bp-cursor')).toBeVisible();
    await drag(page, at(24.6, 2.1), at(26.4, 8.4), 'blueprint-draw');
    const row = editor(page).getByRole('listitem', { name: 'אזור אזור E' });
    await expect(row).toBeVisible();
    await expect(row.getByLabel('רוחב')).toHaveValue('2');
    await expect(row.getByLabel('עומק')).toHaveValue('6.5');
    await expect(row.getByLabel('משמאל')).toHaveValue('24.5');
    await expect(row.getByLabel('מהקיר האחורי')).toHaveValue('2');
    // The new zone is selected (handles + chip on the map) and the tool is back to select.
    await expect(page.locator('.wh-bp-handle')).toHaveCount(8);
    const chip = page.getByRole('group', { name: 'האזור הנבחר' });
    await expect(chip.getByLabel('שם האזור הנבחר')).toHaveValue('אזור E');
    await expect(toolStatus(page)).toHaveCount(0);
    if (SHOTS) await page.locator('.wh-stage').screenshot({ path: `${SHOTS}/blueprint-selected.png` });

    // Rename in place, then Delete removes it.
    const name = chip.getByLabel('שם האזור הנבחר');
    await name.fill('מעבר');
    await name.press('Enter');
    await expect(editor(page).getByRole('listitem', { name: 'אזור מעבר' })).toBeVisible();
    await page.locator('.wh-stage').focus();
    await page.keyboard.press('Delete');
    await expect(editor(page).getByRole('listitem', { name: 'אזור מעבר' })).toHaveCount(0);
    await expect(page.locator('.wh-bp-handle')).toHaveCount(0);
    expect(errors).toEqual([]);
  });

  test('a zone drawn over another is refused with the reason', async ({ app, page }) => {
    await setUp(page, app);
    await page.getByRole('toolbar', { name: 'סרגל בנייה' }).getByRole('button', { name: /^צייר אזור/ }).click();
    const at = await ready(page);
    await drag(page, at(18, 2), at(22, 6), 'blueprint-draw-bad');
    await expect(app.toast('חופף')).toBeVisible();
    await expect(editor(page).getByRole('listitem', { name: 'אזור אזור E' })).toHaveCount(0);
  });

  test('select a zone, drag its corner handle; Ctrl+Z undoes; arrows nudge', async ({ app, page }) => {
    const errors = collectErrors(page);
    const at = await setUp(page, app);
    const row = editor(page).getByRole('listitem', { name: 'אזור קבלה ומשלוח' });
    await expect(row.getByLabel('רוחב')).toHaveValue('23');

    // A click on bare floor inside the zone selects it.
    const spot = at(6, 24);
    await page.mouse.click(spot.x, spot.y);
    await expect(page.locator('.wh-bp-handle')).toHaveCount(8);
    await expect(page.getByLabel('שם האזור הנבחר')).toHaveValue('קבלה ומשלוח');

    // Corner handle (south-east, at 24.5, 28) two metres to the left.
    const handle = await centre(page, '.wh-bp-handle[data-handle="se"]');
    await drag(page, handle, { x: at(22.5, 28).x, y: handle.y }, 'blueprint-resize');
    await expect(row.getByLabel('רוחב')).toHaveValue('21');
    await expect(page.locator('.wh-measure')).toHaveCount(0); // cleared on release

    await page.locator('.wh-stage').focus();
    await page.keyboard.press('Control+z');
    await expect(row.getByLabel('רוחב')).toHaveValue('23');

    await page.keyboard.press('ArrowUp');
    await expect(row.getByLabel('מהקיר האחורי')).toHaveValue('19.5');
    if (SHOTS) {
      // The same selection in 3D (handles and chip stay on the zone).
      await page.getByRole('radio', { name: 'תלת־ממד' }).click();
      await page.waitForTimeout(1200);
      await page.locator('.wh-stage').screenshot({ path: `${SHOTS}/blueprint-3d.png` });
      await page.getByRole('radio', { name: 'מבט־על' }).click();
      await page.locator('.wh-stage').focus();
    }
    await page.keyboard.press('Escape');
    await expect(page.locator('.wh-bp-handle')).toHaveCount(0);
    expect(errors).toEqual([]);
  });

  test('drag inside the selected zone to move it', async ({ app, page }) => {
    const at = await setUp(page, app);
    const row = editor(page).getByRole('listitem', { name: 'אזור קבלה ומשלוח' });
    await page.mouse.click(at(6, 24).x, at(6, 24).y);
    await expect(page.locator('.wh-bp-handle')).toHaveCount(8);
    await drag(page, at(6, 24), at(6, 21.5), 'blueprint-move'); // 2.5 m towards the back: touches, not overlaps, שקיות ושקים (ends at z 17.5)
    await expect(row.getByLabel('מהקיר האחורי')).toHaveValue('17.5');
  });

  test('drag the east wall to widen the floor; a refused drag snaps back with the reason', async ({ app, page }) => {
    const errors = collectErrors(page);
    const at = await setUp(page, app);
    await tab(page, 'מבנה');
    const width = panel(page).getByRole('region', { name: 'מבנה המחסן' }).getByLabel('רוחב (מ׳)');
    await expect(width).toHaveValue('48');

    const grip = await centre(page, '.wh-bp-wall[data-wall="e"]');
    await drag(page, grip, { x: at(52, 15).x, y: grip.y }, 'blueprint-wall');
    await expect(width).toHaveValue('52');

    await page.locator('.wh-stage').focus();
    await page.keyboard.press('Control+z');
    await expect(width).toHaveValue('48');

    // Pulling the wall through rack B-01 (x up to ~41.9) is refused.
    const at2 = await ready(page);
    const grip2 = await centre(page, '.wh-bp-wall[data-wall="e"]');
    await drag(page, grip2, { x: at2(36, 15).x, y: grip2.y }, 'blueprint-wall-bad');
    await expect(app.toast('מחוץ לקירות')).toBeVisible();
    await expect(width).toHaveValue('48');
    expect(errors).toEqual([]);
  });

  test('slide a dock along the front wall', async ({ app, page }) => {
    const errors = collectErrors(page);
    const at = await setUp(page, app);
    await tab(page, 'רמפות');
    const dockX = panel(page).getByRole('region', { name: 'רמפות' }).getByLabel('מטרים משמאל').first(); // רמפה 1 at x 5
    await expect(dockX).toHaveValue('5');
    const grip = await centre(page, '.wh-bp-dock[data-dock="d1"]');
    await drag(page, grip, { x: grip.x + (at(2, 0).x - at(5, 0).x), y: grip.y }, 'blueprint-dock');
    await expect(dockX).toHaveValue('2');
    expect(errors).toEqual([]);
  });

  test('dragging a rack shows red-line distances, cleared on release', async ({ app, page }) => {
    const errors = collectErrors(page);
    await setUp(page, app);
    // From above, a rack's label sits over the middle of the rack.
    const label = page.locator('.wh-rack', { hasText: 'A-03' });
    let b = (await label.boundingBox())!;
    await expect
      .poll(async () => {
        const prev = b;
        await page.waitForTimeout(150);
        b = (await label.boundingBox())!;
        return Math.abs(b.x - prev.x) + Math.abs(b.y - prev.y);
      })
      .toBeLessThan(0.5);
    const x = b.x + b.width / 2;
    const y = b.y + b.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    for (let i = 1; i <= 10; i++) await page.mouse.move(x + i * 2, y + i * 3, { steps: 2 });
    await expect(page.locator('.wh-stage').getByRole('status').filter({ hasText: 'A-03' })).toBeVisible();
    await expect(page.locator('.wh-measure').first()).toBeVisible();
    expect(await page.locator('.wh-measure').count()).toBeGreaterThanOrEqual(3);
    if (SHOTS) await page.locator('.wh-stage').screenshot({ path: `${SHOTS}/blueprint-rack.png` });
    await page.mouse.up();
    await expect(page.locator('.wh-measure')).toHaveCount(0);
    expect(errors).toEqual([]);
  });
});
