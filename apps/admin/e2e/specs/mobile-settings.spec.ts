import { expect, test } from '../fixtures';

test.describe('settings on a phone', () => {
  test('the catalog tab does not make the page scroll sideways', async ({ app, page }, info) => {
    test.skip(info.project.name !== 'mobile', 'phone layout only');
    await app.goto('/settings/catalog');
    await expect(page.getByRole('heading', { name: 'קטגוריות', exact: true })).toBeVisible();
    const overflow = await page.evaluate(() => {
      const d = document.documentElement;
      return { scrollWidth: d.scrollWidth, clientWidth: d.clientWidth };
    });
    expect(overflow.scrollWidth).toBeLessThanOrEqual(overflow.clientWidth);
  });
});
