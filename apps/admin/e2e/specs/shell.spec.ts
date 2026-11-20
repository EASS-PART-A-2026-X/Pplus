import { expect, test } from '../fixtures';

test.describe('shell: sidebar, top bar, shortcuts', () => {
  test('root redirects to /warehouse', async ({ app, page }) => {
    await app.goto('/');
    await expect(page).toHaveURL(/\/warehouse$/);
    await expect(app.heading()).toHaveText('מפת המחסן');
  });

  const nav: [string, RegExp, string][] = [
    ['מוצרים', /\/items$/, 'מוצרים'],
    ['קבלות', /\/receipts$/, 'קבלות'],
    ['משלוחים', /\/shipments$/, 'משלוחים'],
    ['התאמות', /\/adjustments$/, 'התאמות'],
    ['תנועות', /\/moves$/, 'תנועות מלאי'],
    ['לקוחות', /\/customers$/, 'לקוחות'],
    ['ספקים', /\/suppliers$/, 'ספקים'],
    ['הגדרות', /\/settings$/, 'הגדרות'],
    ['היום', /\/today$/, 'היום'],
  ];
  for (const [label, url, title] of nav) {
    test(`sidebar link "${label}" opens its page and marks itself active`, async ({ app, page }) => {
      await app.goto('/today');
      const link = app.sidebar().getByRole('link', { name: new RegExp(`^${label}`) });
      await link.click();
      await expect(page).toHaveURL(url);
      await expect(app.heading()).toHaveText(title);
      await expect(link).toHaveAttribute('aria-current', 'page');
    });
  }

  test('badges: items below reorder point and drafts per kind', async ({ app }) => {
    await app.goto('/today');
    const sb = app.sidebar();
    await expect(sb.getByLabel('2 מתחת לנקודת הזמנה')).toBeVisible();
    await expect(sb.getByRole('link', { name: /^קבלות/ }).getByLabel('1 טיוטות')).toBeVisible();
    await expect(sb.getByRole('link', { name: /^משלוחים/ }).getByLabel('1 טיוטות')).toBeVisible();
    // No adjustment drafts → no badge.
    await expect(sb.getByRole('link', { name: /^התאמות/ }).getByText(/\d/)).toHaveCount(0);
  });

  test('suppliers link is hidden when the capability is off', async ({ app, api }) => {
    api.db.capabilities = api.db.capabilities.filter((c) => c !== 'suppliers');
    await app.goto('/today');
    await expect(app.sidebar().getByRole('link', { name: 'לקוחות' })).toBeVisible();
    await expect(app.sidebar().getByRole('link', { name: 'ספקים' })).toHaveCount(0);
  });

  test('collapse to a rail and expand again; the choice survives a reload', async ({ app, page }) => {
    await app.goto('/today');
    await page.getByRole('button', { name: 'כווץ לסרגל סמלים' }).click();
    const expand = page.getByRole('button', { name: 'הרחב תפריט' });
    await expect(expand).toBeVisible();
    // In the rail the label moves to a tooltip.
    await expect(app.sidebar().locator('a[href="/items"]')).toHaveAttribute('title', 'מוצרים');
    await expect(app.sidebar().locator('a[href="/items"]')).not.toContainText('מוצרים');
    expect(await page.evaluate(() => localStorage.getItem('pplus.sidebar'))).toBe('rail');
    await page.reload();
    await expect(page.getByRole('button', { name: 'הרחב תפריט' })).toBeVisible();
    await page.getByRole('button', { name: 'הרחב תפריט' }).click();
    await expect(page.getByRole('button', { name: 'כווץ לסרגל סמלים' })).toBeVisible();
    expect(await page.evaluate(() => localStorage.getItem('pplus.sidebar'))).toBe('full');
  });

  test('skip link jumps to main content', async ({ app, page }) => {
    await app.goto('/today');
    await page.keyboard.press('Tab');
    const skip = page.getByRole('link', { name: 'דלג לתוכן' });
    await expect(skip).toBeFocused();
    await skip.press('Enter');
    await expect(page).toHaveURL(/#main$/);
  });

  test('density toggle switches rows, sets data-density and persists', async ({ app, page }) => {
    await app.goto('/items');
    const toCompact = page.getByRole('button', { name: 'שורות צפופות: יותר שורות במסך' });
    await expect(toCompact).toHaveAttribute('aria-pressed', 'false');
    await toCompact.click();
    const toComfortable = page.getByRole('button', { name: 'שורות רגילות' });
    await expect(toComfortable).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('html')).toHaveAttribute('data-density', 'compact');
    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('data-density', 'compact');
    await page.getByRole('button', { name: 'שורות רגילות' }).click();
    await expect(page.locator('html')).toHaveAttribute('data-density', 'comfortable');
  });

  const create: [string, RegExp, string][] = [
    ['קבלת סחורה', /\/receipts\/new$/, 'קבלת סחורה חדשה'],
    ['משלוח ללקוח', /\/shipments\/new$/, 'משלוח חדש'],
    ['התאמת מלאי', /\/adjustments\/new$/, 'התאמת מלאי חדשה'],
    ['מוצר', /\/items\/new$/, 'מוצר חדש'],
  ];
  for (const [label, url, title] of create) {
    test(`"חדש" menu → ${label}`, async ({ app, page }) => {
      await app.goto('/today');
      await page.getByRole('button', { name: 'חדש' }).click();
      const menu = page.getByRole('menu');
      await expect(menu.getByRole('menuitem')).toHaveCount(4);
      await menu.getByRole('menuitem', { name: new RegExp(`^${label}`) }).click();
      await expect(page).toHaveURL(url);
      await expect(app.heading()).toContainText(title);
    });
  }

  test('"חדש" menu closes on Escape', async ({ app, page }) => {
    await app.goto('/today');
    await page.getByRole('button', { name: 'חדש' }).click();
    await expect(page.getByRole('menu')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('menu')).toHaveCount(0);
  });

  test('dev-mode user badge explains AUTH_MODE', async ({ app, page }) => {
    await app.goto('/today');
    await expect(page.getByTitle(/AUTH_MODE=dev/)).toContainText('מצב פיתוח');
  });

  test.describe('keyboard shortcuts', () => {
    test('Ctrl+K and the search button open the command palette', async ({ app, page }) => {
      await app.goto('/today');
      await page.keyboard.press('Control+k');
      await expect(app.dialog('חיפוש ופעולות')).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(app.dialog('חיפוש ופעולות')).toHaveCount(0);
      await page.getByRole('button', { name: /חיפוש מוצר, מק״ט, מסמך או פעולה/ }).click();
      await expect(app.dialog('חיפוש ופעולות')).toBeVisible();
    });

    test('"/" focuses the page filter', async ({ app, page }) => {
      await app.goto('/items');
      await page.locator('body').click({ position: { x: 5, y: 900 } });
      await page.keyboard.press('/');
      await expect(page.getByLabel('סינון מוצרים')).toBeFocused();
    });

    const seq: [string, RegExp][] = [
      ['r', /\/receipts\/new$/],
      ['s', /\/shipments\/new$/],
      ['a', /\/adjustments\/new$/],
      ['i', /\/items\/new$/],
    ];
    for (const [key, url] of seq) {
      test(`N then ${key.toUpperCase()} creates`, async ({ app, page }) => {
        await app.goto('/today');
        await page.keyboard.press('n');
        await page.keyboard.press(key);
        await expect(page).toHaveURL(url);
      });
    }

    test('N then an unrelated key does nothing; shortcuts are ignored while typing', async ({ app, page }) => {
      await app.goto('/items');
      await page.keyboard.press('n');
      await page.keyboard.press('x');
      await expect(page).toHaveURL(/\/items$/);
      const filter = page.getByLabel('סינון מוצרים');
      await filter.click();
      await page.keyboard.type('nr');
      await expect(page).toHaveURL(/\/items$/);
      await expect(filter).toHaveValue('nr');
    });
  });

  test('unknown route shows the 404 page with a way back', async ({ app, page }) => {
    await app.goto('/nope/nothing');
    await expect(app.heading()).toHaveText('הדף לא נמצא');
    await page.getByRole('link', { name: 'חזרה להיום' }).click();
    await expect(page).toHaveURL(/\/today$/);
  });

  test('every mutating request carries an Idempotency-Key', async ({ app, api, page }) => {
    await app.goto('/settings/rules');
    await page.getByRole('switch', { name: 'מלאי שלילי' }).click();
    await page.getByRole('button', { name: 'שמור כללים' }).click();
    await expect(app.toast('הכללים נשמרו')).toBeVisible();
    const [call] = api.callsTo('PATCH', '/tenant/rules');
    expect(call?.headers['idempotency-key']).toMatch(/^[0-9a-f-]{36}$/);
  });
});
