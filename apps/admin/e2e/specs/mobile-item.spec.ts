import { expect, ID, test } from '../fixtures';

/* The product page on a phone: the stock card stacks, the moves read as a list with the change in view. */
test.describe('item page on a phone', () => {
  test('stock card: available first, then days of cover with its bar', async ({ app, page }) => {
    await app.goto(`/items/${ID.bag7590}`);
    const strip = page.getByRole('region', { name: 'מלאי במספרים' });
    const [avail, cover] = [await strip.locator('[data-kpi="available"]').boundingBox(), await strip.locator('[data-kpi="cover"]').boundingBox()];
    expect(cover!.y).toBeGreaterThan(avail!.y + avail!.height - 2); // stacked, full width
    expect(Math.abs(cover!.width - avail!.width)).toBeLessThan(2);
    await expect(strip.locator('[data-kpi="cover"]')).toContainText('הזמן מהספק עד');
  });

  test('moves are a list; each shows its change and the balance after, without sideways scrolling', async ({ app, page }) => {
    await app.goto(`/items/${ID.bag7590}`);
    const moves = page.getByRole('list', { name: 'תנועות' }).getByRole('listitem');
    await expect(moves).toHaveCount(3);
    await expect(moves.first()).toContainText('משלוח SHP-000002');
    await expect(moves.first()).toContainText('מרכז רפואי שיבא');
    await expect(moves.first()).toContainText('−4');
    await expect(moves.first()).toContainText('יתרה 30');
    const vw = page.viewportSize()!.width;
    const box = (await moves.first().getByText('−4').boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(vw);
    await expect(page.locator('main table')).toHaveCount(0);
  });

  test('the section tabs scroll, and the last one is reachable', async ({ app, page }) => {
    await app.goto(`/items/${ID.bag7590}`);
    const last = page.getByRole('tablist', { name: 'פרטי המוצר' }).getByRole('tab', { name: 'היסטוריה' });
    await last.click();
    await expect(last).toHaveAttribute('aria-selected', 'true');
  });
});
