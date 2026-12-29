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

test('the settings catalog tables fit the phone width without an inner sideways scroll', async ({ app, page }) => {
  await app.goto('/settings/catalog');
  for (const name of ['קטגוריות', 'יחידות מידה']) {
    const table = page.getByRole('table', { name });
    await expect(table).toBeVisible();
    const { scroll, client } = await table.evaluate((t) => {
      const box = t.parentElement!;
      return { scroll: box.scrollWidth, client: box.clientWidth };
    });
    expect(scroll, `${name}: table wider than its box`).toBeLessThanOrEqual(client);
  }
});
