import { expect, ID, test } from '../fixtures';

// Drives the 3D map, which GPU-less CI runners draw on the CPU: these tests get three times the timeout.
test.slow();

// Labs are hidden behind a flag (WH-2); these specs exercise them.
test.use({ labs: true });

/*
 * Lab "live": a stock change while the map is open floats up from the item's slot and is
 * announced. BAG-75x90 sits in A-01-1-03 with 30 cartons (250 base units per carton).
 * The lab refetches every 20 s, and right away when the tab becomes visible again — the spec
 * uses the latter instead of waiting.
 */
test.describe('warehouse lab: live feedback', () => {
  const comeBack = (page: import('@playwright/test').Page) =>
    page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));

  test('a received quantity floats up as "+10" and is announced', async ({ app, api, page }) => {
    await app.goto('/warehouse');
    await expect(page.locator('.wh-rack', { hasText: 'A-01' })).toBeVisible();
    await expect(page.getByRole('complementary', { name: 'פרטים' })).toContainText('תפוסה');
    // Nothing floats on the first load.
    await expect(page.locator('.wh-delta')).toHaveCount(0);

    const before = api.callsTo('GET', '/items').length;
    api.db.items.find((i) => i.id === ID.bag7590)!.on_hand += 2500;
    await comeBack(page);
    await expect.poll(() => api.callsTo('GET', '/items').length).toBeGreaterThan(before);

    await expect(page.locator('.wh-delta.is-up')).toContainText('+10');
    await expect(page.locator('.wh-stage [aria-live="polite"][data-lab="live"]')).toContainText('שקית אשפה 75×90');
    await expect(page.locator('.wh-stage [aria-live="polite"][data-lab="live"]')).toContainText('+10 קרטונים');
    // The number fades and is removed.
    await expect(page.locator('.wh-delta')).toHaveCount(0, { timeout: 5000 });

    api.db.items.find((i) => i.id === ID.bag7590)!.on_hand -= 1000;
    await comeBack(page);
    await expect(page.locator('.wh-delta.is-down')).toContainText('−4');
  });

  test('switched off: no refetch on return, nothing floats', async ({ app, api, page }) => {
    await page.addInitScript(() => localStorage.setItem('pplus.warehouse.labs.v1', JSON.stringify({ live: false })));
    await app.goto('/warehouse');
    await expect(page.locator('.wh-rack', { hasText: 'A-01' })).toBeVisible();
    const before = api.callsTo('GET', '/items').length;
    api.db.items.find((i) => i.id === ID.bag7590)!.on_hand += 2500;
    await comeBack(page);
    await page.waitForTimeout(800);
    expect(api.callsTo('GET', '/items').length).toBe(before);
    await expect(page.locator('.wh-delta')).toHaveCount(0);
    await expect(page.locator('[data-lab="live"]')).toHaveCount(0);
  });
});
