import { expect, test } from '../fixtures';
import type { Layout } from '../../src/features/warehouse/model';
import { defaultLayout } from '../../src/features/warehouse/template';

// Drives the 3D map, which GPU-less CI runners draw on the CPU: these tests get three times the timeout.
test.slow();

/*
 * The 3D scene draws a combined layout of several warehouses as separate buildings side by side
 * (`Layout.sites`). The combined layout is built by hand here — three copies of the starting plan,
 * 8 m apart — and seeded as the saved plan, so this checks the scene alone.
 */
const GAP = 8;
const NAMES = ['מחסן ראשי', 'מחסן צפון', 'מחסן דרום'];

function combined(): Layout {
  const base = defaultLayout();
  const out: Layout = { ...base, width: 0, depth: base.depth, zones: [], racks: [], docks: [], assign: {}, sites: [] };
  NAMES.forEach((name, i) => {
    const p = `s${i + 1}~`;
    const x0 = i * (base.width + GAP);
    out.sites!.push({ id: `s${i + 1}`, name, x: x0, w: base.width, d: base.depth });
    out.zones.push(...base.zones.map((z) => ({ ...z, id: p + z.id, x: z.x + x0 })));
    out.racks.push(...base.racks.map((r) => ({ ...r, id: p + r.id, zoneId: p + r.zoneId, x: r.x + x0 })));
    out.docks.push(...base.docks.map((d) => ({ ...d, id: p + d.id, x: d.x + x0 })));
  });
  out.width = NAMES.length * base.width + (NAMES.length - 1) * GAP;
  return out;
}

test.describe('warehouse map: combined floors', () => {
  test('draws each warehouse as its own floor with its name', async ({ app, page }, info) => {
    const layout = combined();
    await page.addInitScript((json) => localStorage.setItem('pplus.warehouse.layout.v2', json), JSON.stringify(layout));
    await page.addInitScript(() => localStorage.setItem('pplus.warehouse.view.v1', '3d')); // framed as in 3D
    await app.goto('/warehouse');
    await expect(page.locator('canvas.wh-canvas')).toBeVisible();

    const sites = page.locator('.wh-site');
    await expect(sites).toHaveCount(3);
    await expect(sites).toHaveText(NAMES);
    expect(await page.locator('.wh-rack').count()).toBeGreaterThan(0);

    await page.waitForTimeout(400); // let the first frames settle before measuring and capturing
    const stage = (await page.locator('.wh-stage').boundingBox())!;
    for (const el of await sites.all()) {
      await expect(el).toBeVisible();
      const b = (await el.boundingBox())!;
      expect(b.x).toBeGreaterThanOrEqual(stage.x);
      expect(b.y).toBeGreaterThanOrEqual(stage.y);
      expect(b.x + b.width).toBeLessThanOrEqual(stage.x + stage.width);
      expect(b.y + b.height).toBeLessThanOrEqual(stage.y + stage.height);
    }
    await page.locator('.wh-stage').screenshot({ path: info.outputPath('combined-floors.png') });
  });
});
