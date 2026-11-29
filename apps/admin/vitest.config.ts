import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

/*
 * Component and unit layer: real DOM (jsdom) through Testing Library. Playwright
 * (playwright.config.ts) keeps the browser end-to-end specs; this file is only for
 * `src/**` tests that run in Node + jsdom in a few seconds.
 */
export default defineConfig({
  plugins: [react()],
  resolve: { alias: { '@': new URL('./src', import.meta.url).pathname } },
  test: {
    environment: 'jsdom',
    include: ['src/**/*.test.{ts,tsx}'],
    setupFiles: ['src/test/setup.ts'],
    css: false,
    restoreMocks: true,
    clearMocks: true,
    unstubGlobals: true,
    coverage: {
      provider: 'v8',
      include: ['src/**/*.{ts,tsx}'],
      exclude: ['src/**/*.test.{ts,tsx}', 'src/test/**', 'src/main.tsx', 'src/api/schema.d.ts'],
      reporter: ['text', 'html', 'json-summary'],
      reportsDirectory: 'coverage',
      // Regression floor, set just under the measured level. Raise it as pages and warehouse
      // components gain tests; do not lower it to make a change pass.
      thresholds: { statements: 77, lines: 79, functions: 75, branches: 68 },
    },
  },
});
