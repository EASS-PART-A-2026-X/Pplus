import { defineConfig, devices } from '@playwright/test';

/*
 * E2E suite for the admin app. The API is a stateful in-memory mock (e2e/mock), routed inside
 * the browser, so the suite needs no backend, database or network.
 *
 * Browser: the system Microsoft Edge by default (`channel: 'msedge'`), so nothing is downloaded
 * from the public Playwright CDN. Override with PW_CHANNEL=chrome, or PW_CHANNEL=none to use a
 * Playwright-managed Chromium (CI images that ship one).
 */
const channel = process.env.PW_CHANNEL === 'none' ? undefined : (process.env.PW_CHANNEL ?? 'msedge');
const PORT = Number(process.env.PW_PORT ?? 4317);

export default defineConfig({
  testDir: './e2e',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  // CI runners have 2 vCPUs and no GPU: two browsers rendering the 3D map in software starve each
  // other (clicks of 10 s+, toasts expiring before they are pressed), so CI runs one browser per
  // shard and splits the suite into more shards instead (.github/workflows/frontend-ci.yml).
  workers: process.env.CI ? 1 : undefined,
  timeout: 30_000,
  expect: { timeout: 7_000 },
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : [['list']],
  use: {
    baseURL: `http://localhost:${PORT}`,
    locale: 'he-IL',
    timezoneId: 'Asia/Jerusalem',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    acceptDownloads: true,
  },
  projects: [
    { name: 'unit', testMatch: /unit\/.*\.spec\.ts/ },
    {
      name: 'desktop',
      testMatch: /specs\/(?!mobile).*\.spec\.ts/,
      use: { ...devices['Desktop Chrome'], channel, viewport: { width: 1600, height: 1000 } },
    },
    {
      name: 'mobile',
      testMatch: /specs\/mobile.*\.spec\.ts/,
      use: { ...devices['Pixel 7'], channel, defaultBrowserType: 'chromium' },
      // Most of these drive the 3D warehouse map (WebGL) and touch gestures. A dozen of them at once
      // starve each other's main thread until page.goto alone outlasts the test timeout, so at most
      // four run at a time; the desktop project keeps every worker.
      workers: 4,
    },
  ],
  webServer: {
    // Vite's /api proxy is never reached: every API call is answered by the mock first.
    command: `npx vite --port ${PORT} --strictPort`,
    url: `http://localhost:${PORT}`,
    reuseExistingServer: !process.env.CI,
    timeout: 60_000,
  },
});
