import { expect, test } from '../fixtures';

/* The new-item form on a phone must fit the screen: the dimensions row used to push the page wider than it. */
test.describe('new item on a phone', () => {
  test('the page never scrolls sideways', async ({ app, page }) => {
    await app.goto('/items/new');
    await expect(page.getByLabel('רוחב')).toBeVisible();
    const [scroll, client] = await page.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.clientWidth]);
    expect(scroll).toBeLessThanOrEqual(client);
    // The three dimension fields stay inside the viewport.
    for (const name of ['רוחב', 'אורך', 'עובי']) {
      const box = (await page.getByLabel(name).boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(client);
    }
  });
});
