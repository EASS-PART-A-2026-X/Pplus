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

  test('G-11: badges explain themselves on hover', async ({ app }) => {
    await app.goto('/today');
    const sb = app.sidebar();
    await expect(sb.getByLabel('2 מתחת לנקודת הזמנה')).toHaveAttribute('title', '2 מוצרים מתחת לנקודת הזמנה');
    await expect(sb.getByRole('link', { name: /^קבלות/ }).getByLabel('1 טיוטות')).toHaveAttribute('title', 'טיוטה אחת פתוחה');
  });

  test('G-11: sidebar groups are labelled "פעולות" and "רשומות"; labels fold away in the rail', async ({ app, page }) => {
    await app.goto('/today');
    const sb = app.sidebar();
    const docs = sb.getByRole('list', { name: 'פעולות' });
    await expect(docs.getByRole('link')).toHaveText([/^קבלות/, /^משלוחים/, /^התאמות/]);
    const records = sb.getByRole('list', { name: 'רשומות' });
    await expect(records.getByRole('link')).toHaveText(['תנועות', 'לקוחות', 'ספקים']);
    // Everyday screens and settings stay outside the labelled groups.
    await expect(docs.getByRole('link', { name: 'היום' })).toHaveCount(0);
    await expect(records.getByRole('link', { name: 'הגדרות' })).toHaveCount(0);
    await page.getByRole('button', { name: 'כווץ לסרגל סמלים' }).click();
    await expect(sb.getByText('פעולות', { exact: true })).toHaveCount(0);
    await expect(sb.getByRole('list', { name: 'פעולות' })).toHaveCount(0);
  });

  test('G-11: the sidebar fills the window height on a long, scrolled page', async ({ app, page }) => {
    await app.goto('/moves');
    await page.evaluate(() => {
      const tall = document.createElement('div');
      tall.style.height = '3000px';
      document.querySelector('main')!.append(tall);
      window.scrollTo(0, document.body.scrollHeight);
    });
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(1500);
    const box = await app.sidebar().boundingBox();
    const vh = page.viewportSize()!.height;
    expect(box!.y).toBe(0);
    expect(box!.height).toBe(vh);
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

  test('dev mode: a thin strip across the top explains AUTH_MODE', async ({ app, page }) => {
    await app.goto('/today');
    const strip = page.getByRole('note').filter({ hasText: 'מצב פיתוח' });
    await expect(strip).toHaveAttribute('title', /AUTH_MODE=dev/);
    const box = await strip.boundingBox();
    expect(box!.y).toBe(0);
    expect(box!.height).toBeLessThanOrEqual(4);
    expect(box!.width).toBe(page.viewportSize()!.width);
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
      await expect(page.getByLabel('סינון מוצרים')).toBeVisible();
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
  // More of the 404 page (search, recent pages, entity messages): not-found.spec.ts.

  test('every mutating request carries an Idempotency-Key', async ({ app, api, page }) => {
    await app.goto('/settings/rules');
    await page.getByRole('switch', { name: 'מלאי שלילי' }).click();
    await page.getByRole('button', { name: 'שמור כללים' }).click();
    await expect(app.toast('הכללים נשמרו')).toBeVisible();
    const [call] = api.callsTo('PATCH', '/tenant/rules');
    expect(call?.headers['idempotency-key']).toMatch(/^[0-9a-f-]{36}$/);
  });
});
