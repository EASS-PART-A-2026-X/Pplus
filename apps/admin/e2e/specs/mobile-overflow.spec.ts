import { expect, test } from '../fixtures';

/* Pages that must fit a phone without sideways scrolling of the page itself. */
test('the new item page does not overflow the phone width', async ({ app, page }) => {
  await app.goto('/items/new');
  await page.waitForLoadState('networkidle');
  const { scroll, client } = await page.evaluate(() => ({
    scroll: document.documentElement.scrollWidth,
    client: document.documentElement.clientWidth,
  }));
  expect(scroll).toBeLessThanOrEqual(client);
});
