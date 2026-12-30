import AxeBuilder from '@axe-core/playwright';
import type { CDPSession, Locator, Page } from '@playwright/test';
import { expect, test } from '../fixtures';

// Drives the 3D map, which GPU-less CI runners draw on the CPU: these tests get three times the timeout.
test.slow();

/*
 * The warehouse map's phone layout, like a map app: the map is the whole screen; a slim bar with the
 * menu and search, a row of chips, round buttons and a bottom sheet (peek / half / full) float over
 * it. Checked at the two common phone sizes. Touch goes through CDP so it arrives as real pointers.
 */
type Pt = { x: number; y: number };
const SIZES = [
  { width: 375, height: 667 },
  { width: 390, height: 844 },
];

async function touch(cdp: CDPSession, type: 'touchStart' | 'touchMove' | 'touchEnd', pts: Pt[]) {
  await cdp.send('Input.dispatchTouchEvent', {
    type,
    touchPoints: type === 'touchEnd' ? [] : pts.map((p, id) => ({ x: p.x, y: p.y, id })),
  });
}

async function drag(cdp: CDPSession, from: Pt, to: Pt, steps = 10) {
  await touch(cdp, 'touchStart', [from]);
  for (let i = 1; i <= steps; i++)
    await touch(cdp, 'touchMove', [{ x: from.x + ((to.x - from.x) * i) / steps, y: from.y + ((to.y - from.y) * i) / steps }]);
  await touch(cdp, 'touchEnd', []);
}

/**
 * A quick flick: every touch event is sent at once rather than each after the last was handled, so the
 * gesture keeps a finger's speed on a slow machine (a GPU-less CI runner drawing the map on the CPU).
 */
async function flick(cdp: CDPSession, from: Pt, to: Pt, steps = 3) {
  const moves = Array.from({ length: steps }, (_, i) => ({ x: from.x + ((to.x - from.x) * (i + 1)) / steps, y: from.y + ((to.y - from.y) * (i + 1)) / steps }));
  await Promise.all([touch(cdp, 'touchStart', [from]), ...moves.map((p) => touch(cdp, 'touchMove', [p])), touch(cdp, 'touchEnd', [])]);
}

async function centre(l: Locator): Promise<Pt> {
  const b = (await l.boundingBox())!;
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
}

/**
 * The share of the screen where the map is in sight (sampled every 6 px): a tap there lands on the
 * map itself. A chip's invisible tap margin is not chrome you can see, so it is left out.
 */
async function mapShare(page: Page) {
  return page.evaluate(() => {
    const off = document.createElement('style');
    off.textContent = '.wh-chip::after { display: none }';
    document.head.append(off);
    let on = 0;
    let n = 0;
    for (let y = 3; y < innerHeight; y += 6)
      for (let x = 3; x < innerWidth; x += 6) {
        n++;
        if (document.elementFromPoint(x, y)?.classList.contains('wh-canvas')) on++;
      }
    off.remove();
    return on / n;
  });
}

/** The sheet's visible height, once it has stopped moving. */
async function sheetVisible(page: Page) {
  const sheet = page.getByRole('complementary', { name: 'פרטים' });
  await page.waitForTimeout(320); // the 280 ms glide
  let prev = -1;
  let still = 0;
  await expect
    .poll(async () => {
      await page.waitForTimeout(80);
      const y = (await sheet.boundingBox())!.y;
      still = Math.abs(y - prev) < 0.5 ? still + 1 : 0;
      prev = y;
      return still;
    })
    .toBeGreaterThanOrEqual(2);
  return page.viewportSize()!.height - prev;
}

async function open(page: Page, app: { goto: (p: string) => Promise<void> }, size: { width: number; height: number }) {
  const errors: string[] = [];
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  page.on('pageerror', (e) => errors.push(e.message));
  await page.setViewportSize(size);
  await app.goto('/warehouse');
  await expect(page.locator('.wh-full.is-phone')).toBeVisible();
  await expect(page.locator('.wh-rack', { hasText: 'A-04' })).toBeVisible();
  await sheetVisible(page);
  return { errors, cdp: await page.context().newCDPSession(page) };
}

