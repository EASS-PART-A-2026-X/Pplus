import type { CDPSession, Locator, Page } from '@playwright/test';
import { expect, test } from '../fixtures';

// Drives the 3D map, which GPU-less CI runners draw on the CPU: these tests get three times the timeout.
test.slow();

/*
 * The warehouse map on a phone (Pixel 7, touch). Touch is driven through the browser's own touch
 * emulation (CDP Input.dispatchTouchEvent), so multi-finger gestures arrive as real pointer events.
 * The map behaves like a map app: one finger pans (and glides on), pinch zooms, twist turns, two
 * fingers sliding up tilt, double tap zooms in, two-finger tap zooms out, a tap selects, a long
 * press starts multi-select.
 */
type Pt = { x: number; y: number };

async function touch(cdp: CDPSession, type: 'touchStart' | 'touchMove' | 'touchEnd', pts: Pt[]) {
  await cdp.send('Input.dispatchTouchEvent', {
    type,
    touchPoints: type === 'touchEnd' ? [] : pts.map((p, id) => ({ x: p.x, y: p.y, id })),
  });
}

/** Fingers from `from` to `to` (same count), in steps, then released. */
async function gesture(cdp: CDPSession, from: Pt[], to: Pt[], steps = 10) {
  await touch(cdp, 'touchStart', from);
  for (let i = 1; i <= steps; i++)
    await touch(
      cdp,
      'touchMove',
      from.map((f, k) => ({ x: f.x + ((to[k]!.x - f.x) * i) / steps, y: f.y + ((to[k]!.y - f.y) * i) / steps })),
    );
  await touch(cdp, 'touchEnd', []);
}

async function centre(l: Locator): Promise<Pt> {
  const b = (await l.boundingBox())!;
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
}

/** Waits until the camera is still (a label stops moving), then returns that label's centre. */
async function settled(page: Page, name: string): Promise<Pt> {
  const l = page.locator('.wh-rack', { hasText: name });
  let prev = await centre(l);
  await expect
    .poll(async () => {
      await page.waitForTimeout(120);
      const now = await centre(l);
      const d = Math.hypot(now.x - prev.x, now.y - prev.y);
      prev = now;
      return d;
    })
    .toBeLessThan(0.5);
  return prev;
}

const dist = (a: Pt, b: Pt) => Math.hypot(a.x - b.x, a.y - b.y);

/**
 * Opens the map (full-window on a phone); `mid` is the middle of the floor the widgets leave free.
 * The gestures below are about the 3D camera, so the view is set to 3D (a phone opens from above).
 */
async function open(page: Page, app: { goto: (p: string) => Promise<void> }) {
  await page.addInitScript(() => localStorage.setItem('pplus.warehouse.view.v1', '3d'));
  await app.goto('/warehouse');
  await expect(page.locator('.wh-full')).toBeVisible();
  await expect(page.locator('.wh-rack', { hasText: 'A-04' })).toBeVisible();
  const cdp = await page.context().newCDPSession(page);
  await settled(page, 'A-04');
  const top = (await page.locator('.wh-m-top').boundingBox())!;
  const sheet = (await page.getByRole('complementary', { name: 'פרטים' }).boundingBox())!;
  const vw = page.viewportSize()!.width;
  const mid = { x: vw / 2, y: (top.y + top.height + sheet.y) / 2 };
  return { cdp, mid, sheetTop: sheet.y };
}

