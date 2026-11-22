import { readFile } from 'node:fs/promises';
import { expect, test as base, type Download, type Locator, type Page } from '@playwright/test';
import { MockApi } from './mock/server';

export { ID, CAT, LOC } from './mock/db';
export { problem } from './mock/server';

type Fixtures = { api: MockApi; app: App };
type Options = {
  /**
   * Hides the user guide's first-visit invitation so it never sits over the page under test.
   * guide.spec.ts sets `test.use({ guide: 'fresh' })` to start as a first-time visitor.
   */
  guide: 'hidden' | 'fresh';
  /**
   * Turns on the warehouse map's experimental features (hidden from customers, WH-2) by setting
   * localStorage `pplus.labs` = '1'. Lab specs set `test.use({ labs: true })`.
   */
  labs: boolean;
};

/**
 * `api` — a fresh, seeded mock backend routed into this test's page. Change `api.db` before
 * `app.goto()` to shape the data; inspect `api.calls` afterwards.
 * Every test fails if the app called an endpoint the mock does not implement.
 */
export const test = base.extend<Fixtures & Options>({
  guide: ['hidden', { option: true }],
  labs: [false, { option: true }],
  api: [
    async ({ page, guide, labs }, use) => {
      if (labs) await page.addInitScript(() => localStorage.setItem('pplus.labs', '1'));
      if (guide === 'hidden') {
        // Only when nothing is stored yet, so a test that changes the guide keeps its change on reload.
        await page.addInitScript(() => {
          if (!localStorage.getItem('pplus.guide.v1'))
            localStorage.setItem('pplus.guide.v1', JSON.stringify({ v: 1, status: 'new', hidden: true, stepId: null, seen: [] }));
        });
      }
      const api = new MockApi();
      await api.install(page);
      await use(api);
      expect(api.unhandled, 'requests the mock does not implement').toEqual([]);
    },
    { auto: true },
  ],
  app: async ({ page }, use) => {
    await use(new App(page));
  },
});

export { expect };

/** Small helpers over the app's shared UI. */
export class App {
  constructor(readonly page: Page) {}

  async goto(path: string) {
    await this.page.goto(path);
    await expect(this.page.locator('main#main')).toBeVisible();
  }

  /** The visible page heading. */
  heading() {
    return this.page.getByRole('heading', { level: 1 });
  }

  /** A sonner toast with this text. */
  toast(text: string | RegExp) {
    return this.page.locator('[data-sonner-toast]').filter({ hasText: text });
  }

  dialog(name?: string | RegExp) {
    return name ? this.page.getByRole('dialog', { name }) : this.page.getByRole('dialog');
  }

  /** The sidebar (desktop) navigation. */
  sidebar() {
    return this.page.getByRole('complementary', { name: 'ניווט ראשי' });
  }

  /** Data rows of the first table under `scope` (rows with data-href or any tbody row). */
  rows(scope: Locator | Page = this.page) {
    return scope.locator('table tbody tr');
  }

  /** Waits for a CSV download triggered by `click` and returns its text (BOM kept). */
  async csv(click: () => Promise<void>): Promise<{ file: Download; text: string }> {
    const [file] = await Promise.all([this.page.waitForEvent('download'), click()]);
    const text = await readFile((await file.path())!, 'utf8');
    return { file, text };
  }

  /** Opens the item picker and chooses the item whose row contains `text`. */
  async pickItem(trigger: Locator, search: string, rowText?: string | RegExp) {
    await trigger.click();
    const input = this.page.getByPlaceholder('שם, מק״ט, ברקוד או מידה');
    await input.fill(search);
    await this.page.getByRole('listbox').getByRole('option').filter({ hasText: rowText ?? search }).first().click();
  }
}