for (const size of SIZES) {
  test.describe(`phone map ${size.width}×${size.height}`, () => {
    test('the map is at least 80 % of the screen with the sheet at peek; every target is finger-sized', async ({ app, page }, info) => {
      const { errors } = await open(page, app, size);
      const peek = await sheetVisible(page);
      // ~80 px; a little less on a short phone.
      expect(peek).toBeGreaterThanOrEqual(size.height < 700 ? 54 : 78);
      expect(peek).toBeLessThanOrEqual(82);
      const share = await mapShare(page);
      info.annotations.push({ type: 'map share', description: `${(share * 100).toFixed(1)}%` });
      expect(share).toBeGreaterThanOrEqual(0.8);
      // Fills the screen: no sideways scroll, the stage is the whole viewport.
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(size.width);
      const stage = (await page.locator('.wh-full').boundingBox())!;
      expect(stage.width).toBe(size.width);
      expect(stage.height).toBe(size.height);
      // Slim bar, chips, round buttons: each at least 44 × 44 (chips through their padded tap area).
      for (const name of ['תפריט המפה', 'הסתר את הפקדים', 'הצג את כל המחסן', 'בחירה מרובה', 'פתח את לוח הפרטים']) {
        const b = (await page.getByRole('button', { name, exact: true }).boundingBox())!;
        expect(b.width, name).toBeGreaterThanOrEqual(44);
        expect(b.height, name).toBeGreaterThanOrEqual(44);
        expect(b.x).toBeGreaterThanOrEqual(0);
        expect(b.x + b.width).toBeLessThanOrEqual(size.width);
      }
      for (const name of ['מבט־על', 'תלת־ממד', 'מוצר', 'אזור', 'מילוי']) {
        const r = page.getByRole('radio', { name, exact: true });
        const b = (await r.boundingBox())!;
        expect(b.width, name).toBeGreaterThanOrEqual(44);
        // The visible chip is 32 px; its tap area reaches 6 px beyond it above and below (44 px).
        const reach = await r.evaluate((el) => {
          const b = el.getBoundingClientRect();
          const x = b.left + b.width / 2;
          return [b.top - 5.5, b.bottom + 5.5].every((y) => document.elementFromPoint(x, y)?.closest('[role=radio]') === el);
        });
        expect(reach, name).toBe(true);
      }
      // Pinch on the map, no +/- buttons on a phone.
      await expect(page.getByRole('button', { name: 'התקרב' })).toHaveCount(0);
      await page.screenshot({ path: info.outputPath(`peek-${size.width}.png`) });
      expect(errors).toEqual([]);
    });

    test('a tap on a rack opens the sheet half way and centres the rack above it; panning folds it back', async ({ app, page }, info) => {
      const { cdp, errors } = await open(page, app, size);
      const label = page.locator('.wh-rack', { hasText: 'B-03' });
      const at = await centre(label);
      await touch(cdp, 'touchStart', [at]); // labels let the touch through to the rack under them
      await touch(cdp, 'touchEnd', []);
      const sheet = page.getByRole('complementary', { name: 'פרטים' });
      await expect(sheet.getByRole('heading', { level: 2 }).first()).toHaveText(/B-03/);
      const half = await sheetVisible(page);
      expect(half / size.height).toBeGreaterThan(0.45);
      expect(half / size.height).toBeLessThan(0.55);
      // The rack sits in the middle of what the sheet leaves clear (below the bar and chips).
      await page.waitForTimeout(500);
      const top = (await page.locator('.wh-m-top').boundingBox())!;
      const clearTop = top.y + top.height;
      const clearBottom = size.height - half;
      const now = await centre(label);
      expect(now.y).toBeGreaterThan(clearTop);
      expect(now.y).toBeLessThan(clearBottom);
      expect(Math.abs(now.y - (clearTop + clearBottom) / 2)).toBeLessThan((clearBottom - clearTop) * 0.25);
      await page.screenshot({ path: info.outputPath(`half-${size.width}.png`) });

      // Panning the map: the sheet folds to peek, the bar slides away, and comes back on a tap.
      const mid = { x: size.width / 2, y: clearTop + 40 };
      await drag(cdp, mid, { x: mid.x - 60, y: mid.y + 30 });
      await expect(page.locator('.wh-full')).toHaveClass(/is-away/);
      expect(await sheetVisible(page)).toBeLessThan(90);
      await page.waitForTimeout(600); // not a double tap
      await touch(cdp, 'touchStart', [{ x: 30, y: clearTop + 30 }]);
      await touch(cdp, 'touchEnd', []);
      await expect(page.locator('.wh-full')).not.toHaveClass(/is-away/);
      expect(errors).toEqual([]);
    });

    test('the sheet drags between peek, half and full, and scrolling inside it never moves the map', async ({ app, page }, info) => {
      const { cdp } = await open(page, app, size);
      const head = page.getByRole('button', { name: 'פתח את לוח הפרטים' });
      const h = await centre(head);
      await drag(cdp, h, { x: h.x, y: size.height * 0.12 });
      const full = await sheetVisible(page);
      expect(full / size.height).toBeGreaterThan(0.85);
      await page.screenshot({ path: info.outputPath(`full-${size.width}.png`) });
      // Inside the sheet: wheel and finger scroll the panel, not the map.
      const rack = page.locator('.wh-rack', { hasText: 'A-01' });
      const before = await rack.evaluate((el) => el.getBoundingClientRect().toJSON());
      const body = page.locator('.wh-sheet-body');
      const b = await centre(body);
      await page.mouse.move(b.x, b.y);
      await page.mouse.wheel(0, 400);
      await drag(cdp, b, { x: b.x, y: b.y - 150 });
      await page.waitForTimeout(400);
      expect(await rack.evaluate((el) => el.getBoundingClientRect().toJSON())).toEqual(before);
      // Down to half, then a flick down to peek.
      const h2 = await centre(page.getByRole('button', { name: 'מזער את לוח הפרטים' }));
      // Dragged and held still before letting go: it stays where it was put.
      await touch(cdp, 'touchStart', [h2]);
      for (let i = 1; i <= 12; i++) await touch(cdp, 'touchMove', [{ x: h2.x, y: h2.y + ((size.height * 0.5 - h2.y) * i) / 12 }]);
      await page.waitForTimeout(150);
      await touch(cdp, 'touchEnd', []);
      expect((await sheetVisible(page)) / size.height).toBeCloseTo(0.5, 1);
      const h3 = await centre(page.getByRole('button', { name: 'מזער את לוח הפרטים' }));
      await flick(cdp, h3, { x: h3.x, y: h3.y + 90 });
      expect(await sheetVisible(page)).toBeLessThan(90);
    });

    test('one button hides every overlay and brings them back; the menu keeps the warehouse tools', async ({ app, page }, info) => {
      await open(page, app, size);
      await page.getByRole('button', { name: 'הסתר את הפקדים' }).click();
      await page.waitForTimeout(450);
      expect(await mapShare(page)).toBeGreaterThan(0.97);
      await page.screenshot({ path: info.outputPath(`bare-${size.width}.png`) });
      await page.getByRole('button', { name: 'הצג את הפקדים' }).click();
      await expect(page.getByRole('button', { name: 'תפריט המפה' })).toBeVisible();

      await page.getByRole('button', { name: 'תפריט המפה' }).click();
      const menu = page.locator('#wh-m-menu');
      await expect(menu.getByRole('tab', { name: 'מחסן ראשי' })).toBeVisible();
      await expect(menu.getByRole('button', { name: 'מחסן חדש' })).toBeVisible();
      await expect(menu.getByRole('button', { name: /פעולות על/ })).toBeVisible();
      await page.screenshot({ path: info.outputPath(`menu-${size.width}.png`) });
      await menu.getByRole('button', { name: 'צא ממסך מלא' }).click();
      await expect(page.locator('.wh-full')).toHaveCount(0);
      await expect(app.heading()).toHaveText('מפת המחסן');
    });
  });
}