test.describe('warehouse map on a phone', () => {
  test('opens full-window like a map app: slim bar and chips, tools in the menu, no sideways scroll', async ({ app, page }, info) => {
    await app.goto('/warehouse');
    await expect(page.locator('canvas.wh-canvas')).toBeVisible();
    await expect(page.locator('.wh-full')).toBeVisible();
    const vp = page.viewportSize()!;
    const vw = vp.width;
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(vw);
    // The map's own controls stay in a slim band at the top: most of the screen is floor.
    const top = (await page.locator('.wh-m-top').boundingBox())!;
    expect(top.y + top.height).toBeLessThan(vp.height * 0.16);
    // Tools wait in the menu (building too, since a phone can edit); the details sheet waits at the bottom.
    await expect(page.getByRole('button', { name: 'ערוך פריסה' })).toBeHidden();
    await expect(page.getByRole('button', { name: 'תפריט המפה' })).toBeVisible();
    for (const name of ['הצג את כל המחסן', 'בחירה מרובה', 'תפריט המפה', 'הסתר את הפקדים']) {
      const b = (await page.getByRole('button', { name, exact: true }).boundingBox())!;
      expect(b.x).toBeGreaterThanOrEqual(0);
      expect(b.x + b.width).toBeLessThanOrEqual(vw);
      expect(b.width).toBeGreaterThanOrEqual(44); // a finger-sized target
    }
    await page.screenshot({ path: info.outputPath('mobile-map.png') });
  });

  test('one finger pans the map under the finger', async ({ app, page }) => {
    const { cdp, mid } = await open(page, app);
    const before = await settled(page, 'A-04');
    await gesture(cdp, [mid], [{ x: mid.x - 80, y: mid.y + 40 }], 12);
    const after = await settled(page, 'A-04');
    // Moves with the finger (a little more is the glide after release).
    expect(after.x - before.x).toBeLessThan(-60);
    expect(after.y - before.y).toBeGreaterThan(25);
  });

  test('pinch zooms in and out around the fingers', async ({ app, page }) => {
    const { cdp, mid } = await open(page, app);
    const span0 = dist(await settled(page, 'A-02'), await settled(page, 'B-02'));
    const near = [{ x: mid.x - 30, y: mid.y }, { x: mid.x + 30, y: mid.y }];
    const far = [{ x: mid.x - 110, y: mid.y }, { x: mid.x + 110, y: mid.y }];
    await gesture(cdp, near, far);
    const span1 = dist(await settled(page, 'A-02'), await settled(page, 'B-02'));
    expect(span1).toBeGreaterThan(span0 * 1.6);
    await gesture(cdp, far, near);
    const span2 = dist(await settled(page, 'A-02'), await settled(page, 'B-02'));
    expect(span2).toBeLessThan(span1 * 0.7);
  });

  test('twisting two fingers turns the floor the same way', async ({ app, page }) => {
    const { cdp, mid } = await open(page, app);
    const angle = async () => {
      const a = await settled(page, 'A-02');
      const b = await settled(page, 'B-02');
      return Math.atan2(b.y - a.y, b.x - a.x);
    };
    const a0 = await angle();
    const r = 70;
    const turn = 0.5; // radians, clockwise on screen
    const at = (t: number): Pt[] => [
      { x: mid.x - r * Math.cos(t), y: mid.y - r * Math.sin(t) },
      { x: mid.x + r * Math.cos(t), y: mid.y + r * Math.sin(t) },
    ];
    await touch(cdp, 'touchStart', at(0));
    for (let i = 1; i <= 12; i++) await touch(cdp, 'touchMove', at((turn * i) / 12));
    await touch(cdp, 'touchEnd', []);
    let d = (await angle()) - a0;
    if (d > Math.PI) d -= 2 * Math.PI;
    if (d < -Math.PI) d += 2 * Math.PI;
    expect(d).toBeGreaterThan(0.2); // clockwise, like the fingers
  });

  test('two fingers sliding up tilt the view towards the horizon', async ({ app, page }) => {
    const { cdp, mid } = await open(page, app);
    const gap0 = (await settled(page, 'A-05')).y - (await settled(page, 'A-01')).y;
    await gesture(
      cdp,
      [{ x: mid.x - 60, y: mid.y + 60 }, { x: mid.x + 60, y: mid.y + 60 }],
      [{ x: mid.x - 60, y: mid.y - 60 }, { x: mid.x + 60, y: mid.y - 60 }],
      12,
    );
    const gap1 = (await settled(page, 'A-05')).y - (await settled(page, 'A-01')).y;
    // Looking flatter, rows behind each other crowd together on screen.
    // (The phone's home view now frames the whole floor width, so the camera is farther and perspective weaker: ~12% rather than ~20%.)
    expect(gap1).toBeLessThan(gap0 * 0.92);
  });

  test('double tap zooms in; two-finger tap zooms out', async ({ app, page }) => {
    const { cdp, mid } = await open(page, app);
    const span = async () => dist(await settled(page, 'A-02'), await settled(page, 'B-02'));
    const s0 = await span();
    // Both taps are sent at once, not each after the last was handled: on a slow machine (a GPU-less CI
    // runner drawing the map on the CPU) waiting for each one would stretch them past a double tap's 320 ms.
    await Promise.all([touch(cdp, 'touchStart', [mid]), touch(cdp, 'touchEnd', []), touch(cdp, 'touchStart', [mid]), touch(cdp, 'touchEnd', [])]);
    const s1 = await span();
    expect(s1).toBeGreaterThan(s0 * 1.5);
    await touch(cdp, 'touchStart', [{ x: mid.x - 40, y: mid.y }, { x: mid.x + 40, y: mid.y }]);
    await touch(cdp, 'touchEnd', []);
    const s2 = await span();
    expect(s2).toBeLessThan(s1 * 0.8);
  });

  test('a tap selects a rack; a long press starts multi-select and taps add racks', async ({ app, page }, info) => {
    const { cdp } = await open(page, app);
    const panel = page.getByRole('complementary', { name: 'פרטים' });
    // A rack's label sits just above it: touch the rack itself, a little below the label.
    const below = (p: Pt): Pt => ({ x: p.x, y: p.y + 30 });
    await touch(cdp, 'touchStart', [below(await settled(page, 'A-04'))]);
    await touch(cdp, 'touchEnd', []);
    // Choosing something opens the details sheet from the bottom.
    await expect(panel.getByRole('heading', { level: 2 }).first()).toHaveText(/A-04/);
    const sheetTop = (await panel.boundingBox())!.y;

    await page.waitForTimeout(400); // not a double tap
    // The back row stays in view above the sheet (the sheet covers the map, it does not move it).
    const a1 = await settled(page, 'A-01');
    expect(a1.y + 30).toBeLessThan(sheetTop);
    await touch(cdp, 'touchStart', [below(a1)]);
    await page.waitForTimeout(700);
    await touch(cdp, 'touchEnd', []);
    const chip = page.getByRole('status', { name: 'מצב בחירה מרובה' });
    await expect(chip).toContainText('2 מדפים נבחרו');
    const group = page.getByRole('region', { name: 'המדפים שנבחרו' });
    await expect(group).toContainText('2 מדפים נבחרו');

    await page.waitForTimeout(400);
    const a2 = await settled(page, 'A-02');
    // The tap centred A-04 above the sheet, so it now stands right in front of A-02: touch A-02 just
    // under its label, above A-04.
    await touch(cdp, 'touchStart', [{ x: a2.x, y: a2.y + 12 }]);
    await touch(cdp, 'touchEnd', []);
    await expect(group).toContainText('3 מדפים נבחרו');
    await expect(group.getByRole('list', { name: 'המדפים בבחירה' }).getByRole('listitem')).toHaveCount(3);
    await page.screenshot({ path: info.outputPath('mobile-multiselect.png') });

    // Pinching while in select mode still zooms (it is not taken as a box).
    const before = dist(await settled(page, 'A-02'), await settled(page, 'A-01'));
    // Between the racks and the select-mode chip that sits above the sheet; the first finger lands
    // on a rack, which must not toggle it.
    const chipTop = (await chip.boundingBox())!.y;
    const m = { x: a2.x, y: Math.min(a2.y + 40, (a2.y + chipTop) / 2) };
    await gesture(cdp, [{ x: m.x - 30, y: m.y }, { x: m.x + 30, y: m.y }], [{ x: m.x - 50, y: m.y }, { x: m.x + 50, y: m.y }]);
    const after = dist(await settled(page, 'A-02'), await settled(page, 'A-01'));
    expect(after).toBeGreaterThan(before * 1.3);
    await expect(group).toContainText('3 מדפים נבחרו');

    await chip.getByRole('button', { name: 'סיום' }).click();
    await expect(chip).toHaveCount(0);
    // The pinch folded the sheet to peek (moving the map does); open it to reach the group's actions.
    await page.getByRole('button', { name: 'פתח את לוח הפרטים' }).click();
    await group.getByRole('button', { name: 'נקה את הבחירה' }).click();
    await expect(group).toHaveCount(0);
  });

  test('the details sheet opens and folds at the bottom; leaving full-window shows the page', async ({ app, page }, info) => {
    await app.goto('/warehouse');
    await expect(page.locator('.wh-rack', { hasText: 'A-01' })).toBeVisible();
    const vp = page.viewportSize()!;
    const panel = page.getByRole('complementary', { name: 'פרטים' });
    await panel.getByRole('button', { name: 'פתח את לוח הפרטים' }).click();
    await expect(panel).toContainText('תפוסה');
    // Half way up: the top of the sheet is about the middle of the screen.
    await expect.poll(async () => Math.abs((await panel.boundingBox())!.y - vp.height / 2)).toBeLessThan(2);
    await page.screenshot({ path: info.outputPath('mobile-sheet.png') });
    await panel.getByRole('button', { name: 'מזער את לוח הפרטים' }).click();
    await expect.poll(async () => (await panel.boundingBox())!.y).toBeGreaterThan(vp.height - 90);
    // The building tools are in the menu.
    await page.getByRole('button', { name: 'תפריט המפה' }).click();
    await expect(page.getByRole('button', { name: 'ערוך פריסה' })).toBeVisible();
    await page.getByRole('button', { name: 'צא ממסך מלא' }).click();
    await expect(page.locator('.wh-full')).toHaveCount(0);
    await expect(app.heading()).toHaveText('מפת המחסן');
    await expect(page.getByRole('button', { name: 'ערוך פריסה' })).toBeVisible();
  });

  test('picking: opens from above, search sits on top, the found cells are a list in the bottom sheet', async ({ app, page }, info) => {
    await app.goto('/warehouse');
    await expect(page.locator('.wh-rack', { hasText: 'A-01' })).toBeVisible();
    await expect(page.getByRole('radio', { name: 'מבט־על' })).toHaveAttribute('aria-checked', 'true');
    const search = page.getByRole('combobox', { name: /איפה המוצר/ });
    const sb = (await search.boundingBox())!;
    expect(sb.y).toBeLessThan(page.viewportSize()!.height * 0.25);
    await search.fill('bag-50');
    await page.getByRole('option').filter({ hasText: 'BAG-50x60' }).click();
    const panel = page.getByRole('complementary', { name: 'פרטים' });
    const list = panel.getByRole('list', { name: 'התאים של המוצר' });
    await expect(list.getByRole('button')).toHaveCount(2);
    await expect(panel).toContainText('2 תאים · ≈ 50');
    await expect.poll(async () => (await panel.boundingBox())!.y).toBeGreaterThanOrEqual(page.viewportSize()!.height * 0.49);
    await page.screenshot({ path: info.outputPath('mobile-found.png') });
    // A cell opens its contents and actions; a phone can build too, so changing its item is there.
    await list.getByRole('button', { name: /A-01-1-01/ }).click();
    await expect(panel.getByRole('heading', { level: 2 })).toHaveText('A-01-1-01');
    await expect(panel.getByRole('link', { name: 'התאמת מלאי' })).toBeVisible();
    await expect(panel.getByRole('button', { name: 'שנה את השיבוץ' })).toBeVisible();
    await expect(panel.getByRole('button', { name: 'בחירת כמה תאים' })).toBeVisible();
  });
});
