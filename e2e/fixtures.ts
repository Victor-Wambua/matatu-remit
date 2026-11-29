import { test as base, expect, type Page } from '@playwright/test';

/** Hosts the page may never reach in tests: the live M-Pesa gateways. CI never calls a live gateway. */
export const BLOCKED = ['workers.dev'];

export const PIN = '135790';

export const test = base.extend<{ hosts: Set<string>; errors: string[] }>({
  hosts: [
    async ({ page }, use) => {
      const hosts = new Set<string>();
      await page.route('**/*', (route) => {
        const url = new URL(route.request().url());
        hosts.add(url.host);
        if (BLOCKED.some((b) => url.host.endsWith(b))) return route.abort('blockedbyclient');
        return route.continue();
      });
      await use(hosts);
    },
    { auto: true },
  ],
  errors: [
    async ({ page }, use) => {
      const errors: string[] = [];
      page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
      page.on('console', (m) => {
        if (m.type() === 'error') errors.push(`console: ${m.text()}`);
      });
      await use(errors);
    },
    { auto: true },
  ],
});

export { expect };

/** Open the page and touch the sign-in form, which is what starts fetching the database engine; wait until it is ready. */
export async function openApp(page: Page): Promise<void> {
  await page.goto('/');
  await page.getByLabel('Username').focus();
  await page.getByText('Ready.', { exact: true }).waitFor();
}

/** Open the Details disclosure in the demo banner (Try this, Reset demo, Source). */
export async function openDetails(page: Page): Promise<void> {
  const toggle = page.getByRole('button', { name: 'Details' });
  if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
}

export async function signInAs(page: Page, username: string): Promise<void> {
  await openApp(page);
  await page.getByLabel('Username').fill(username);
  await page.getByLabel('PIN').fill(PIN);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.locator('.who strong')).toBeVisible();
}

export async function signOut(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
}

/** Sign out and in as someone else in the same browser (the demo keeps one database per browser). */
export async function switchTo(page: Page, username: string): Promise<void> {
  await signOut(page);
  await page.getByLabel('Username').fill(username);
  await page.getByLabel('PIN').fill(PIN);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.locator('.who strong')).toBeVisible();
}
