import { expect, ID, test } from '../fixtures';

test.describe('partner card on a phone (PRT-4)', () => {
  test('big call / WhatsApp / mail buttons at the top; edit from the ⋯ menu', async ({ app, api, page }) => {
    api.db.customers.find((c) => c.id === ID.holon)!.contacts = [
      { name: 'מחלקת רכש', phone: '050-1234567', email: 'rechesh@holon.example', is_primary: true },
    ];
    await app.goto(`/customers/${ID.holon}`);
    const actions = page.getByRole('navigation', { name: 'יצירת קשר עם מחלקת רכש' });
    await expect(actions.getByRole('link', { name: 'התקשר' })).toHaveAttribute('href', 'tel:050-1234567');
    await expect(actions.getByRole('link', { name: 'WhatsApp' })).toHaveAttribute('href', 'https://wa.me/972501234567');
    await expect(actions.getByRole('link', { name: 'שלח מייל' })).toHaveAttribute('href', 'mailto:rechesh@holon.example');
    const box = (await actions.getByRole('link', { name: 'התקשר' }).boundingBox())!;
    expect(box.height).toBeGreaterThanOrEqual(44);
    // The primary action is the FAB; "ערוך פרטים" lives in the ⋯ menu.
    await expect(page.getByRole('button', { name: 'משלוח ללקוח' })).toBeVisible();
    await page.getByRole('button', { name: 'פעולות נוספות' }).click();
    await page.getByRole('menuitem', { name: 'ערוך פרטים' }).click();
    await expect(app.dialog('עריכת עיריית חולון')).toBeVisible();
  });

  test('the list shows the last-shipment column', async ({ app, page }) => {
    await app.goto('/customers');
    await expect(app.rows()).toHaveCount(2);
    await expect(page.getByRole('columnheader', { name: 'משלוח אחרון' })).toBeVisible();
  });

  test('the filter chips scroll, and an edge fade says so (the last chip is not cut off silently)', async ({ app, page }) => {
    await app.goto('/customers');
    const strip = page.locator('[data-chip-strip]');
    await expect(strip).toBeVisible();
    const scroller = strip.locator('> div').first();
    // The strip scrolls inside the page: the page itself does not.
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    expect(await scroller.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
    // Chips are hidden past the end edge: the fade shows there, not on the start edge.
    await expect(strip.locator('[data-fade="end"]')).toBeVisible();
    await expect(strip.locator('[data-fade="start"]')).toHaveCount(0);
    await scroller.evaluate((el) => el.scrollTo({ left: el.scrollWidth * (getComputedStyle(el).direction === 'rtl' ? -1 : 1) }));
    await expect(strip.locator('[data-fade="end"]')).toHaveCount(0);
    await expect(strip.locator('[data-fade="start"]')).toBeVisible();
  });
});
