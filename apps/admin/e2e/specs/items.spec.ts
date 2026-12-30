import { expect, ID, problem, test, type App } from '../fixtures';

/** The name cell: the first column after the selection checkbox. */
const firstName = (app: App) => app.page.locator('table tbody tr').first().locator('td').nth(1);
const preview = (app: App) => app.page.getByRole('article', { name: 'תצוגה מקדימה של המוצר' });
const row = (app: App, text: string) => app.rows().filter({ hasText: text }).first();

test.describe('items list', () => {
  test('header counts items; the stock bar counts what needs ordering', async ({ app, page }) => {
    await app.goto('/items');
    await expect(page.locator('main header').first()).toContainText('12 מוצרים');
    // Out of stock (1) plus below the reorder point (1).
    const health = page.getByRole('region', { name: 'מצב המלאי' });
    await expect(health.getByRole('button', { name: /^צריך להזמין\s*2$/ })).toBeVisible();
    await expect(app.rows()).toHaveCount(12);
  });

  test('default order: out of stock, then low, then the rest; a healthy row has no status (ITM-2)', async ({ app, page }) => {
    await app.goto('/items');
    const rows = app.rows();
    await expect(rows.nth(0)).toContainText('שקית אשפה 100×120');
    await expect(rows.nth(0)).toContainText('אזל');
    await expect(rows.nth(1)).toContainText('שקית אשפה 50×60');
    await expect(rows.nth(1)).toContainText('נמוך');
    await expect(rows.nth(2)).not.toContainText(/תקין|אזל|נמוך/);
    await expect(page.getByRole('columnheader', { name: 'מצב' })).toBeVisible();
  });

  test('"מצב" and "אתר" are left out when no shown row has a value, and return when one does', async ({ app, page }) => {
    await app.goto('/items');
    await expect(page.getByRole('columnheader', { name: 'אתר' })).toBeVisible();
    await expect(page.getByRole('columnheader', { name: 'מצב' })).toBeVisible();
    // A healthy, unpublished product: both columns would be blank.
    await page.getByLabel('סינון מוצרים').fill('VEST-1');
    await expect(app.rows()).toHaveCount(1);
    await expect(page.getByRole('columnheader', { name: 'אתר' })).toHaveCount(0);
    await expect(page.getByRole('columnheader', { name: 'מצב' })).toHaveCount(0);
    await page.getByLabel('סינון מוצרים').fill('');
    await expect(page.getByRole('columnheader', { name: 'מצב' })).toBeVisible();
  });

  test('columns and shortcuts share the row with the filter chips', async ({ app, page }) => {
    await app.goto('/items');
    const chip = (await page.locator('[data-facet-chip]').first().boundingBox())!;
    for (const name of ['עמודות', 'קיצורים']) {
      const box = (await page.getByRole('button', { name }).boundingBox())!;
      expect(Math.abs(box.y - chip.y)).toBeLessThan(6);
    }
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

    test('no match offers to create an item with that name', async ({ app, page }) => {
      await app.goto('/items');
      await page.getByLabel('סינון מוצרים').fill('שקית חדשה');
      await page.getByRole('button', { name: 'צור מוצר בשם „שקית חדשה”' }).click();
      await expect(page).toHaveURL(/\/items\/new\?name=/);
      await expect(page.getByLabel(/^שם המוצר/)).toHaveValue('שקית חדשה');
    });

    const group = (app: App, name: string) => app.page.getByRole('group', { name, exact: true });
    // The icon filters are chips that open a popover: open a facet before touching its tiles.
    const open = async (app: App, name: string) => {
      if (!(await group(app, name).isVisible())) await app.page.locator(`[data-facet-chip="${name}"]`).click();
    };
    const tile = (app: App, groupName: string, name: string) => group(app, groupName).getByRole('button', { name: new RegExp(`^${name} \\d`) });

    test('"צריך להזמין" shows out-of-stock and low items with its count, and toggles off', async ({ app, page }) => {
      await app.goto('/items');
      const chip = page.getByRole('button', { name: /^צריך להזמין/ });
      await expect(chip).toContainText('2');
      await chip.click();
      await expect(page).toHaveURL(/\?stock=out%2Clow$/);
      await expect(chip).toHaveAttribute('aria-pressed', 'true');
      await expect(app.rows()).toHaveCount(2);
      await chip.click();
      await expect(page).toHaveURL(/\/items$/);
      await expect(app.rows()).toHaveCount(12);
    });

    test('old links still work: filter=low and filter=published', async ({ app, page }) => {
      await app.goto('/items?filter=low');
      await expect(app.rows()).toHaveCount(2);
      await expect(page.getByRole('button', { name: /^צריך להזמין/ })).toHaveAttribute('aria-pressed', 'true');
      await app.goto('/items?filter=published');
      await expect(app.rows()).toHaveCount(1);
      await open(app, 'מלאי ואתר');
      await expect(tile(app, 'מלאי ואתר', 'באתר')).toHaveAttribute('aria-pressed', 'true');
    });

    test('icon tiles filter, combine, and count what each would leave (ITM-8)', async ({ app, page }) => {
      await app.goto('/items');
      await open(app, 'קטגוריה');
      await expect(tile(app, 'קטגוריה', 'שקיות גופיה')).toHaveAccessibleName('שקיות גופיה 9 מוצרים');
      await page.keyboard.press('Escape');
      await open(app, 'מידה');
      await tile(app, 'מידה', '50×60').click();
      await expect(page).toHaveURL(/size=50%C3%9760/);
      await expect(app.rows()).toHaveCount(1);
      // Counts follow: no vest bag is 50×60, and the 50×60 bag is low, not out.
      // Sizes still count by the other facets, so another size can be added.
      await tile(app, 'מידה', '75×90').click();
      await page.keyboard.press('Escape');
      await open(app, 'קטגוריה');
      await expect(tile(app, 'קטגוריה', 'שקיות גופיה')).toBeDisabled();
      await page.keyboard.press('Escape');
      await open(app, 'מלאי ואתר');
      await expect(tile(app, 'מלאי ואתר', 'אזל')).toBeDisabled();
      await page.keyboard.press('Escape');
      await expect(app.rows()).toHaveCount(2);
      await page.getByRole('button', { name: 'הסר סינון: מידה: 50×60' }).click();
      await expect(app.rows()).toHaveCount(1);
      await expect(app.rows().first()).toContainText('75×90');
    });

    test('categories are icon tiles; one at a time, combining with the stock tiles (ITM-3)', async ({ app, page }) => {
      await app.goto('/items');
      await expect(page.getByRole('combobox', { name: 'קטגוריה' })).toHaveCount(0);
      await open(app, 'קטגוריה');
      await tile(app, 'קטגוריה', 'שקיות גופיה').click();
      await expect(page).toHaveURL(/category=cat-vest/);
      await expect(app.rows()).toHaveCount(9);
      await expect(tile(app, 'קטגוריה', 'שקיות גופיה')).toHaveAttribute('aria-pressed', 'true');
      await page.keyboard.press('Escape');
      await expect(page.getByRole('button', { name: 'הסר סינון: קטגוריה: שקיות גופיה' })).toBeVisible();
      await page.getByRole('button', { name: /^צריך להזמין/ }).click();
      await expect(app.rows()).toHaveCount(0);
      await page.getByRole('button', { name: 'הסר סינון: קטגוריה: שקיות גופיה' }).click();
      await expect(page).toHaveURL(/\/items\?stock=out%2Clow$/);
      await expect(app.rows()).toHaveCount(2);
    });

    test('the ✓ on a tile selects all of its products', async ({ app, page }) => {
      await app.goto('/items');
      await open(app, 'קטגוריה');
      await page.getByRole('group', { name: 'קטגוריה', exact: true }).getByText('שקיות גופיה').hover();
      await page.getByRole('button', { name: 'בחר את כל המוצרים: שקיות גופיה' }).click();
      await expect(page.getByRole('toolbar', { name: 'פעולות על הבחירה' })).toContainText('9 נבחרו');
      await expect(app.toast('9 מוצרים נוספו לבחירה (שקיות גופיה)')).toBeVisible();
      // Nothing was filtered: selecting is not filtering.
      await expect(app.rows()).toHaveCount(12);
    });

    test('search, chips and sort survive a reload', async ({ app, page }) => {
      await app.goto('/items');
      await open(app, 'קטגוריה');
      await page.getByRole('group', { name: 'קטגוריה', exact: true }).getByRole('button', { name: /^שקיות אשפה \d/ }).click();
      await page.keyboard.press('Escape');
      await page.getByLabel('סינון מוצרים').fill('שקית');
      await expect(page).toHaveURL(/q=/);
      await page.getByRole('columnheader', { name: 'מוצר' }).getByRole('button').click();
      await expect(page).toHaveURL(/sort=name/);
      await page.reload();
      await expect(page.getByLabel('סינון מוצרים')).toHaveValue('שקית');
      // The chip carries the selection; its tile is pressed inside the popover.
      await expect(page.locator('[data-facet-chip="קטגוריה"]')).toContainText('1');
      await open(app, 'קטגוריה');
      await expect(page.getByRole('group', { name: 'קטגוריה', exact: true }).getByRole('button', { name: /^שקיות אשפה \d/ })).toHaveAttribute('aria-pressed', 'true');
      await expect(page.getByRole('columnheader', { name: 'מוצר' })).toHaveAttribute('aria-sort', 'ascending');
      await expect(app.rows()).toHaveCount(3);
      await expect(firstName(app)).toContainText('שקית אשפה 50×60');
    });
  });

  test.describe('sorting', () => {
    test('two URL updates in the same moment both land (a filter chip and a sort click)', async ({ app, page }) => {
      await app.goto('/items');
      await expect(app.rows()).toHaveCount(12);
      // Both clicks run before React re-renders: the second update must start from the first one's URL.
      await page.evaluate(() => {
        const chip = [...document.querySelectorAll<HTMLButtonElement>('button[aria-pressed]')].find((b) =>
          b.textContent?.includes('צריך להזמין'),
        )!;
        const th = [...document.querySelectorAll('th')].find((h) => h.textContent?.trim().startsWith('מוצר'))!;
        chip.click();
        th.querySelector('button')!.click();
      });
      await expect(page).toHaveURL(/stock=out%2Clow/);
      await expect(page).toHaveURL(/sort=name/);
    });

    test('product name: ascending, then descending', async ({ app, page }) => {
      await app.goto('/items');
      const th = page.getByRole('columnheader', { name: 'מוצר' });
      await th.getByRole('button').click();
      await expect(th).toHaveAttribute('aria-sort', 'ascending');
      // Numbers inside names compare as numbers: 50×60 before 75×90 before 100×120.
      await expect(firstName(app)).toContainText('שקית אשפה 50×60');
      await expect(app.rows().nth(2)).toContainText('שקית אשפה 100×120');
      await th.getByRole('button').click();
      await expect(th).toHaveAttribute('aria-sort', 'descending');
      await expect(firstName(app)).toContainText('שקית גופיה מספר 9');
    });

    for (const col of ['במלאי', 'זמין'] as const) {
      test(`"${col}" ascending puts the empty item first`, async ({ app, page }) => {
        await app.goto('/items');
        if (col === 'במלאי') {
          // Off by default (ITM-2): turned on from the column picker.
          await page.getByRole('button', { name: 'עמודות' }).click();
          await page.getByRole('checkbox', { name: 'במלאי' }).check();
          await page.keyboard.press('Escape');
        }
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

  test.describe('columns (ITM-2)', () => {
    test('"במלאי" is hidden; "זמין" says "מתוך" only when stock is reserved', async ({ app, api, page }) => {
      api.db.items.find((i) => i.id === ID.bag7590)!.reserved = 2500;
      await app.goto('/items');
      await expect(page.getByRole('columnheader', { name: 'במלאי', exact: true })).toHaveCount(0);
      await expect(row(app, '75×90')).toContainText('מתוך 30 קר׳');
      await expect(row(app, '50×60').locator('[data-on-hand]')).toHaveCount(0);
    });

    test('the column picker hides and shows columns and remembers them', async ({ app, page }) => {
      await app.goto('/items');
      await expect(page.getByRole('columnheader', { name: 'אתר' })).toBeVisible();
      await page.getByRole('button', { name: 'עמודות' }).click();
      await page.getByRole('checkbox', { name: 'אתר' }).uncheck();
      await page.getByRole('checkbox', { name: 'משוריין' }).check();
      await page.keyboard.press('Escape');
      await expect(page.getByRole('columnheader', { name: 'אתר' })).toHaveCount(0);
      await expect(page.getByRole('columnheader', { name: 'משוריין' })).toBeVisible();
      await page.reload();
      await expect(app.rows()).toHaveCount(12);
      await expect(page.getByRole('columnheader', { name: 'אתר' })).toHaveCount(0);
      await expect(page.getByRole('columnheader', { name: 'משוריין' })).toBeVisible();
    });
  });

  test('product thumbnails are coloured by color_hex with a size tag (ITM-5)', async ({ app, api }) => {
    api.db.items.find((i) => i.id === ID.bag5060)!.spec.color_hex = '#1f5fa8';
    await app.goto('/items');
    const thumb = row(app, '50×60').locator('[data-thumb]');
    // The row already prints the size: the thumbnail is one uniform tile with no caption.
    await expect(thumb.locator('[data-size-tag]')).toHaveCount(0);
    await expect(thumb.locator('svg g').first()).toHaveAttribute('style', /color: (rgb\(31, 95, 168\)|#1f5fa8)/);
    await expect(thumb.locator('svg')).toHaveAttribute('width', '40');
  });

  test('CSV export (in ⋯) downloads every row with a BOM', async ({ app, page }) => {
    await app.goto('/items');
    await expect(app.rows()).toHaveCount(12);
    await page.getByRole('button', { name: 'פעולות נוספות' }).click();
    const { file, text } = await app.csv(() => page.getByRole('menuitem', { name: 'ייצוא CSV' }).click());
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
    await expect(page.getByText('אין מוצר שמתאים ל„zzz”')).toBeVisible();
    await page.getByRole('button', { name: 'פעולות נוספות' }).click();
    await expect(page.getByRole('menuitem', { name: 'ייצוא CSV' })).toHaveAttribute('aria-disabled', 'true');
  });

  test('"מוצר חדש" opens the form', async ({ app, page }) => {
    await app.goto('/items');
    await page.getByRole('button', { name: 'מוצר חדש' }).click();
    await expect(page).toHaveURL(/\/items\/new$/);
  });

  // The list's pages and the palette's catalog; 6 failures cover both, with retries. The
  // "runs out soon" strip (`stock_state=ok`) and the reorder count are left to load.
  const listLoad = (c: { query: Record<string, string> }) => !c.query.below_reorder_point && !c.query.stock_state;
  test('a failed load shows the error; "נסה שוב" reloads', async ({ app, api, page }) => {
    api.failNext({ method: 'GET', path: '/items', status: 503, times: 6, when: listLoad, body: problem(503, 'server.unavailable', 'השירות לא זמין') });
    await app.goto('/items');
    await expect(page.getByRole('alert')).toContainText('השירות לא זמין', { timeout: 15_000 });
    await page.getByRole('button', { name: 'נסה שוב' }).click();
    await expect(app.rows()).toHaveCount(12);
  });

  test('offline: says the server is unreachable', async ({ app, api, page }) => {
    api.failNext({ method: 'GET', path: '/items', status: 0, times: 6, when: listLoad });
    await app.goto('/items');
    await expect(page.getByRole('alert')).toContainText('אין חיבור לשרת', { timeout: 15_000 });
  });

  test.describe('row actions and selection (ITM-4)', () => {
    const quick: [string, (id: string) => RegExp][] = [
      ['קבלה', (id) => new RegExp(`/receipts/new\\?items=${id}$`)],
      ['משלוח', (id) => new RegExp(`/shipments/new\\?items=${id}$`)],
      ['התאמה', (id) => new RegExp(`/adjustments/new\\?items=${id}$`)],
    ];
    for (const [label, url] of quick) {
      test(`hover "${label}" opens a new document with the item`, async ({ app, page }) => {
        await app.goto('/items');
        const r = row(app, '75×90');
        await r.hover();
        await r.getByRole('button', { name: label, exact: true }).click();
        await expect(page).toHaveURL(url(ID.bag7590));
      });
    }

    test('the receipt arrives with the item on its line', async ({ app, page }) => {
      await app.goto('/items');
      const r = row(app, '75×90');
      await r.hover();
      await r.getByRole('button', { name: 'קבלה', exact: true }).click();
      await expect(page.getByRole('button', { name: /^מוצר: שקית אשפה 75×90/ })).toBeVisible();
    });

    test('select two → "צור קבלה" prefills both', async ({ app, page }) => {
      await app.goto('/items');
      await page.getByRole('checkbox', { name: 'בחר שקית אשפה 75×90 ס״מ' }).check();
      await page.getByRole('checkbox', { name: 'בחר שקית אשפה 50×60 ס״מ' }).check();
      const bar = page.getByRole('toolbar', { name: 'פעולות על הבחירה' });
      await expect(bar).toContainText('2 נבחרו');
      await bar.getByRole('button', { name: 'צור קבלה' }).click();
      await expect(page).toHaveURL(new RegExp(`/receipts/new\\?items=(${ID.bag5060},${ID.bag7590}|${ID.bag7590},${ID.bag5060})$`));
      await expect(app.heading()).toHaveText('קבלת סחורה חדשה');
      await expect(app.rows()).toHaveCount(2);
    });

    test('"השבת" deactivates at once and "בטל" brings them back', async ({ app, api, page }) => {
      await app.goto('/items');
      await page.getByRole('checkbox', { name: 'בחר שקית גופיה מספר 8' }).check();
      await page.getByRole('checkbox', { name: 'בחר שקית גופיה מספר 9' }).check();
      await page.getByRole('toolbar', { name: 'פעולות על הבחירה' }).getByRole('button', { name: 'השבת' }).click();
      await expect(app.toast('2 מוצרים הושבתו')).toBeVisible();
      await expect(app.rows()).toHaveCount(10);
      expect(api.callsTo('PATCH', '/items/item-vest-8')[0]!.body).toMatchObject({ is_active: false });
      await expect(page.getByRole('toolbar', { name: 'פעולות על הבחירה' })).toHaveCount(0);
      await app.toast('2 מוצרים הושבתו').getByRole('button', { name: 'בטל' }).click();
      await expect(app.toast('המוצרים הוחזרו לפעילות')).toBeVisible();
      await expect(app.rows()).toHaveCount(12);
      expect(api.db.items.find((i) => i.id === 'item-vest-9')!.is_active).toBe(true);
    });

    test('"פרסם באתר" publishes the unpublished ones, with undo', async ({ app, api, page }) => {
      await app.goto('/items');
      await page.getByRole('checkbox', { name: 'בחר שקית אשפה 75×90 ס״מ' }).check();
      await page.getByRole('checkbox', { name: 'בחר שקית אשפה 50×60 ס״מ' }).check();
      await page.getByRole('toolbar', { name: 'פעולות על הבחירה' }).getByRole('button', { name: 'פרסם באתר' }).click();
      await expect(app.toast('מוצר אחד פורסם באתר')).toBeVisible();
      expect(api.callsTo('POST', `/items/${ID.bag5060}/publish`)).toHaveLength(1);
      expect(api.callsTo('POST', `/items/${ID.bag7590}/publish`)).toHaveLength(0);
      await app.toast('מוצר אחד פורסם באתר').getByRole('button', { name: 'בטל' }).click();
      await expect.poll(() => api.db.items.find((i) => i.id === ID.bag5060)!.is_published).toBe(false);
    });

    test('"ייצוא" exports only the selected rows', async ({ app, page }) => {
      await app.goto('/items');
      await page.getByRole('checkbox', { name: 'בחר שקית אשפה 50×60 ס״מ' }).check();
      const { text } = await app.csv(() => page.getByRole('toolbar', { name: 'פעולות על הבחירה' }).getByRole('button', { name: 'ייצוא' }).click());
      const lines = text.slice(1).split('\r\n');
      expect(lines).toHaveLength(2);
      expect(lines[1]).toMatch(/^BAG-50x60-18,/);
    });

    test('the product icon is the checkbox; Shift-click selects a range (ITM-8)', async ({ app, page }) => {
      await app.goto('/items');
      await app.rows().nth(2).getByRole('checkbox').click();
      await app.rows().nth(5).getByRole('checkbox').click({ modifiers: ['Shift'] });
      await expect(page.getByRole('toolbar', { name: 'פעולות על הבחירה' })).toContainText('4 נבחרו');
      await expect(app.rows().nth(4).getByRole('checkbox')).toHaveAttribute('aria-checked', 'true');
      // Selecting does not open the preview.
      await expect(preview(app)).toHaveCount(0);
    });

    test('X toggles the focused row; select-all takes every row', async ({ app, page }) => {
      await app.goto('/items');
      await app.rows().first().focus();
      await page.keyboard.press('x');
      await expect(page.getByRole('toolbar', { name: 'פעולות על הבחירה' })).toContainText('שורה אחת נבחרה');
      await page.getByRole('checkbox', { name: 'בחר הכול' }).check();
      await expect(page.getByRole('toolbar', { name: 'פעולות על הבחירה' })).toContainText('12 נבחרו');
      await page.getByRole('button', { name: 'בטל בחירה' }).click();
      await expect(page.getByRole('toolbar', { name: 'פעולות על הבחירה' })).toHaveCount(0);
    });
  });

  test.describe('saved views (ITM-6)', () => {
    test('save the current filters as a chip; it survives a reload and restores the view', async ({ app, page }) => {
      await app.goto('/items?filter=low&category=cat-trash');
      await page.getByRole('button', { name: 'שמור תצוגה' }).click();
      await expect(page.getByLabel('שם התצוגה')).toHaveValue('שקיות אשפה · צריך להזמין');
      await page.getByRole('button', { name: 'שמור', exact: true }).click();
      const views = page.getByRole('group', { name: 'תצוגות שמורות' });
      await expect(views.getByRole('button', { name: 'שקיות אשפה · צריך להזמין', exact: true })).toHaveAttribute('aria-pressed', 'true');
      await expect(page.getByRole('button', { name: 'שמור תצוגה' })).toHaveCount(0);

      await page.goto('/items');
      await expect(app.rows()).toHaveCount(12);
      await views.getByRole('button', { name: 'שקיות אשפה · צריך להזמין', exact: true }).click();
      await expect(page).toHaveURL(/filter=low/);
      await expect(page).toHaveURL(/category=cat-trash/);
      await expect(app.rows()).toHaveCount(2);
      // Pressing the active view again leaves it.
      await views.getByRole('button', { name: 'שקיות אשפה · צריך להזמין', exact: true }).click();
      await expect(page).toHaveURL(/\/items$/);
    });

    test('a view is deleted with undo', async ({ app, page }) => {
      await page.addInitScript(() =>
        localStorage.setItem('pplus.items.views.v1', JSON.stringify([{ id: 'v1', name: 'מפורסמים', params: { filter: 'published' } }])),
      );
      await app.goto('/items');
      const views = page.getByRole('group', { name: 'תצוגות שמורות' });
      await views.getByRole('button', { name: 'מחק תצוגה: מפורסמים' }).click();
      await expect(views).toHaveCount(0);
      await app.toast('התצוגה „מפורסמים” נמחקה').getByRole('button', { name: 'בטל' }).click();
      await expect(views.getByRole('button', { name: 'מפורסמים', exact: true })).toBeVisible();
    });
  });

  test('no camera scan button where BarcodeDetector is missing', async ({ app, page }) => {
    await page.addInitScript(() => delete (window as { BarcodeDetector?: unknown }).BarcodeDetector);
    await app.goto('/items');
    await expect(app.rows()).toHaveCount(12);
    await expect(page.getByRole('button', { name: 'סריקת ברקוד במצלמה' })).toHaveCount(0);
  });

  test.describe('preview pane (ITM-1)', () => {
    test('closed by default; a row click opens it, Esc closes it', async ({ app, page }) => {
      await app.goto('/items');
      await expect(app.rows()).toHaveCount(12);
      await expect(preview(app)).toHaveCount(0);
      await app.rows().nth(1).getByText('נמוך').click();
      await expect(page).toHaveURL(new RegExp(`sel=${ID.bag5060}`));
      await expect(preview(app).getByRole('heading', { level: 2 })).toHaveText('שקית אשפה 50×60 ס״מ');
      await expect(app.rows().nth(1)).toHaveAttribute('data-active', 'true');
      const box = await page.locator('aside').filter({ has: preview(app) }).boundingBox();
      expect(Math.round(box!.width)).toBe(400);
      await page.keyboard.press('Escape');
      await expect(preview(app)).toHaveCount(0);
      await expect(page).toHaveURL(/\/items$/);
    });

    test('Space on a focused row toggles its preview', async ({ app, page }) => {
      await app.goto('/items');
      await app.rows().first().focus();
      await page.keyboard.press(' ');
      await expect(preview(app).getByRole('heading', { level: 2 })).toHaveText('שקית אשפה 100×120 ס״מ');
      await page.keyboard.press(' ');
      await expect(preview(app)).toHaveCount(0);
    });

    test('the name link selects instead of navigating', async ({ app, page }) => {
      await app.goto('/items');
      await page.getByRole('link', { name: 'שקית אשפה 75×90 ס״מ' }).first().click();
      await expect(page).toHaveURL(new RegExp(`/items\\?sel=${ID.bag7590}$`));
    });

    test('opening an item hands the filtered, sorted list to the item page (ITEM-5)', async ({ app, page }) => {
      await app.goto('/items?filter=low');
      await expect(app.rows()).toHaveCount(2);
      await app.rows().nth(1).getByText('נמוך').dblclick();
      await expect(page).toHaveURL(new RegExp(`/items/${ID.bag5060}$`));
      const list = await page.evaluate(() => JSON.parse(sessionStorage.getItem('pplus.items.nav.v1') ?? 'null'));
      expect(list).toEqual({ ids: [ID.bag100, ID.bag5060], from: '/items?filter=low' });
    });

    test('double-click opens the item', async ({ app, page }) => {
      await app.goto('/items');
      await app.rows().nth(1).getByText('נמוך').dblclick();
      await expect(page).toHaveURL(new RegExp(`/items/${ID.bag5060}$`));
    });

    test('J/K and arrows move focus, the open pane follows; Enter opens', async ({ app, page }) => {
      await app.goto(`/items?sel=${ID.bag100}`);
      await app.rows().first().focus();
      await page.keyboard.press('j');
      await expect(app.rows().nth(1)).toBeFocused();
      await expect(page).toHaveURL(new RegExp(`sel=${ID.bag5060}`));
      await page.keyboard.press('ArrowDown');
      await expect(app.rows().nth(2)).toBeFocused();
      await page.keyboard.press('k');
      await expect(app.rows().nth(1)).toBeFocused();
      await page.keyboard.press('ArrowUp');
      await expect(app.rows().nth(0)).toBeFocused();
      await expect(preview(app).getByRole('heading', { level: 2 })).toHaveText('שקית אשפה 100×120 ס״מ');
      await page.keyboard.press('Enter');
      await expect(page).toHaveURL(new RegExp(`/items/${ID.bag100}$`));
    });

    test('an open pane is remembered: back on the list it reopens on the same item', async ({ app, page }) => {
      await app.goto('/items');
      await app.rows().nth(1).getByText('נמוך').click();
      await expect(preview(app)).toBeVisible();
      await page.goto('/today');
      await page.goto('/items');
      await expect(page).toHaveURL(new RegExp(`sel=${ID.bag5060}`));
      await expect(preview(app).getByRole('heading', { level: 2 })).toHaveText('שקית אשפה 50×60 ס״מ');
      // Closed stays closed.
      await page.getByRole('button', { name: 'סגור תצוגה מקדימה' }).click();
      await expect(preview(app)).toHaveCount(0);
      await page.reload();
      await expect(app.rows()).toHaveCount(12);
      await expect(preview(app)).toHaveCount(0);
    });

    test('the pane is resizable from its edge and keeps the width', async ({ app, page }) => {
      await app.goto(`/items?sel=${ID.bag7590}`);
      const handle = page.getByRole('separator', { name: 'רוחב התצוגה המקדימה' });
      await expect(handle).toHaveAttribute('aria-valuenow', '400');
      await handle.focus();
      await page.keyboard.press('ArrowLeft');
      await page.keyboard.press('ArrowLeft');
      await expect(handle).toHaveAttribute('aria-valuenow', '432');
      await page.reload();
      await expect(page.getByRole('separator', { name: 'רוחב התצוגה המקדימה' })).toHaveAttribute('aria-valuenow', '432');
    });

    test('preview shows figures, cover and recent moves', async ({ app }) => {
      await app.goto(`/items?sel=${ID.bag7590}`);
      const p = preview(app);
      await expect(p).toContainText('שקיות אשפה');
      await expect(p).toContainText('BAG-75x90-28-LD');
      await expect(p).toContainText('באתר');
      await expect(p).toContainText('90 ימים');
      await expect(p).toContainText('10 קרטונים');
      await expect(p.getByRole('listitem')).toHaveCount(3);
    });

    const actions: [string, (id: string) => RegExp][] = [
      ['כרטיס מלא', (id) => new RegExp(`/items/${id}$`)],
      ['קבלה', (id) => new RegExp(`/receipts/new\\?items=${id}$`)],
      ['משלוח', (id) => new RegExp(`/shipments/new\\?items=${id}$`)],
      ['תקן יתרה', (id) => new RegExp(`/adjustments/new\\?items=${id}$`)],
    ];
    for (const [label, url] of actions) {
      test(`preview "${label}"`, async ({ app, page }) => {
        await app.goto(`/items?sel=${ID.bag7590}`);
        await preview(app).getByRole('button', { name: label, exact: true }).click();
        await expect(page).toHaveURL(url(ID.bag7590));
      });
    }

    test('preview title links to the item', async ({ app, page }) => {
      await app.goto(`/items?sel=${ID.bag7590}`);
      await preview(app).getByRole('link', { name: 'שקית אשפה 75×90 ס״מ' }).click();
      await expect(page).toHaveURL(new RegExp(`/items/${ID.bag7590}$`));
    });

    test('a preview move links to its document', async ({ app, api, page }) => {
      await app.goto(`/items?sel=${ID.bag7590}`);
      await preview(app).getByRole('link', { name: 'מרכז רפואי שיבא' }).click();
      const id = api.db.docs.find((d) => d.display_number === 'SHP-000002')!.id;
      await expect(page).toHaveURL(new RegExp(`/documents/${id}$`));
    });
  });

  test.describe('laptop width (< 1280 px): the preview is a drawer', () => {
    test.use({ viewport: { width: 1100, height: 900 } });

    test('row click opens the drawer over the list; Esc closes; Enter opens the item', async ({ app, page }) => {
      await app.goto('/items');
      await app.rows().nth(1).getByText('נמוך').click();
      const drawer = app.dialog('תצוגה מקדימה של המוצר');
      await expect(drawer).toBeVisible();
      await expect(drawer.getByRole('article').getByRole('heading', { level: 2 })).toHaveText('שקית אשפה 50×60 ס״מ');
      await page.keyboard.press('Escape');
      await expect(drawer).toHaveCount(0);
      await expect(page).toHaveURL(/\/items$/);
      await app.rows().first().focus();
      await page.keyboard.press('Enter');
      await expect(page).toHaveURL(new RegExp(`/items/${ID.bag100}$`));
    });

    test('the drawer\'s X closes it', async ({ app }) => {
      await app.goto(`/items?sel=${ID.bag7590}`);
      await app.dialog('תצוגה מקדימה של המוצר').getByRole('button', { name: 'סגור תצוגה מקדימה' }).click();
      await expect(app.dialog('תצוגה מקדימה של המוצר')).toHaveCount(0);
    });
  });
});
