import { expect, problem, test, LOC } from '../fixtures';
import { warehouseLayouts } from '../mock/server';

// Drives the 3D map, which GPU-less CI runners draw on the CPU: these tests get three times the timeout.
test.slow();

/*
 * Server-kept floor plans (roadmap WH-3, docs/specs/warehouse-map-api.md): with the `locations`
 * capability on, the map reads `GET /warehouses` + `GET /warehouses/{id}/layout` and saves with
 * `PUT …/layout {version, plan}` and an Idempotency-Key. A plan this device kept before moves up
 * on the first visit. With the capability off (the other warehouse specs) the device keeps it.
 */
const plan = {
  width: '30',
  depth: '20',
  slot_capacity: '40',
  zones: [{ id: 'a', name: 'אזור A', color: '#0F6E56', x: '1', z: '1', w: '28', d: '17' }],
  racks: [{ id: 'k-01', code: 'K-01', zone_id: 'a', kind: 'rack', x: '8', z: '6', rot: 0, bays: 4, levels: 2 }],
  docks: [{ id: 'd1', label: 'רמפה 1', x: '4' }],
  fixtures: [{ id: 'f1', kind: 'pillar', x: '20', z: '12', rot: 0, label: null, locked: true }],
  assign: {},
};

test.describe('warehouse map: plans on the server', () => {
  test.beforeEach(({ api }) => {
    api.db.capabilities.push('locations');
  });

  test('shows the saved plan, and saving sends the version read with an Idempotency-Key', async ({ api, app, page }) => {
    warehouseLayouts(api.db).set(LOC.main, { version: 3, plan, updated_at: new Date().toISOString() });
    await app.goto('/warehouse');
    await expect(page.locator('.wh-rack', { hasText: 'K-01' })).toBeVisible();
    await expect(page.locator('.wh-rack', { hasText: 'A-01' })).toHaveCount(0);
    // On the server is the normal case and goes unsaid; only the device-only warning would show.
    await expect(page.locator('main')).not.toContainText('הפריסה נשמרת במכשיר הזה');
    await expect(page.getByRole('region', { name: 'זו פריסה לדוגמה, עוד לא שמורה' })).toHaveCount(0);

    await page.getByRole('button', { name: 'ערוך פריסה' }).click();
    const panel = page.getByRole('complementary', { name: 'פרטים' });
    await panel.getByRole('button', { name: 'K-01', exact: true }).click();
    await panel.getByRole('button', { name: 'עוד תאים לרוחב' }).click();
    await page.getByRole('button', { name: 'שמור פריסה' }).click();
    await expect(app.toast(/^הפריסה נשמרה$/)).toBeVisible();

    const put = api.callsTo('PUT', `/warehouses/${LOC.main}/layout`);
    expect(put).toHaveLength(1);
    expect(put[0]!.headers['idempotency-key']).toMatch(/^[0-9a-f-]{36}$/);
    const body = put[0]!.body as { version: number; plan: typeof plan };
    expect(body.version).toBe(3);
    expect(body.plan.racks[0]).toMatchObject({ id: 'k-01', bays: 5, zone_id: 'a', x: '8' });
    expect(body.plan.fixtures[0]).toMatchObject({ kind: 'pillar', locked: true }); // kept through the edit
    expect(warehouseLayouts(api.db).get(LOC.main)!.version).toBe(4);
    // Nothing went to this device's storage.
    expect(await page.evaluate(() => localStorage.getItem('pplus.warehouse.sites.v1'))).toBeNull();
  });

  test('first visit: the plan this device kept moves to the server, once', async ({ api, app, page }) => {
    const local = {
      width: 30,
      depth: 20,
      slotCapacity: 40,
      zones: [{ id: 'a', name: 'אזור A', color: '#0F6E56', x: 1, z: 1, w: 28, d: 17 }],
      racks: [{ id: 'm-01', code: 'M-01', zoneId: 'a', kind: 'rack', x: 8, z: 6, rot: 0, bays: 3, levels: 2 }],
      docks: [{ id: 'd1', label: 'רמפה 1', x: 4 }],
      assign: {},
    };
    await page.addInitScript((json) => {
      if (!sessionStorage.getItem('seeded')) {
        localStorage.setItem('pplus.warehouse.layout.v2', json);
        sessionStorage.setItem('seeded', '1');
      }
    }, JSON.stringify(local));
    await app.goto('/warehouse');
    await expect(page.locator('.wh-rack', { hasText: 'M-01' })).toBeVisible();
    await expect(app.toast(/הועברה לשרת/)).toBeVisible();
    const put = api.callsTo('PUT', `/warehouses/${LOC.main}/layout`);
    expect(put).toHaveLength(1);
    expect((put[0]!.body as { version: number }).version).toBe(0);
    expect(put[0]!.headers['idempotency-key']).toBeTruthy();

    // The next visit reads it back from the server and sends nothing.
    await page.reload();
    await expect(page.locator('.wh-rack', { hasText: 'M-01' })).toBeVisible();
    expect(api.callsTo('PUT', `/warehouses/${LOC.main}/layout`)).toHaveLength(1);
    expect(api.callsTo('GET', `/warehouses/${LOC.main}/layout`).length).toBeGreaterThan(0);
  });

  test('nothing anywhere yet: the proposal and the sample line, and the first save creates the plan', async ({ api, app, page }) => {
    await app.goto('/warehouse');
    const card = page.getByRole('region', { name: 'זו פריסה לדוגמה, עוד לא שמורה' });
    await expect(card).toContainText('בשמירה היא עוברת לשרת, לכל המשתמשים');
    expect(api.callsTo('PUT', /\/layout$/)).toHaveLength(0);
    await card.getByRole('button', { name: 'שמור כמו שהיא' }).click();
    await expect(app.toast(/^הפריסה נשמרה$/)).toBeVisible();
    await expect(card).toHaveCount(0);
    expect((api.callsTo('PUT', `/warehouses/${LOC.main}/layout`)[0]!.body as { version: number }).version).toBe(0);
  });

  test('a stale version is refused: the map says so and offers to reload', async ({ api, app, page }) => {
    warehouseLayouts(api.db).set(LOC.main, { version: 1, plan, updated_at: new Date().toISOString() });
    await app.goto('/warehouse');
    await expect(page.locator('.wh-rack', { hasText: 'K-01' })).toBeVisible();
    api.failNext({
      method: 'PUT',
      path: `/warehouses/${LOC.main}/layout`,
      status: 409,
      body: problem(409, 'version.conflict', 'הרשומה שונתה בינתיים', { current_version: 2 }),
    });
    await page.getByRole('button', { name: 'ערוך פריסה' }).click();
    await page.getByRole('button', { name: 'שמור פריסה' }).click();
    const toast = app.toast(/מישהו אחר שמר את פריסת המחסן/);
    await expect(toast).toBeVisible();
    // Still editing: nothing was lost.
    await expect(page.getByRole('button', { name: 'שמור פריסה' })).toBeVisible();
    await toast.getByRole('button', { name: 'טען מחדש' }).click();
    await expect(page.getByRole('button', { name: 'ערוך פריסה' })).toBeVisible();
  });
});
