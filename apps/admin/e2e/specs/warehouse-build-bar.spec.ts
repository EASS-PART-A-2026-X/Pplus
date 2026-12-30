import type { Page } from '@playwright/test';
import { expect, test } from '../fixtures';

// Drives the 3D map, which GPU-less CI runners draw on the CPU: these tests get three times the timeout.
test.slow();

/*
 * Build bar and placement ghost (src/features/warehouse/build/build-bar.tsx). The ghost is WebGL;
 * the tests drive it through the status chip by the cursor, from the top view where the floor maps
 * linearly to the screen. The placement rules themselves are unit-tested in
 * e2e/unit/warehouse-place.spec.ts.
 * Set BB_SHOTS=<dir> to save screenshots of the bar and the ghost for review.
 */

const panel = (page: Page) => page.getByRole('complementary', { name: 'פרטים' });
const bar = (page: Page) => page.getByRole('toolbar', { name: 'סרגל בנייה' });
const chip = (page: Page) => page.locator('.bb-chip');
const shots = process.env.BB_SHOTS;

function collectErrors(page: Page) {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  return errors;
}

/** A floor label's anchor in page pixels, once the camera flight has settled. */
async function anchor(page: Page, text: string) {
  const label = page.locator('.wh-zone', { hasText: text });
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
  // Zone labels hang from their bottom-left corner (scene.ts: tag.center (0, 1)).
  return { x: box.x, y: box.y + box.height };
}

/**
 * Floor (x, z) in metres → page pixels, from two zone labels of the starting plan seen from above.
 * They lie on the floor at (zone.x + 0.4, zone.z + zone.d − 0.3): zone A → (1.9, 17.2), zone C →
 * (26.9, 27.7). Template: 48 × 30 m; zone D is x 1.5–24.5, z 20–28, with rack D-01 at (18.5, 24).
 */
async function floorMap(page: Page) {
  const a = await anchor(page, 'שקיות ושקים');
  const c = await anchor(page, 'אחסון רצפה');
  const sx = (c.x - a.x) / (26.9 - 1.9);
  const sz = (c.y - a.y) / (27.7 - 17.2);
  return (x: number, z: number) => ({ x: a.x + (x - 1.9) * sx, y: a.y + (z - 17.2) * sz });
}

async function openEditor(page: Page, app: { goto: (p: string) => Promise<void> }) {
  // The plan lab would ask for a summary before saving; the radial menu would take right clicks.
  await page.addInitScript(() => localStorage.setItem('pplus.warehouse.labs.v1', JSON.stringify({ plan: false, radial: false })));
  await app.goto('/warehouse');
  await expect(page.locator('canvas.wh-canvas')).toBeVisible();
  await page.getByRole('radio', { name: 'מבט־על' }).click();
  await page.getByRole('button', { name: 'ערוך פריסה' }).click();
  await expect(bar(page)).toBeVisible();
}

