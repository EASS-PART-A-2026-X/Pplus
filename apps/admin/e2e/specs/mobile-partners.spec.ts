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
});
