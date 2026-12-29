import type { Page } from '@playwright/test';
import type { Fixture } from '@/features/warehouse/model';
import { defaultLayout } from '@/features/warehouse/template';
import { expect, test } from '../fixtures';

// Drives the 3D map, which GPU-less CI runners draw on the CPU: these tests get three times the timeout.
test.slow();

/*
 * Furniture on the warehouse map (build/furniture.tsx): drawn in 3D with labels, picked by a
 * click on the canvas or from the side-panel list, moved / rotated / removed in edit mode.
 * Plans are seeded through localStorage; zone ד (קבלה ומשלוח, x 1.5–20.5, z 15.5–21.5) is free
 * apart from the floor block D-01 at x ≈ 13–17, z ≈ 18–19.
 */

const SITES = 'pplus.warehouse.sites.v1';

async function seed(page: Page, fixtures: Fixture[]) {
  const layout = { ...defaultLayout(), assign: {}, fixtures };
  await page.addInitScript(
    ([key, value]) => {
      localStorage.setItem('pplus.warehouse.labs.v1', JSON.stringify({ plan: false, radial: false }));
      localStorage.setItem('pplus.warehouse.view.v1', '3d'); // the clicks below aim at the 3D view
      // Only once: a reload after saving must see the saved plan, not the seed.
      if (!sessionStorage.getItem('seeded')) {
        localStorage.setItem(key!, value!);
        sessionStorage.setItem('seeded', '1');
      }
    },
    [SITES, JSON.stringify({ active: 's1', sites: [{ id: 's1', name: 'מחסן ראשי', layout }] })],
  );
}

const panel = (page: Page) => page.getByRole('complementary', { name: 'פרטים' });
const list = (page: Page) => panel(page).getByRole('region', { name: 'ריהוט וציוני דרך' });

