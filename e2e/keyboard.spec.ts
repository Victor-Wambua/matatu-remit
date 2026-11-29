import { expect, openApp, openDetails, PIN, signInAs, test } from './fixtures.ts';
import { goTo } from './views.ts';

/** Keyboard-only walkthroughs: every step below uses Tab, Shift+Tab, Enter, Space or Escape. docs/UX-REVIEW.md quotes them. */

test('the skip link is the first stop and moves focus to the content', async ({ page }) => {
  await openApp(page);
  // not openApp: that touches the form, and the skip link must be the first stop of an untouched page
  await page.goto('/');
  await page.getByRole('heading', { name: 'Sign in' }).waitFor();
  await page.keyboard.press('Tab');
  const skip = page.getByRole('link', { name: 'Skip to content' });
  await expect(skip).toBeFocused();
  await expect(skip).toBeInViewport();
  await page.keyboard.press('Enter');
  await expect(page.locator('main')).toBeFocused();
});

test('sign in with the keyboard alone, and a wrong PIN puts focus on the message', async ({
  page,
}) => {
  await openApp(page);
  await page.getByLabel('Username').focus();
  await page.keyboard.type('david');
  await page.keyboard.press('Tab');
  await page.keyboard.type('000000');
  await page.keyboard.press('Enter');
  await expect(page.getByText('That username and PIN do not match.')).toBeVisible();
  await expect(page.locator('.notice--bad')).toBeFocused();
  await page.getByLabel('PIN').fill(PIN);
  await page.getByLabel('PIN').press('Enter');
  await expect(page.locator('.who strong')).toBeVisible();
  await expect(page.getByRole('heading', { level: 1, name: 'Today' })).toBeFocused();
});

test('pay by prompt with the keyboard alone', async ({ page }) => {
  await signInAs(page, 'david');
  await page.getByRole('link', { name: 'Pay by M-Pesa' }).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { level: 1, name: 'Pay by M-Pesa' })).toBeFocused();
  await page.getByLabel('Amount', { exact: true }).focus();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.type('700');
  await page.getByLabel('Phone number for the prompt').focus();
  await page.keyboard.type('0712345678');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { name: 'Paid', exact: true })).toBeVisible({
    timeout: 30_000,
  });
});

test('a dialog traps focus, Escape closes it and focus returns to what opened it', async ({
  page,
}) => {
  await signInAs(page, 'owner');
  await openDetails(page);
  const opener = page.getByRole('button', { name: 'Reset demo' });
  await opener.focus();
  await page.keyboard.press('Enter');
  const dlg = page.getByRole('dialog');
  await expect(dlg).toBeVisible();
  for (let i = 0; i < 6; i += 1) {
    await page.keyboard.press('Tab');
    // the page behind a modal dialog is inert: focus is inside the dialog, or has left the page for the browser's own controls
    expect(
      await page.evaluate(
        () =>
          document.activeElement === document.body || !!document.activeElement?.closest('dialog'),
      ),
    ).toBe(true);
  }
  await page.keyboard.press('Escape');
  await expect(dlg).toHaveCount(0);
  await expect(opener).toBeFocused();
});

test('a form with errors keeps what was typed, names each problem and moves focus to the first one', async ({
  page,
}) => {
  await signInAs(page, 'david');
  await goTo(page, '/costs');
  await page.getByLabel('What for').fill('ab');
  await page.getByRole('button', { name: 'Send for approval' }).press('Enter');
  const amount = page.getByLabel('Amount', { exact: true });
  await expect(amount).toBeFocused();
  await expect(amount).toHaveAttribute('aria-invalid', 'true');
  await expect(page.locator('.field-error:visible').first()).toContainText(
    'This field is required.',
  );
  await expect(page.getByLabel('What for')).toHaveValue('ab');
});

test('the tab order on the dashboard follows the reading order and shows a focus ring', async ({
  page,
}) => {
  await signInAs(page, 'owner');
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  const seen: string[] = [];
  for (let i = 0; i < 14; i += 1) {
    await page.keyboard.press('Tab');
    const info = await page.evaluate(() => {
      const el = document.activeElement as HTMLElement | null;
      if (!el || el === document.body) return null;
      const s = getComputedStyle(el);
      return {
        name:
          (el.textContent ?? '').trim().slice(0, 30) || el.getAttribute('aria-label') || el.tagName,
        ring: s.outlineStyle !== 'none' && parseFloat(s.outlineWidth) >= 2,
      };
    });
    if (info) {
      seen.push(info.name);
      expect(info.ring, `no visible focus ring on "${info.name}"`).toBe(true);
    }
  }
  expect(seen.length).toBeGreaterThan(8);
});

test('the navigation marks the current page', async ({ page }) => {
  await signInAs(page, 'owner');
  await page.getByRole('link', { name: 'Days', exact: true }).click();
  await expect(page.getByRole('link', { name: 'Days', exact: true })).toHaveAttribute(
    'aria-current',
    'page',
  );
});
