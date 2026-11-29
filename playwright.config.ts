import { defineConfig, devices } from '@playwright/test';

const chrome = process.env.CHROME_PATH;
const PORT = 4317;

/**
 * Chromium runs everything (flows, layout at every width, accessibility, keyboard, offline). Firefox and WebKit run the
 * core flows, so each engine is checked on the same journeys. The live M-Pesa gateways are blocked inside the tests
 * (e2e/fixtures.ts); CI never calls a live gateway.
 */
export default defineConfig({
  testDir: 'e2e',
  testIgnore: /screenshots\.spec\.ts/,
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [['list']],
  timeout: 120_000,
  use: { baseURL: `http://localhost:${PORT}`, trace: 'retain-on-failure' },
  projects: [
    {
      name: 'chromium',
      use: {
        ...devices['Desktop Chrome'],
        ...(chrome ? { launchOptions: { executablePath: chrome } } : {}),
      },
    },
    { name: 'firefox', use: { ...devices['Desktop Firefox'] }, testMatch: /flows\.spec\.ts/ },
    { name: 'webkit', use: { ...devices['Desktop Safari'] }, testMatch: /flows\.spec\.ts/ },
  ],
  webServer: {
    command: 'npm run build && npm run preview',
    url: `http://localhost:${PORT}`,
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
  },
});
