import { expect, ID, test } from '../fixtures';
import type { MockApi } from '../mock/server';

/*
 * No screen scrolls sideways on a phone. The page itself must fit the viewport; wide content
 * (tables, chip strips) scrolls inside its own container. Runs on the mobile project (Pixel 7).
 */

type Screen = { name: string; path: (api: MockApi) => string };

const docId = (api: MockApi, pick: (d: MockApi['db']['docs'][number]) => boolean) => api.db.docs.find(pick)!.id;

const SCREENS: Screen[] = [
  { name: 'today', path: () => '/today' },
  { name: 'items', path: () => '/items' },
  { name: 'item', path: () => `/items/${ID.bag7590}` },
  { name: 'items/new', path: () => '/items/new' },
  { name: 'receipts', path: () => '/receipts' },
  { name: 'receipts/new', path: () => '/receipts/new' },
  { name: 'draft document', path: (api) => `/documents/${docId(api, (d) => d.status === 'draft')}` },
  { name: 'shipments', path: () => '/shipments' },
  { name: 'adjustments', path: () => '/adjustments' },
  { name: 'moves', path: () => '/moves' },
  { name: 'customers', path: () => '/customers' },
  { name: 'customer', path: () => `/customers/${ID.holon}` },
  { name: 'suppliers', path: () => '/suppliers' },
  ...['profile', 'business', 'rules', 'catalog', 'reasons', 'ledger', 'guide'].map((t) => ({ name: `settings/${t}`, path: () => `/settings/${t}` })),
  { name: '404', path: () => '/no-such-page' },
];

test.describe('phone width', () => {
  for (const s of SCREENS) {
    test(s.name, async ({ app, api, page }) => {
      await app.goto(s.path(api));
      await expect(page.locator('main [aria-busy="true"], main .animate-pulse')).toHaveCount(0, { timeout: 10_000 });
      const { scroll, client } = await page.evaluate(() => ({
        scroll: document.documentElement.scrollWidth,
        client: document.documentElement.clientWidth,
      }));
      expect(scroll, `${s.name}: page is ${scroll}px wide on a ${client}px screen`).toBeLessThanOrEqual(client);
    });
  }
});