test.describe('warehouse furniture', () => {
  test('labels, click to select, rotate and remove in edit mode, saved', async ({ app, page }) => {
    await seed(page, [
      { id: 'f-office', kind: 'office', x: 6, z: 19.5, rot: 0, label: 'משרד מנהל' },
      { id: 'f-pillar', kind: 'pillar', x: 11, z: 19.5, rot: 0 },
      { id: 'f-sign', kind: 'sign', x: 9.5, z: 22.5, rot: 0, label: 'יציאה' },
    ]);
    await app.goto('/warehouse');
    const office = page.locator('.wh-fixture', { hasText: 'משרד מנהל' });
    await expect(office).toBeVisible();
    await expect(page.locator('.wh-fixture', { hasText: 'יציאה' })).toBeVisible();
    await expect(page.locator('.wh-fixture')).toHaveCount(2); // the pillar is not a labelled kind
    await panel(page).getByRole('tab', { name: 'ריהוט' }).click();
    await expect(list(page).getByRole('button')).toHaveCount(3);

    // A click on the room itself, just below its label, selects it.
    const box = (await office.boundingBox())!;
    await page.mouse.click(box.x + box.width / 2, box.y + box.height + 30);
    await expect(panel(page).getByRole('heading', { level: 2 })).toHaveText('משרד מנהל');
    await expect(panel(page)).toContainText('משרד ·');
    await expect(panel(page).getByTestId('fixture-size')).toHaveText('4 × 3');
    await expect(panel(page)).toContainText('כדי להזיז, עברו לעריכת הפריסה');
    await expect(office).toHaveClass(/is-active/);
    await panel(page).getByRole('button', { name: 'סגור וחזור לסקירה' }).click();
    await expect(office).not.toHaveClass(/is-active/);

    // Edit mode: pick it from the list, R turns it, the label field renames, Delete removes it.
    await page.getByRole('button', { name: 'ערוך פריסה' }).click();
    await panel(page).getByRole('tab', { name: 'ריהוט' }).click();
    await list(page).getByRole('button', { name: 'משרד מנהל' }).click();
    await expect(panel(page).getByRole('button', { name: 'סובב 90°' })).toBeVisible();
    await page.locator('.wh-stage').focus();
    await page.keyboard.press('r');
    await expect(panel(page).getByTestId('fixture-size')).toHaveText('3 × 4');
    await panel(page).getByRole('button', { name: 'סובב 90°' }).click();
    await expect(panel(page).getByTestId('fixture-size')).toHaveText('4 × 3');
    const name = panel(page).getByRole('textbox', { name: 'שם' });
    await name.fill('משרד מחסן');
    await name.press('Enter');
    await expect(page.locator('.wh-fixture', { hasText: 'משרד מחסן' })).toBeVisible();
    await page.locator('.wh-stage').focus();
    await page.keyboard.press('ArrowLeft');
    await page.keyboard.press('Delete');
    await expect(panel(page).getByRole('heading', { level: 2, name: 'משרד מחסן' })).toHaveCount(0);
    await expect(list(page).getByRole('button')).toHaveCount(2);
    await expect(page.locator('.wh-fixture', { hasText: 'משרד' })).toHaveCount(0);

    await page.getByRole('button', { name: 'שמור פריסה' }).click();
    await expect(app.toast('הפריסה נשמרה במכשיר הזה')).toBeVisible();
    const saved = await page.evaluate((k) => JSON.parse(localStorage.getItem(k)!), SITES);
    const ids = (saved.sites[0].layout.fixtures as Fixture[]).map((f) => f.id).sort();
    expect(ids).toEqual(['f-pillar', 'f-sign']);
  });

  test('edit mode: dragging a fixture moves it, snapped to the grid', async ({ app, page }) => {
    await seed(page, [{ id: 'f-pack', kind: 'packing', x: 6, z: 20, rot: 0 }]);
    await app.goto('/warehouse');
    await page.getByRole('button', { name: 'ערוך פריסה' }).click();
    await panel(page).getByRole('tab', { name: 'ריהוט' }).click();
    await list(page).getByRole('button', { name: 'שולחן אריזה' }).click();
    await page.waitForTimeout(900); // the camera flies to it
    const canvas = page.locator('canvas.wh-canvas');
    const stage = (await canvas.boundingBox())!;
    // The camera is centred on the table: drag from the centre a little sideways.
    const cx = stage.x + stage.width / 2;
    const cy = stage.y + stage.height / 2;
    await page.mouse.move(cx, cy);
    await page.mouse.down();
    await page.mouse.move(cx + 40, cy, { steps: 6 });
    await page.mouse.move(cx + 120, cy, { steps: 6 });
    await page.mouse.up();
    await page.getByRole('button', { name: 'שמור פריסה' }).click();
    await expect(app.toast('הפריסה נשמרה במכשיר הזה')).toBeVisible();
    const saved = await page.evaluate((k) => JSON.parse(localStorage.getItem(k)!), SITES);
    const f = (saved.sites[0].layout.fixtures as Fixture[])[0]!;
    expect(f.x === 6 && f.z === 20).toBe(false);
    expect((f.x * 2) % 1).toBe(0); // snapped to 0.5 m
    expect((f.z * 2) % 1).toBe(0);
  });

  test('every kind reads as what it is (screenshot)', async ({ app, page }, info) => {
    const row: Fixture[] = [
      { id: 'f1', kind: 'office', x: 4, z: 21.5, rot: 0, label: 'משרד' },
      { id: 'f2', kind: 'kitchen', x: 8.5, z: 21.5, rot: 0 },
      { id: 'f3', kind: 'restroom', x: 12.5, z: 21.5, rot: 0 },
      { id: 'f4', kind: 'packing', x: 16, z: 21, rot: 0 },
      { id: 'f5', kind: 'scale', x: 19, z: 21, rot: 0 },
      { id: 'f6', kind: 'charging', x: 22.5, z: 21.5, rot: 0 },
      { id: 'f7', kind: 'recycling', x: 25.5, z: 21, rot: 0 },
      { id: 'f8', kind: 'stairs', x: 28, z: 21.5, rot: 0 },
      { id: 'f9', kind: 'pillar', x: 30.5, z: 21, rot: 0 },
      { id: 'f10', kind: 'fire', x: 32, z: 21, rot: 0 },
      { id: 'f11', kind: 'door', x: 34, z: 23.5, rot: 0 },
      { id: 'f12', kind: 'sign', x: 36, z: 21, rot: 0, label: 'יציאה' },
    ];
    await seed(page, row);
    await app.goto('/warehouse');
    await panel(page).getByRole('tab', { name: 'ריהוט' }).click();
    await expect(list(page).getByRole('button')).toHaveCount(12);
    await expect(page.locator('.wh-fixture')).toHaveCount(3); // office, kitchen, sign
    await page.screenshot({ path: info.outputPath('furniture-overview.png') });
    for (const [name, file] of [
      ['מטבחון', 'furniture-rooms.png'],
      ['עמדת טעינה למלגזות', 'furniture-work.png'],
      ['עמוד', 'furniture-structure.png'],
    ] as const) {
      await list(page).getByRole('button', { name, exact: true }).click();
      await page.waitForTimeout(1000);
      await page.locator('.wh-stage').screenshot({ path: info.outputPath(file) });
      await panel(page).getByRole('button', { name: 'סגור וחזור לסקירה' }).click();
    }
  });
});
