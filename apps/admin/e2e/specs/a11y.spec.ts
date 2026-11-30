import AxeBuilder from '@axe-core/playwright';
import type { Page } from '@playwright/test';
import { expect, ID, test } from '../fixtures';
import type { MockApi } from '../mock/server';

/*
 * G-8: axe on every screen, light and dark. Fails on serious and critical violations (WCAG 2.1 A/AA
 * rules). The 3D canvas is excluded — it is a picture with an accessible name, and its content is
 * repeated in the side panel's lists — and so are toasts that come and go mid-scan.
 */

type Screen = { name: string; path: (api: MockApi) => string; ready?: (page: Page) => Promise<void> };

const docId = (api: MockApi, pick: (d: MockApi['db']['docs'][number]) => boolean) => api.db.docs.find(pick)!.id;

const SCREENS: Screen[] = [
  { name: 'today', path: () => '/today' },
  { name: 'items', path: () => '/items' },
  { name: 'item', path: () => `/items/${ID.bag7590}` },
  { name: 'items/new', path: () => '/items/new' },
  { name: 'receipts', path: () => '/receipts' },
  { name: 'receipts/new', path: () => '/receipts/new' },
  { name: 'draft document', path: (api) => `/documents/${docId(api, (d) => d.status === 'draft')}` },
  { name: 'posted document', path: (api) => `/documents/${docId(api, (d) => d.display_number === 'RCT-000001')}` },
  { name: 'shipments', path: () => '/shipments' },
  { name: 'adjustments', path: () => '/adjustments' },
  { name: 'moves', path: () => '/moves' },
  { name: 'customers', path: () => '/customers' },
  { name: 'customer', path: () => `/customers/${ID.holon}` },
  { name: 'suppliers', path: () => '/suppliers' },
  { name: 'supplier', path: () => `/suppliers/${ID.plastopack}` },
  ...['profile', 'business', 'rules', 'catalog', 'reasons', 'users', 'ledger', 'guide'].map((t) => ({ name: `settings/${t}`, path: () => `/settings/${t}` })),
  {
    name: 'warehouse',
    path: () => '/warehouse',
    ready: async (page) => {
      await expect(page.locator('aside[aria-label="פרטים"]')).toBeVisible();
    },
  },
  { name: '404', path: () => '/no-such-page' },
];

for (const theme of ['light', 'dark'] as const) {
  test.describe(`accessibility (axe), ${theme}`, () => {
    test.beforeEach(async ({ page }) => {
      // A whole screen plus a full axe scan: under a loaded machine this outgrows the default 30 s.
      test.slow();
      await page.addInitScript((t) => localStorage.setItem('pplus.theme.v1', t), theme);
    });

    for (const s of SCREENS) {
      test(s.name, async ({ app, api, page }) => {
        await app.goto(s.path(api));
        await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
        // Data in, skeletons gone.
        await expect(page.locator('main [aria-busy="true"], main .animate-pulse')).toHaveCount(0, { timeout: 10_000 });
        await s.ready?.(page);
        // Let entrance animations (opacity) finish so contrast is measured on the final colours.
        await page.waitForTimeout(400);
        const res = await new AxeBuilder({ page })
          .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
          .exclude('.wh-host')
          .exclude('[data-sonner-toaster]')
          .analyze();
        const bad = res.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
        const report = bad.flatMap((v) =>
          v.nodes.slice(0, 6).map((n) => `${v.id} (${v.impact}): ${n.target.join(' ')} — ${n.failureSummary?.split('\n').slice(1, 2).join(' ').trim()}`),
        );
        expect(report, `${s.name} in ${theme}`).toEqual([]);
      });
    }
  });
}
