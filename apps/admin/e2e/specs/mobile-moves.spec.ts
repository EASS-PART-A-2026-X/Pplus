import { expect, test } from '../fixtures';

/* The moves ledger on a phone. Runs in the mobile project (Pixel 7). */
test.describe('moves ledger on a phone', () => {
  test('grouped rows expanded: nothing overflows the viewport', async ({ app, page }) => {
    await app.goto('/moves');
    const toggles = page.getByRole('button', { name: /פתח את \d+ תנועות/ });
    await expect(toggles.first()).toBeVisible();
    // Expand every folded document (each click removes one toggle from the "open" set).
    while ((await toggles.count()) > 0) await toggles.first().click();
    await expect(page.getByRole('button', { name: /סגור את \d+ תנועות/ }).first()).toBeVisible();

    const m = await page.evaluate(() => {
      const de = document.documentElement;
      const offenders: string[] = [];
      for (const el of Array.from(document.body.querySelectorAll('*'))) {
        const r = el.getBoundingClientRect();
        if (r.width === 0 && r.height === 0) continue;
        if (r.left < 0) offenders.push(`${el.tagName.toLowerCase()}.${String(el.className).slice(0, 60)} left=${r.left} "${(el.textContent ?? '').slice(0, 20)}"`);
      }
      return { scrollWidth: de.scrollWidth, clientWidth: de.clientWidth, offenders };
    });
    expect(m.scrollWidth).toBeLessThanOrEqual(m.clientWidth);
    expect(m.offenders).toEqual([]);
  });
});
