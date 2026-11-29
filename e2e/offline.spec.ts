import { expect, openApp, signInAs, test } from './fixtures.ts';

test('after one visit the app opens offline, and what was recorded is still there after a reload', async ({
  page,
  context,
}) => {
  await signInAs(page, 'david');
  await page.getByRole('link', { name: 'Costs', exact: true }).click();
  await page.getByLabel('Amount', { exact: true }).fill('450');
  await page.getByLabel('What for').fill('Parking near the stage');
  await page.getByRole('button', { name: 'Send for approval' }).click();
  await expect(page.getByRole('table', { name: /Costs you have recorded/ })).toContainText('450');
  await page.waitForFunction(
    async () => (await navigator.serviceWorker.getRegistration())?.active?.state === 'activated',
  );
  await context.setOffline(true);
  await page.reload();
  await expect(page.locator('.who strong')).toBeVisible();
  await page.getByRole('link', { name: 'Costs', exact: true }).click();
  await expect(page.getByRole('table', { name: /Costs you have recorded/ })).toContainText('450');
  await context.setOffline(false);
});

test('a hosted gateway that cannot be reached is explained, and the in-browser simulator still works offline', async ({
  page,
  context,
}) => {
  await signInAs(page, 'david');
  await page.waitForFunction(
    async () => (await navigator.serviceWorker.getRegistration())?.active?.state === 'activated',
  );
  await context.setOffline(true);
  await page.getByRole('link', { name: 'Pay by M-Pesa' }).click();
  await expect(page.getByText(/You are offline/)).toBeVisible();
  await page.getByLabel('Amount', { exact: true }).fill('300');
  await page.getByLabel('Phone number for the prompt').fill('0712345678');
  await page.getByRole('button', { name: 'Send the prompt' }).click();
  await expect(page.getByRole('heading', { name: 'Paid', exact: true })).toBeVisible({
    timeout: 30_000,
  });
  await context.setOffline(false);
});

test('the page keeps working when browser storage is blocked, and says its changes will not be kept', async ({
  page,
}) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, 'indexedDB', {
      get: () => {
        throw new Error('blocked');
      },
    });
  });
  await openApp(page);
  await page.getByLabel('Username').fill('owner');
  await page.getByLabel('PIN').fill('135790');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Today' })).toBeVisible();
  await expect(page.locator('#persist-note')).toContainText('blocked storage', { timeout: 10_000 });
});