test.describe('warehouse build bar', () => {
  test('shows only while editing; tools by click and by key', async ({ app, page }) => {
    const errors = collectErrors(page);
    await app.goto('/warehouse');
    await expect(page.locator('canvas.wh-canvas')).toBeVisible();
    await expect(bar(page)).toHaveCount(0);
    await page.getByRole('button', { name: 'ערוך פריסה' }).click();
    await expect(bar(page)).toBeVisible();

    const tool = (name: string) => bar(page).getByRole('button', { name, exact: true });
    await expect(tool('בחירה')).toHaveAttribute('aria-pressed', 'true');
    await expect(tool('צייר אזור')).toHaveAttribute('title', 'צייר אזור (Z)');
    // The catalog opens from its tab: every rack preset is a card.
    await expect(bar(page).getByRole('group', { name: 'מדפים' })).toHaveCount(0);
    await bar(page).getByRole('button', { name: 'מדפים' }).click();
    await expect(bar(page).getByRole('button', { name: 'מדפים' })).toHaveAttribute('aria-expanded', 'true');
    await expect(bar(page).getByRole('group', { name: 'מדפים' }).getByRole('button')).toHaveCount(6);

    await page.locator('.wh-stage').focus();
    for (const [key, name] of [
      ['z', 'צייר אזור'],
      ['b', 'מברשת מוצרים'],
      ['e', 'מחק שיבוץ'],
    ] as const) {
      await page.keyboard.press(key);
      await expect(tool(name)).toHaveAttribute('aria-pressed', 'true');
      await expect(tool('בחירה')).toHaveAttribute('aria-pressed', 'false');
    }
    await page.keyboard.press('v');
    await expect(tool('בחירה')).toHaveAttribute('aria-pressed', 'true');

    await tool('מחק שיבוץ').click();
    await expect(tool('מחק שיבוץ')).toHaveAttribute('aria-pressed', 'true');
    await page.keyboard.press('Escape');
    await expect(tool('בחירה')).toHaveAttribute('aria-pressed', 'true');

    // Furniture tab: cards grouped by category.
    await bar(page).getByRole('button', { name: 'ריהוט' }).click();
    const furniture = bar(page).getByRole('group', { name: 'ריהוט' });
    await expect(furniture.getByRole('button', { name: /^שולחן אריזה/ })).toBeVisible();
    await expect(furniture).toContainText('בטיחות והכוונה');
    if (shots) await bar(page).screenshot({ path: `${shots}/bar-furniture.png` });

    await page.getByRole('button', { name: 'צא בלי לשמור' }).click();
    await expect(bar(page)).toHaveCount(0);
    expect(errors).toEqual([]);
  });

  test('places a rack and a packing table with the ghost, then saves them', async ({ app, page }) => {
    const errors = collectErrors(page);
    await openEditor(page, app);
    if (shots) await page.locator('.wh-stage').screenshot({ path: `${shots}/stage-edit.png` });

    // Rack: pick the card, hover a free spot in zone D, click.
    await bar(page).getByRole('button', { name: 'מדפים' }).click();
    if (shots) await bar(page).screenshot({ path: `${shots}/bar-racks.png` });
    const card = bar(page).getByRole('button', { name: /^מדף רגיל/ });
    await card.click();
    await expect(card).toHaveAttribute('aria-pressed', 'true');
    // Measured after the clicks: clicking the bar may scroll the page.
    let at = await floorMap(page);

    // Over D-01 the ghost is refused, with the reason.
    const d01 = at(18.5, 24);
    await page.mouse.move(d01.x - 20, d01.y - 20);
    await page.mouse.move(d01.x, d01.y, { steps: 4 });
    await expect(chip(page)).toBeVisible();
    await expect(chip(page)).toHaveAttribute('data-tone', 'bad');
    await expect(chip(page)).toContainText('D-01');
    if (shots) await page.locator('.wh-stage').screenshot({ path: `${shots}/ghost-refused.png` });
    // A click on a refused spot places nothing.
    await page.mouse.click(d01.x, d01.y);
    await expect(page.getByRole('button', { name: 'בטל פעולה' })).toBeDisabled();

    const free = at(6, 24);
    await page.mouse.move(free.x, free.y, { steps: 6 });
    await expect(chip(page)).toHaveAttribute('data-tone', /ok|warn/);
    await expect(chip(page)).toContainText('D-02');
    if (shots) await page.locator('.wh-stage').screenshot({ path: `${shots}/ghost-fits.png` });
    await page.mouse.click(free.x, free.y);

    await expect(page.getByRole('button', { name: 'בטל פעולה' })).toBeEnabled();
    // Back to selecting, with the new rack selected.
    await expect(bar(page).getByRole('button', { name: 'בחירה', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await expect(chip(page)).toBeHidden();
    await page.locator('.wh-stage').focus();
    await page.keyboard.press('Escape'); // close the rack panel
    await expect(panel(page).getByRole('button', { name: 'D-02', exact: true })).toBeVisible();

    // Fixture: a packing table, rotated with R, kept tool with Shift.
    await bar(page).getByRole('button', { name: 'ריהוט' }).click();
    await bar(page).getByRole('button', { name: /^שולחן אריזה/ }).click();
    at = await floorMap(page);
    const spot = at(6, 21.5);
    await page.mouse.move(spot.x, spot.y, { steps: 6 });
    await expect(chip(page)).toHaveAttribute('data-tone', 'ok');
    await expect(chip(page)).toContainText('שולחן אריזה');
    await page.keyboard.press('r');
    await page.keyboard.down('Shift');
    await page.mouse.click(spot.x, spot.y);
    await page.keyboard.up('Shift');
    // Shift kept the tool: the same spot is now taken.
    await expect(bar(page).getByRole('button', { name: /^שולחן אריזה/ })).toHaveAttribute('aria-pressed', 'true');
    await page.mouse.move(spot.x + 2, spot.y, { steps: 2 });
    await expect(chip(page)).toHaveAttribute('data-tone', 'bad');
    // Esc cancels the tool.
    await page.keyboard.press('Escape');
    await expect(bar(page).getByRole('button', { name: 'בחירה', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await expect(chip(page)).toBeHidden();

    await page.getByRole('button', { name: 'שמור פריסה' }).first().click();
    await expect(page.getByRole('button', { name: 'ערוך פריסה' })).toBeVisible();
    const saved = await page.evaluate(() => {
      const s = JSON.parse(localStorage.getItem('pplus.warehouse.sites.v1') ?? '{}') as {
        active: string;
        sites: { id: string; layout: { racks: { code: string; zoneId: string; bays: number; levels: number }[]; fixtures?: { kind: string; rot: number }[] } }[];
      };
      return s.sites.find((x) => x.id === s.active)!.layout;
    });
    expect(saved.racks.find((r) => r.code === 'D-02')).toMatchObject({ zoneId: 'd', bays: 6, levels: 4 });
    expect(saved.fixtures).toEqual([expect.objectContaining({ kind: 'packing', rot: 90 })]);
    expect(errors).toEqual([]);
  });

  test('a dock slides along the front wall; right click cancels', async ({ app, page }) => {
    const errors = collectErrors(page);
    await openEditor(page, app);
    await bar(page).getByRole('button', { name: 'רמפות' }).click();
    await bar(page).getByRole('button', { name: /^רמפת העמסה/ }).click();
    const at = await floorMap(page);

    // Next to רמפה 1 (x = 5) the door is refused; at x = 30 it fits.
    const near = at(6, 28);
    await page.mouse.move(near.x, near.y, { steps: 4 });
    await expect(chip(page)).toHaveAttribute('data-tone', 'bad');
    await expect(chip(page)).toContainText('רמפה 1');
    const far = at(30, 26);
    await page.mouse.move(far.x, far.y, { steps: 6 });
    await expect(chip(page)).toHaveAttribute('data-tone', 'ok');
    await expect(chip(page)).toContainText('רמפה 4');
    await page.mouse.click(far.x, far.y);
    await expect(page.getByRole('button', { name: 'בטל פעולה' })).toBeEnabled();
    await expect(page.locator('.wh-dock', { hasText: 'רמפה 4' })).toBeVisible();

    // Right click cancels a placement tool.
    await bar(page).getByRole('button', { name: /^רמפת העמסה/ }).click();
    await page.mouse.move(far.x - 30, far.y, { steps: 3 });
    await expect(chip(page)).toBeVisible();
    await page.mouse.click(far.x - 30, far.y, { button: 'right' });
    await expect(bar(page).getByRole('button', { name: 'בחירה', exact: true })).toHaveAttribute('aria-pressed', 'true');
    expect(errors).toEqual([]);
  });

  test('a press that moves still orbits instead of placing', async ({ app, page }) => {
    await openEditor(page, app);
    await bar(page).getByRole('button', { name: 'מדפים' }).click();
    await bar(page).getByRole('button', { name: /^מדף קצר/ }).click();
    const at = await floorMap(page);
    const p = at(6, 24);
    await page.mouse.move(p.x, p.y, { steps: 3 });
    await page.mouse.down();
    await page.mouse.move(p.x + 60, p.y + 10, { steps: 6 });
    await page.mouse.up();
    await expect(page.getByRole('button', { name: 'בטל פעולה' })).toBeDisabled();
    await expect(bar(page).getByRole('button', { name: /^מדף קצר/ })).toHaveAttribute('aria-pressed', 'true');
  });
});
