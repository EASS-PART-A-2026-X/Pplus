import { expect, ID, problem, test, type App } from '../fixtures';

const firstName = (app: App) => app.page.locator('table tbody tr').first().locator('td').first();

test.describe('items list', () => {
  test('header counts items and low stock', async ({ app, page }) => {
    await app.goto('/items');
    await expect(page.locator('main header').first()).toContainText('12 מוצרים, 2 מתחת לנקודת הזמנה');
    await expect(app.rows()).toHaveCount(12);
  });

  test('default order: out of stock, then low, then the rest', async ({ app }) => {
    await app.goto('/items');
    const rows = app.rows();
    await expect(rows.nth(0)).toContainText('שקית אשפה 100×120');
    await expect(rows.nth(0)).toContainText('אזל');
    await expect(rows.nth(1)).toContainText('שקית אשפה 50×60');
    await expect(rows.nth(1)).toContainText('נמוך');
    await expect(rows.nth(2)).toContainText('תקין');
  });

  test.describe('filters', () => {
    test('search filters by spec, SKU and barcode (debounced) and keeps the query', async ({ app, api, page }) => {
      await app.goto('/items');
      const box = page.getByLabel('סינון מוצרים');
      for (const [q, name] of [
        ['75x90', '75×90'],
        ['BAG-50', '50×60'],
        ['7290000000017', '75×90'],
      ] as const) {
        await box.fill(q);
        await expect(app.rows()).toHaveCount(1);
        await expect(app.rows().first()).toContainText(name);
      }
      expect(api.callsTo('GET', '/items').some((c) => c.query.q === '7290000000017')).toBe(true);
    });

    test('no match: empty state and "נקה סינון" resets everything', async ({ app, page }) => {
      await app.goto('/items?filter=published');
      await page.getByLabel('סינון מוצרים').fill('zzz');
      await expect(page.getByText('אין מוצר שמתאים ל„zzz”')).toBeVisible();
      await page.getByRole('button', { name: 'נקה סינון' }).click();
      await expect(page).toHaveURL(/\/items$/);
      await expect(page.getByLabel('סינון מוצרים')).toHaveValue('');
      await expect(app.rows()).toHaveCount(12);
    });

    const chips: [string, string, number][] = [
      ['מתחת לנקודת הזמנה', 'filter=low', 2],
      ['מפורסם באתר', 'filter=published', 1],
    ];
    for (const [chip, param, n] of chips) {
      test(`quick filter "${chip}"`, async ({ app, page }) => {
        await app.goto('/items');
        const group = page.getByRole('group', { name: 'סינון מהיר' });
        await group.getByRole('button', { name: new RegExp(`^${chip}`) }).click();
        await expect(page).toHaveURL(new RegExp(`\\?${param}$`));
        await expect(group.getByRole('button', { name: new RegExp(`^${chip}`) })).toHaveAttribute('aria-pressed', 'true');
        await expect(app.rows()).toHaveCount(n);
        await group.getByRole('button', { name: 'הכול' }).click();
        await expect(page).toHaveURL(/\/items$/);
        await expect(app.rows()).toHaveCount(12);
      });
    }

    test('the low chip shows its count', async ({ app, page }) => {
      await app.goto('/items');
      await expect(page.getByRole('button', { name: /^מתחת לנקודת הזמנה/ })).toContainText('2');
    });

    test('category select filters and is reflected in the URL', async ({ app, page }) => {
      await app.goto('/items');
      const cat = page.getByRole('combobox', { name: 'קטגוריה' });
      await expect(cat.locator('option')).toHaveText(['כל הקטגוריות', 'שקיות אשפה', 'שקיות גופיה']);
      await cat.selectOption({ label: 'שקיות גופיה' });
      await expect(page).toHaveURL(/category=cat-vest/);
      await expect(app.rows()).toHaveCount(9);
      await cat.selectOption({ label: 'כל הקטגוריות' });
      await expect(page).toHaveURL(/\/items$/);
      await expect(app.rows()).toHaveCount(12);
    });
  });

  test.describe('sorting', () => {
    test('product name: ascending, then descending', async ({ app, page }) => {
      await app.goto('/items');
      const th = page.getByRole('columnheader', { name: 'מוצר' });
      await th.getByRole('button').click();
      await expect(th).toHaveAttribute('aria-sort', 'ascending');
      await expect(firstName(app)).toContainText('שקית אשפה 100×120');
      await th.getByRole('button').click();
      await expect(th).toHaveAttribute('aria-sort', 'descending');
      await expect(firstName(app)).toContainText('שקית גופיה מספר 9');
    });

    for (const col of ['במלאי', 'זמין'] as const) {
      test(`"${col}" ascending puts the empty item first`, async ({ app, page }) => {
        await app.goto('/items');
        const th = page.getByRole('columnheader', { name: col, exact: true });
        await th.getByRole('button').click();
        await expect(th).toHaveAttribute('aria-sort', 'ascending');
        await expect(firstName(app)).toContainText('שקית אשפה 100×120');
        await th.getByRole('button').click();
        await expect(th).toHaveAttribute('aria-sort', 'descending');
        await expect(firstName(app)).not.toContainText('שקית אשפה 100×120');
      });
    }

    test('"מספיק ל־" sorts by days of cover', async ({ app, page }) => {
      await app.goto('/items');
      const th = page.getByRole('columnheader', { name: 'מספיק ל־' });
      await th.getByRole('button').click();
      await expect(firstName(app)).toContainText('שקית אשפה 100×120');
      await expect(app.rows().nth(1)).toContainText('60 ימים');
      await expect(app.rows().nth(2)).toContainText('90 ימים');
    });

    test('"מול נקודת הזמנה" is the default sort and toggles direction', async ({ app, page }) => {
      await app.goto('/items');
      const th = page.getByRole('columnheader', { name: 'מול נקודת הזמנה' });
      await expect(th).toHaveAttribute('aria-sort', 'ascending');
      await th.getByRole('button').click();
      await expect(th).toHaveAttribute('aria-sort', 'descending');
      await expect(app.rows().last()).toContainText('שקית אשפה 100×120');
    });
  });

  test('CSV export downloads every row with a BOM', async ({ app, page }) => {
    await app.goto('/items');
    await expect(app.rows()).toHaveCount(12);
    const { file, text } = await app.csv(() => page.getByRole('button', { name: 'ייצוא CSV' }).click());
    expect(file.suggestedFilename()).toMatch(/^pplus-items-\d{4}-\d{2}-\d{2}\.csv$/);
    expect(text.charCodeAt(0)).toBe(0xfeff);
    const lines = text.slice(1).split('\r\n');
    expect(lines[0]).toBe('מק״ט,שם,קטגוריה,במלאי,משוריין,זמין,יחידת תצוגה,נקודת הזמנה (יח׳ בסיס),מספיק לימים,מפורסם');
    expect(lines).toHaveLength(13);
    const bag = lines.find((l) => l.startsWith('BAG-75x90-28-LD'))!;
    // The name contains commas, so it is quoted.
    expect(bag).toBe('BAG-75x90-28-LD,"שקית אשפה 75×90 ס״מ, 28 מיקרון, LD שחורה",שקיות אשפה,30,0,30,קרטונים,2500,90,כן');
  });

  test('CSV export is disabled when nothing is listed', async ({ app, page }) => {
    await app.goto('/items');
    await page.getByLabel('סינון מוצרים').fill('zzz');
    await expect(page.getByRole('button', { name: 'ייצוא CSV' })).toBeDisabled();
  });

  test('"מוצר חדש" opens the form', async ({ app, page }) => {
    await app.goto('/items');
    await page.getByRole('button', { name: 'מוצר חדש' }).click();
    await expect(page).toHaveURL(/\/items\/new$/);
  });

  // The list and the palette's catalog send the same query; 6 failures cover both, with retries.
  test('a failed load shows the error; "נסה שוב" reloads', async ({ app, api, page }) => {
    api.failNext({ method: 'GET', path: '/items', status: 503, times: 6, when: (c) => !c.query.below_reorder_point, body: problem(503, 'server.unavailable', 'השירות לא זמין') });
    await app.goto('/items');
    await expect(page.getByRole('alert')).toContainText('השירות לא זמין', { timeout: 15_000 });
    await page.getByRole('button', { name: 'נסה שוב' }).click();
    await expect(app.rows()).toHaveCount(12);
  });

  test('offline: says the server is unreachable', async ({ app, api, page }) => {
    api.failNext({ method: 'GET', path: '/items', status: 0, times: 6, when: (c) => !c.query.below_reorder_point });
    await app.goto('/items');
    await expect(page.getByRole('alert')).toContainText('אין חיבור לשרת', { timeout: 15_000 });
  });

  test.describe('desktop split view (≥ 1400 px)', () => {
    test('the first row is previewed until another is picked', async ({ app, page }) => {
      await app.goto('/items');
      const preview = page.getByRole('article', { name: 'תצוגה מקדימה של המוצר' });
      await expect(preview.getByRole('heading', { level: 2 })).toHaveText('שקית אשפה 100×120 ס״מ');
      await expect(app.rows().first()).toHaveAttribute('aria-selected', 'true');
      await app.rows().nth(1).getByText('נמוך').click();
      await expect(page).toHaveURL(new RegExp(`sel=${ID.bag5060}`));
      await expect(preview.getByRole('heading', { level: 2 })).toHaveText('שקית אשפה 50×60 ס״מ');
      await expect(app.rows().nth(1)).toHaveAttribute('aria-selected', 'true');
    });

    test('the name link selects instead of navigating', async ({ app, page }) => {
      await app.goto('/items');
      await page.getByRole('link', { name: 'שקית אשפה 75×90 ס״מ' }).first().click();
      await expect(page).toHaveURL(new RegExp(`/items\\?sel=${ID.bag7590}$`));
    });

    test('double-click opens the item', async ({ app, page }) => {
      await app.goto('/items');
      await app.rows().nth(1).getByText('נמוך').dblclick();
      await expect(page).toHaveURL(new RegExp(`/items/${ID.bag5060}$`));
    });

    test('J/K and arrows move the selection; Enter opens', async ({ app, page }) => {
      await app.goto('/items');
      await app.rows().first().focus();
      await page.keyboard.press('j');
      await expect(app.rows().nth(1)).toBeFocused();
      await expect(app.rows().nth(1)).toHaveAttribute('aria-selected', 'true');
      await page.keyboard.press('ArrowDown');
      await expect(app.rows().nth(2)).toBeFocused();
      await page.keyboard.press('k');
      await expect(app.rows().nth(1)).toBeFocused();
      await page.keyboard.press('ArrowUp');
      await expect(app.rows().nth(0)).toBeFocused();
      await page.keyboard.press('Enter');
      await expect(page).toHaveURL(new RegExp(`/items/${ID.bag100}$`));
    });

    test('hide/show preview; the choice survives a reload', async ({ app, page }) => {
      await app.goto('/items');
      await page.getByRole('button', { name: 'הסתר תצוגה מקדימה' }).click();
      await expect(page.getByRole('article', { name: 'תצוגה מקדימה של המוצר' })).toHaveCount(0);
      expect(await page.evaluate(() => localStorage.getItem('pplus.items.preview'))).toBe('off');
      await page.reload();
      await expect(page.getByRole('button', { name: 'הצג תצוגה מקדימה' })).toHaveAttribute('aria-pressed', 'false');
      // Without the preview a row click opens the item.
      await app.rows().nth(1).getByText('נמוך').click();
      await expect(page).toHaveURL(new RegExp(`/items/${ID.bag5060}$`));
      await page.goBack();
      await page.getByRole('button', { name: 'הצג תצוגה מקדימה' }).click();
      await expect(page.getByRole('article', { name: 'תצוגה מקדימה של המוצר' })).toBeVisible();
    });

    test('preview X closes the pane', async ({ app, page }) => {
      await app.goto('/items');
      await page.getByRole('button', { name: 'סגור תצוגה מקדימה' }).click();
      await expect(page.getByRole('article', { name: 'תצוגה מקדימה של המוצר' })).toHaveCount(0);
      await expect(page.getByRole('button', { name: 'הצג תצוגה מקדימה' })).toBeVisible();
    });

    test('preview shows figures, cover and recent moves', async ({ app, page }) => {
      await app.goto(`/items?sel=${ID.bag7590}`);
      const preview = page.getByRole('article', { name: 'תצוגה מקדימה של המוצר' });
      await expect(preview).toContainText('שקיות אשפה');
      await expect(preview).toContainText('BAG-75x90-28-LD');
      await expect(preview).toContainText('באתר');
      await expect(preview).toContainText('90 ימים');
      await expect(preview).toContainText('10 קרטונים');
      await expect(preview.getByRole('listitem')).toHaveCount(3);
    });

    const actions: [string, (id: string) => RegExp][] = [
      ['כרטיס מלא', (id) => new RegExp(`/items/${id}$`)],
      ['קבלה', (id) => new RegExp(`/receipts/new\\?items=${id}$`)],
      ['משלוח', (id) => new RegExp(`/shipments/new\\?items=${id}$`)],
      ['תקן יתרה', (id) => new RegExp(`/adjustments/new\\?item=${id}$`)],
    ];
    for (const [label, url] of actions) {
      test(`preview "${label}"`, async ({ app, page }) => {
        await app.goto(`/items?sel=${ID.bag7590}`);
        await page.getByRole('article', { name: 'תצוגה מקדימה של המוצר' }).getByRole('button', { name: label, exact: true }).click();
        await expect(page).toHaveURL(url(ID.bag7590));
      });
    }

    test('preview title links to the item', async ({ app, page }) => {
      await app.goto(`/items?sel=${ID.bag7590}`);
      await page.getByRole('article', { name: 'תצוגה מקדימה של המוצר' }).getByRole('link', { name: 'שקית אשפה 75×90 ס״מ' }).click();
      await expect(page).toHaveURL(new RegExp(`/items/${ID.bag7590}$`));
    });

    test('a preview move links to its document', async ({ app, api, page }) => {
      await app.goto(`/items?sel=${ID.bag7590}`);
      await page.getByRole('article', { name: 'תצוגה מקדימה של המוצר' }).getByRole('link', { name: 'מרכז רפואי שיבא' }).click();
      const id = api.db.docs.find((d) => d.display_number === 'SHP-000002')!.id;
      await expect(page).toHaveURL(new RegExp(`/documents/${id}$`));
    });
  });

  test.describe('laptop width (< 1400 px)', () => {
    test.use({ viewport: { width: 1280, height: 900 } });

    test('no preview toggle; row click and Enter open the item', async ({ app, page }) => {
      await app.goto('/items');
      await expect(page.getByRole('button', { name: /תצוגה מקדימה/ })).toHaveCount(0);
      await app.rows().nth(1).getByText('נמוך').click();
      await expect(page).toHaveURL(new RegExp(`/items/${ID.bag5060}$`));
      await page.goBack();
      await app.rows().first().focus();
      await page.keyboard.press('Enter');
      await expect(page).toHaveURL(new RegExp(`/items/${ID.bag100}$`));
    });

    test('the name link opens the item', async ({ app, page }) => {
      await app.goto('/items');
      await page.getByRole('link', { name: 'שקית אשפה 75×90 ס״מ' }).click();
      await expect(page).toHaveURL(new RegExp(`/items/${ID.bag7590}$`));
    });
  });
});
