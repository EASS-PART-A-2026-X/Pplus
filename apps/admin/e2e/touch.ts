import type { CDPSession, Locator, Page } from '@playwright/test';
import { expect } from './fixtures';

/* Touch on the warehouse map, through the browser's own touch emulation (CDP), so it arrives as real pointers. */

export type Pt = { x: number; y: number };

export async function touch(cdp: CDPSession, type: 'touchStart' | 'touchMove' | 'touchEnd', pts: Pt[]) {
  await cdp.send('Input.dispatchTouchEvent', {
    type,
    touchPoints: type === 'touchEnd' ? [] : pts.map((p, id) => ({ x: p.x, y: p.y, id })),
  });
}

/**
 * A quick tap with one finger or more. Down and up are sent at once: waiting for the page to handle the
 * down first keeps the finger on the glass meanwhile, and on a slow machine (a GPU-less CI runner drawing
 * the map on the CPU) that outlasts the map's 400 ms tap limit, so it is no longer a tap.
 */
export async function tap(cdp: CDPSession, ...fingers: Pt[]) {
  await Promise.all([touch(cdp, 'touchStart', fingers), touch(cdp, 'touchEnd', [])]);
}

export async function centre(l: Locator): Promise<Pt> {
  const b = (await l.boundingBox())!;
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
}

/** Waits until the camera is still (a label stops moving), then returns that label's centre. */
export async function settled(page: Page, name: string): Promise<Pt> {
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
