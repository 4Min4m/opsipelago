import { defineConfig, devices } from '@playwright/test';

/**
 * End-to-end tests of the web UIs in the 🌐 Browser, against the production build (`vite preview`).
 * `npm run e2e` builds first; `npm run e2e:only` reuses `dist/`. Tests tagged `@phone` also run on a phone.
 * `components.e2e.ts` plays the dev-only component gallery (`/dev/components`, step 122) on the dev server.
 */
const GALLERY = '**/components.e2e.ts';
/**
 * Other engines (step 158): the brief's journeys (`journeys.e2e.ts`) also run on WebKit (Safari's engine, desktop and
 * an iPhone) and on Firefox. Only where those browsers are installed: CI's `e2e-engines` job sets `E2E_ENGINES=1`;
 * a cloud session has Chromium only, so `npm run e2e` there stays on Chromium.
 */
const JOURNEYS = '**/journeys.e2e.ts';
const ENGINES = process.env.E2E_ENGINES === '1';
const DEV_URL = 'http://localhost:5174';
export default defineConfig({
  testDir: 'e2e',
  testMatch: '**/*.e2e.ts',
  timeout: 90_000,
  expect: { timeout: 15_000 },
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  workers: process.env.CI ? 2 : undefined,
  reporter: process.env.CI ? [['github'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: 'http://localhost:4173',
    trace: 'off',
    screenshot: 'only-on-failure',
    // The service worker would hide requests from page.route (the fixture's other-host check); offline.e2e.ts allows it.
    serviceWorkers: 'block',
  },
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'], viewport: { width: 1400, height: 900 } }, testIgnore: GALLERY },
    { name: 'phone', use: { ...devices['Pixel 7'] }, grep: /@phone/, testIgnore: GALLERY },
    { name: 'components', use: { ...devices['Desktop Chrome'], viewport: { width: 1400, height: 900 }, baseURL: DEV_URL }, testMatch: GALLERY },
    { name: 'components-phone', use: { ...devices['Pixel 7'], baseURL: DEV_URL }, testMatch: GALLERY, grep: /@phone/ },
    ...(ENGINES
      ? [
          { name: 'webkit', use: { ...devices['Desktop Safari'], viewport: { width: 1400, height: 900 } }, testMatch: JOURNEYS },
          { name: 'iphone', use: { ...devices['iPhone 14'] }, testMatch: JOURNEYS, grep: /@phone/ },
          { name: 'firefox', use: { ...devices['Desktop Firefox'], viewport: { width: 1400, height: 900 } }, testMatch: JOURNEYS },
        ]
      : []),
  ],
  webServer: [
    {
      command: 'npx vite preview --port 4173 --strictPort',
      url: 'http://localhost:4173',
      reuseExistingServer: !process.env.CI,
      timeout: 60_000,
    },
    {
      command: 'npx vite --port 5174 --strictPort',
      url: `${DEV_URL}/dev/components`,
      reuseExistingServer: !process.env.CI,
      timeout: 120_000,
    },
  ],
});
