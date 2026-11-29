import { writeFileSync } from 'node:fs';
import { expect, signInAs, switchTo, test } from './fixtures.ts';
import { goTo } from './views.ts';

test('forced colours (Windows high contrast): the app is usable and the plate chip and focus ring stay visible', async ({
  page,
}) => {
  await page.emulateMedia({ forcedColors: 'active' });
  await signInAs(page, 'owner');
  await expect(page.locator('.plate').first()).toBeVisible();
  for (let i = 0; i < 12; i += 1) {
    await page.keyboard.press('Tab');
    if (await page.evaluate(() => document.activeElement?.textContent?.trim() === 'Days')) break;
  }
  const ring = await page.evaluate(
    () => getComputedStyle(document.activeElement as Element).outlineStyle,
  );
  expect(ring).not.toBe('none');
});

test('reduced motion: nothing animates', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await signInAs(page, 'david');
  const dur = await page.evaluate(
    () => getComputedStyle(document.querySelector('.btn') as Element).transitionDuration,
  );
  expect(parseFloat(dur)).toBeLessThan(0.01);
});

test('more contrast: muted text becomes full-strength ink', async ({ page }) => {
  await page.emulateMedia({ contrast: 'more' } as never);
  await signInAs(page, 'owner');
  const [ink, muted] = await page.evaluate(() => [
    getComputedStyle(document.body).color,
    getComputedStyle(document.querySelector('.muted') ?? document.body).color,
  ]);
  expect(muted).toBe(ink);
});

test('print: a statement prints as a document: no navigation, no demo bar, no buttons, tables as tables', async ({
  page,
}) => {
  await signInAs(page, 'owner');
  await goTo(page, '/weeks');
  await page
    .getByRole('table', { name: /Settlement weeks/ })
    .getByRole('link')
    .nth(1)
    .click();
  await page.emulateMedia({ media: 'print' });
  await expect(page.locator('.nav')).toBeHidden();
  await expect(page.locator('.demo-bar')).toBeHidden();
  await expect(page.getByRole('button', { name: 'Print' })).toBeHidden();
  await expect(page.locator('.print-only')).toBeVisible();
  const cards = await page.locator('table.is-cards').count();
  const display = cards
    ? await page
        .locator('table.is-cards')
        .first()
        .evaluate((t) => getComputedStyle(t).display)
    : 'table';
  expect(display).toBe('table');
});

test('a receipt prints cleanly', async ({ page }) => {
  await signInAs(page, 'david');
  await page
    .getByRole('table', { name: /recent payments/ })
    .getByRole('link')
    .first()
    .click();
  await page.emulateMedia({ media: 'print' });
  await expect(page.locator('.receipt')).toBeVisible();
  await expect(page.locator('.nav')).toBeHidden();
});

test('no third-party requests: every request goes to this site, and the live gateways are never contacted in tests', async ({
  page,
  hosts,
}) => {
  await signInAs(page, 'david');
  for (const v of ['/', '/pay', '/costs', '/queries', '/statement']) await goTo(page, v);
  await switchTo(page, 'owner');
  for (const v of ['/', '/days', '/approvals', '/weeks', '/setup', '/audit']) await goTo(page, v);
  const list = [...hosts].sort();
  writeFileSync(
    'docs/measurements/hosts.txt',
    `Hosts contacted during a walk through every screen as a crew member and as the owner:\n${list.join('\n')}\n`,
  );
  expect(list).toEqual(['localhost:4317']);
});