test('412×915: the floor fills the space between the chips and the sheet; round buttons are named; the peek shows the utilisation', async ({ app, page }) => {
  const { errors } = await open(page, app, { width: 412, height: 915 });
  // Every round button has an accessible name, and the first run prints it beside the button
  // for six seconds: checked first, before the waits below can outlast it on a slow machine.
  const fab = page.getByRole('toolbar', { name: 'כלי המפה' });
  for (const b of await fab.getByRole('button').all()) expect(await b.getAttribute('aria-label')).toBeTruthy();
  expect(await fab.getByRole('button', { name: 'הצג את כל המחסן' }).evaluate((el) => getComputedStyle(el, '::after').content)).toContain('הצג את כל המחסן');
  await page.waitForTimeout(1200); // the camera's framing flight
  const peek = await sheetVisible(page);
  const sheetTop = 915 - peek;
  // Free space: 120 px of padding for the bar and chips, down to the sheet's peek.
  const free = sheetTop - 120;
  const { minY, maxY } = await page.evaluate(() => {
    const boxes = [...document.querySelectorAll('.wh-rack')].map((e) => e.getBoundingClientRect());
    return { minY: Math.min(...boxes.map((b) => b.top)), maxY: Math.max(...boxes.map((b) => b.bottom)) };
  });
  expect(minY).toBeGreaterThanOrEqual(120 - 20);
  expect(maxY).toBeLessThanOrEqual(sheetTop);
  // The racks alone (the floor and its walls reach further) take a large part of the free height. The
  // loading yard with its docks is framed too and the turned floor is limited by the phone's width, so the
  // racks reach ~45% (the unturned map reached about 30%); never clip the floor or the docks to push it higher.
  expect((maxY - minY) / free).toBeGreaterThanOrEqual(0.4);
  await fab.getByRole('button', { name: 'הצג את כל המחסן' }).click();
  await expect(fab).not.toHaveClass(/is-hint/);
  // The folded sheet already shows the warehouse's name and its utilisation.
  const head = page.getByRole('complementary', { name: 'פרטים' }).locator('.wh-sheet-head');
  await expect(head).toContainText('מחסן ראשי');
  await expect(head).toContainText(/תפוסה \d+%/);
  expect(await head.evaluate((el) => el.getBoundingClientRect().bottom)).toBeLessThanOrEqual(917); // within the peek, no dragging needed (sub-pixel rounding)
  expect(errors).toEqual([]);
});

