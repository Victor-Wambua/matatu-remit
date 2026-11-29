import { mkdirSync } from 'node:fs';
import type { Page } from '@playwright/test';
import { expect, openApp, signInAs, switchTo, test } from './fixtures.ts';
import { goTo, openFirstLink } from './views.ts';

/**
 * Rebuilt with `npm run screenshots`. The device matrix in light and dark for the three main screens, plus every state the
 * UX review names. Evidence for docs/ACCEPTANCE.md (D1, D2, U2) and docs/UX-REVIEW.md.
 */
const DIR = 'docs/screenshots';
const WIDTHS = [320, 360, 390, 412, 768, 1024, 1280, 1440, 1920] as const;
const SCHEMES = ['light', 'dark'] as const;
mkdirSync(DIR, { recursive: true });

const shot = (page: Page, name: string) => page.screenshot({ path: `${DIR}/${name}.png` });
const height = (w: number) => (w < 500 ? 780 : w < 1100 ? 900 : 960);

test('the device matrix: crew home, owner today and a weekly statement at nine widths in light and dark', async ({
  page,
}) => {
  test.setTimeout(900_000);
  await page.setViewportSize({ width: 390, height: 780 });
  await signInAs(page, 'owner');
  for (const scheme of SCHEMES) {
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
    for (const w of WIDTHS) {
      await page.setViewportSize({ width: w, height: height(w) });
      await goTo(page, '/');
      await shot(page, `owner-today-${w}-${scheme}`);
      await openFirstLink(page, '/weeks', /Settlement weeks/);
      await shot(page, `week-statement-${w}-${scheme}`);
    }
  }
  await switchTo(page, 'david');
  for (const scheme of SCHEMES) {
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
    for (const w of WIDTHS) {
      await page.setViewportSize({ width: w, height: height(w) });
      await goTo(page, '/');
      await shot(page, `crew-home-${w}-${scheme}`);
    }
  }
});

test('states: sign-in error, empty, confirming, paid, failed, dialog, preview, sandbox acknowledgement, receipt', async ({
  page,
}) => {
  test.setTimeout(300_000);
  await page.setViewportSize({ width: 390, height: 780 });
  await openApp(page);
  await shot(page, 'state-signin-390-light');
  await page.getByLabel('Username').fill('owner');
  await page.getByLabel('PIN').fill('000000');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByText('That username and PIN do not match.')).toBeVisible();
  await shot(page, 'state-signin-error-390-light');

  await page.getByLabel('Username').fill('esther');
  await page.getByLabel('PIN').fill('135790');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.locator('.who strong')).toBeVisible();
  await shot(page, 'state-conductor-home-390-light');
  await goTo(page, '/costs');
  await shot(page, 'state-empty-costs-390-light');
  await page.getByRole('button', { name: 'Send for approval' }).click();
  await expect(page.locator('.field-error:visible').first()).toBeVisible();
  await shot(page, 'state-form-errors-390-light');

  await switchTo(page, 'david');
  await goTo(page, '/pay');
  await page.getByLabel('Amount', { exact: true }).fill('2000');
  await page.getByLabel('Phone number for the prompt').fill('0712345678');
  await shot(page, 'state-pay-form-390-light');
  await page.getByLabel('Safaricom sandbox').check();
  await shot(page, 'state-sandbox-acknowledgement-390-light');
  await page.getByLabel('In-browser simulator').check();
  await page.getByRole('button', { name: 'Send the prompt' }).click();
  await expect(page.getByRole('heading', { name: /Confirming with M-Pesa/ })).toBeVisible();
  await shot(page, 'state-pay-confirming-390-light');
  await expect(page.getByRole('heading', { name: 'Paid', exact: true })).toBeVisible({
    timeout: 30_000,
  });
  await shot(page, 'state-pay-paid-390-light');
  await page.getByRole('link', { name: 'See the receipt' }).click();
  await expect(page.getByRole('heading', { name: 'Receipt', exact: true })).toBeVisible();
  await shot(page, 'state-receipt-390-light');

  await goTo(page, '/pay');
  await page.getByLabel('Amount', { exact: true }).fill('300');
  await page.getByLabel('Phone number for the prompt').fill('0712345678');
  await page.getByLabel('What should the simulated phone do?').selectOption('late_success');
  await page.getByRole('button', { name: 'Send the prompt' }).click();
  await expect(page.getByRole('heading', { name: /Confirming with M-Pesa/ })).toBeVisible();

  await switchTo(page, 'owner');
  await page.setViewportSize({ width: 1280, height: 900 });
  await goTo(page, '/days');
  await shot(page, 'state-days-preview-1280-light');
  await page
    .getByRole('button', { name: /^Close .*/ })
    .first()
    .click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await shot(page, 'state-close-dialog-1280-light');
  await page.keyboard.press('Escape');
  await goTo(page, '/approvals?tab=costs');
  await shot(page, 'state-approvals-costs-1280-light');
  await goTo(page, '/approvals?tab=queries');
  await shot(page, 'state-approvals-queries-1280-light');
  await goTo(page, '/approvals?tab=payments');
  await shot(page, 'state-approvals-payments-empty-1280-light');
  await goTo(page, '/setup?tab=vehicles');
  await shot(page, 'state-setup-vehicles-1280-light');
  await goTo(page, '/audit?tab=books');
  await shot(page, 'state-books-check-1280-light');
});

test('preferences and zoom: forced colours, 200 % text, print, offline', async ({
  page,
  context,
}) => {
  test.setTimeout(300_000);
  await page.setViewportSize({ width: 390, height: 780 });
  await signInAs(page, 'david');
  await page.evaluate(() => {
    document.documentElement.style.fontSize = '200%';
  });
  await goTo(page, '/');
  await shot(page, 'pref-zoom-200-crew-home-390-light');
  await page.evaluate(() => {
    document.documentElement.style.fontSize = '';
  });
  await page.emulateMedia({ forcedColors: 'active' });
  await goTo(page, '/');
  await shot(page, 'pref-forced-colors-crew-home-390');
  await page.emulateMedia({ forcedColors: 'none' });
  await page.waitForFunction(
    async () => (await navigator.serviceWorker.getRegistration())?.active?.state === 'activated',
  );
  await context.setOffline(true);
  await goTo(page, '/pay');
  await shot(page, 'pref-offline-pay-390-light');
  await context.setOffline(false);
  await switchTo(page, 'owner');
  await page.setViewportSize({ width: 1024, height: 1200 });
  await openFirstLink(page, '/weeks', /Settlement weeks/);
  await page.emulateMedia({ media: 'print' });
  await shot(page, 'print-week-statement');
  await page.emulateMedia({ media: 'screen' });
  await goTo(page, '/');
  await page.emulateMedia({ forcedColors: 'active' });
  await shot(page, 'pref-forced-colors-owner-today-1024');
});
