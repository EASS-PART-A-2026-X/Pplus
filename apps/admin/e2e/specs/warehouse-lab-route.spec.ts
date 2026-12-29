import { expect, test } from '../fixtures';

// Drives the 3D map, which GPU-less CI runners draw on the CPU: these tests get three times the timeout.
test.slow();

// Labs are hidden behind a flag (WH-2); these specs exercise them.
test.use({ labs: true });

/*
 * Lab "route": the seed has one open shipment draft — עיריית חולון, BAG-75x90 × 2 cartons — and
 * the default proposal puts BAG-75x90 in slot A-01-1-03, so the route has exactly that one stop.
 */
test.describe('warehouse lab: pick route', () => {
  const panel = (page: import('@playwright/test').Page) => page.getByRole('complementary', { name: 'פרטים' });

  test('opens a shipment draft as a walk on the floor, keeps it in the URL, closes back to the overview', async ({ app, page }, info) => {
    await app.goto('/warehouse?item=item-bag-7590');
    await panel(page).getByRole('tab', { name: 'ליקוט' }).click();
    const card = panel(page).locator('section', { has: page.getByRole('heading', { name: 'מסלול ליקוט' }) });
    await expect(card).toContainText('עיריית חולון');
    await expect(card).toContainText('שורה אחת');
    await card.getByRole('button', { name: /הצג מסלול/ }).click();

    const head = panel(page).getByRole('heading', { name: /^מסלול ליקוט · / });
    await expect(head).toHaveText('מסלול ליקוט · עיריית חולון');
    await expect(panel(page)).toContainText(/≈ \d+ מ׳/);
    const stops = panel(page).getByRole('list', { name: 'עצירות לפי סדר ההליכה' }).getByRole('button');
    await expect(stops).toHaveCount(1);
    await expect(stops.first()).toContainText('A-01-1-03');
    await expect(stops.first()).toContainText('2 קר׳');
    await expect(page).toHaveURL(/route=/);
    await expect(page).toHaveURL(/item=item-bag-7590/); // other params survive
    // The floor shows a numbered marker per stop plus the dock.
    await expect(page.locator('.wh-route-stop')).toHaveCount(2);
    await page.waitForTimeout(900); // let the camera finish its flight
    await page.screenshot({ path: info.outputPath('route.png') });

    // Clicking a stop selects the slot but keeps the route open and drawn.
    await stops.first().click();
    await expect(stops.first()).toHaveAttribute('aria-current', 'true');
    await expect(page.locator('.wh-pin')).toContainText('A-01-1-03');
    await expect(page.locator('.wh-route-stop')).toHaveCount(2);

    await page.reload();
    await expect(head).toHaveText('מסלול ליקוט · עיריית חולון');
    await expect(panel(page)).toContainText('A-01-1-03');

    await panel(page).getByRole('button', { name: 'סגור מסלול' }).click();
    await expect(page).not.toHaveURL(/route=/);
    await expect(page).toHaveURL(/item=item-bag-7590/);
    await expect(card).toContainText('עיריית חולון'); // back to the list of open shipments
    await expect(page.locator('.wh-route-stop')).toHaveCount(0);
  });

  test('items without a slot are listed as "not on the map"', async ({ app, api, page }) => {
    // BAG-100x120 has no stock, so the proposal gives it no slot.
    const draft = api.db.docs.find((d) => d.kind === 'shipment' && d.status === 'draft')!;
    draft.lines.push({ ...draft.lines[0]!, id: 'line-extra', line_no: 2, item_id: 'item-bag-100120', qty: '5', uom_code: 'unit' });
    await app.goto(`/warehouse?route=${draft.id}`);
    await expect(panel(page)).toContainText('לא במפה');
    await expect(panel(page)).toContainText('A-01-1-03');
  });

  test('shows an empty state when there are no open shipments', async ({ app, api, page }) => {
    api.db.docs = api.db.docs.filter((d) => !(d.kind === 'shipment' && d.status === 'draft'));
    await app.goto('/warehouse');
    await panel(page).getByRole('tab', { name: 'ליקוט' }).click();
    await expect(panel(page)).toContainText('אין משלוחים פתוחים');
  });

  test('switched off: no card, and ?route= is ignored', async ({ app, api, page }) => {
    await page.addInitScript(() => localStorage.setItem('pplus.warehouse.labs.v1', JSON.stringify({ route: false })));
    const draft = api.db.docs.find((d) => d.kind === 'shipment' && d.status === 'draft')!;
    await app.goto(`/warehouse?route=${draft.id}`);
    await expect(panel(page)).toContainText('תפוסה');
    await expect(panel(page).getByRole('heading', { name: 'מסלול ליקוט' })).toHaveCount(0);
    await expect(panel(page).getByRole('tab', { name: 'ליקוט' })).toHaveCount(0);
    await expect(page.locator('.wh-route-stop')).toHaveCount(0);
  });
});