test('turning the phone keeps the map filling the screen and the sheet at the bottom', async ({ app, page }) => {
  const { errors } = await open(page, app, SIZES[1]!);
  const canvas = page.locator('canvas.wh-canvas');
  // Portrait → a narrow landscape phone (still under the tablet breakpoint) → back.
  for (const size of [{ width: 740, height: 360 }, SIZES[1]!]) {
    await page.setViewportSize(size);
    await expect.poll(async () => (await canvas.boundingBox())!.width).toBe(size.width);
    expect((await canvas.boundingBox())!.height).toBe(size.height);
    const peek = await sheetVisible(page);
    expect(peek).toBeGreaterThanOrEqual(54);
    expect(peek).toBeLessThanOrEqual(82);
  }
  expect(errors).toEqual([]);
});

test('phone: the hide-all and view-angle buttons show their names; rack codes thin out at the whole-floor view; dock signs stay inside the screen', async ({ app, page }) => {
  await page.setViewportSize(SIZES[0]!);
  await app.goto('/warehouse');
  await expect(page.locator('.wh-full.is-phone')).toBeVisible();
  await expect(page.locator('.wh-rack', { hasText: 'A-04' })).toBeAttached();
  await sheetVisible(page);
  await page.waitForTimeout(1200); // the camera's framing flight
  // Visible names, not just tooltips.
  await expect(page.getByRole('button', { name: 'הסתר את הפקדים', exact: true })).toContainText('הסתר');
  // The view-angle chips stay round glyphs (the map keeps its 80 %); their names are tooltips.
  await expect(page.getByRole('radio', { name: 'מבט־על', exact: true })).toHaveAttribute('title', 'מבט־על');
  await expect(page.getByRole('radio', { name: 'תלת־ממד', exact: true })).toHaveAttribute('title', 'תלת־ממד');
  // Whole floor on a phone: only the selected rack's code shows; the others fade out.
  await expect(page.locator('.wh-labels')).toHaveClass(/is-mid/);
  const shown = await page.evaluate(
    () => [...document.querySelectorAll('.wh-rack:not(.is-active)')].filter((e) => getComputedStyle(e).opacity !== '0').length,
  );
  expect(shown).toBe(0);
  // Every ramp sign is whole inside the screen.
  const pills = await page.evaluate(() =>
    [...document.querySelectorAll('.wh-dock')].map((e) => {
      const b = e.getBoundingClientRect();
      return { left: b.left, right: b.right };
    }),
  );
  expect(pills.length).toBeGreaterThan(0);
  for (const p of pills) {
    expect(p.left).toBeGreaterThanOrEqual(0);
    expect(p.right).toBeLessThanOrEqual(375);
  }
});

for (const theme of ['light', 'dark'] as const)
  test(`no serious accessibility problems on the phone map, sheet folded and open (${theme})`, async ({ app, page }) => {
    await page.addInitScript((t) => localStorage.setItem('pplus.theme.v1', t), theme);
    await open(page, app, SIZES[0]!);
    const check = async () => {
      const res = await new AxeBuilder({ page })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
        .exclude('.wh-host')
        .exclude('[data-sonner-toaster]')
        .analyze();
      return res.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`);
    };
    expect(await check()).toEqual([]);
    await page.getByRole('button', { name: 'פתח את לוח הפרטים' }).click();
    await sheetVisible(page);
    expect(await check()).toEqual([]);
    await page.getByRole('button', { name: 'תפריט המפה' }).click();
    expect(await check()).toEqual([]);
  });
