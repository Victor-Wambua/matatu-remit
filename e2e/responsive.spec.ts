import type { Page } from '@playwright/test';
import { expect, signInAs, switchTo, test } from './fixtures.ts';
import { CREW_VIEWS, goTo, OWNER_VIEWS } from './views.ts';

/**
 * The device matrix: 320, 360, 390, 412, 768, 1024, 1280, 1440 and 1920 CSS px. At each width, no view scrolls the page
 * sideways, touch targets are large enough, and the same holds at 200 % text size and after rotating a phone.
 */
const WIDTHS = [320, 360, 390, 412, 768, 1024, 1280, 1440, 1920] as const;

async function noSideways(page: Page, where: string): Promise<void> {
  const over = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(over, `${where} scrolls sideways by ${over}px`).toBeLessThanOrEqual(0);
}

async function smallTargets(page: Page, width: number): Promise<string[]> {
  // 44 px up to 1024 (touch), 24 px absolute minimum at every width (WCAG 2.2 target size).
  const min = width <= 1024 ? 44 : 24;
  return page.evaluate((m) => {
    const out: string[] = [];
    for (const el of document.querySelectorAll<HTMLElement>(
      'main button, main .btn, nav a, .top button, .demo-bar button, input:not([type=hidden]), select, textarea',
    )) {
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      const style = getComputedStyle(el);
      if (style.visibility === 'hidden') continue;
      if (el.matches('input[type=checkbox],input[type=radio]')) {
        if (r.width < 24 || r.height < 24)
          out.push(
            `${el.tagName} ${el.getAttribute('name')} ${Math.round(r.width)}x${Math.round(r.height)}`,
          );
        continue;
      }
      if (r.height < m - 0.5)
        out.push(
          `${el.tagName} "${(el.textContent ?? el.getAttribute('name') ?? '').trim().slice(0, 24)}" ${Math.round(r.width)}x${Math.round(r.height)}`,
        );
    }
    return out;
  }, min);
}

for (const width of WIDTHS) {
  test(`every view fits ${width}px with no sideways scroll and large enough targets`, async ({
    page,
  }) => {
    test.setTimeout(240_000);
    await page.setViewportSize({ width, height: width < 500 ? 780 : 900 });
    await signInAs(page, 'owner');
    for (const v of OWNER_VIEWS) {
      await goTo(page, v);
      await noSideways(page, `owner ${v} at ${width}px`);
    }
    await goTo(page, '/');
    expect(await smallTargets(page, width), `targets on the dashboard at ${width}px`).toEqual([]);
    await goTo(page, '/approvals?tab=costs');
    expect(await smallTargets(page, width), `targets on approvals at ${width}px`).toEqual([]);
    await switchTo(page, 'david');
    for (const v of CREW_VIEWS) {
      await goTo(page, v);
      await noSideways(page, `crew ${v} at ${width}px`);
    }
    await goTo(page, '/');
    expect(await smallTargets(page, width), `targets on crew home at ${width}px`).toEqual([]);
    await goTo(page, '/pay');
    expect(await smallTargets(page, width), `targets on pay at ${width}px`).toEqual([]);
  });
}

// Tested at 300 px, a little under the 320 px the standard names, so a platform whose fonts are wider than macOS (Linux CI) still passes.
test('200 % text size at 300 px loses no content and does not scroll sideways', async ({
  page,
}) => {
  await page.setViewportSize({ width: 300, height: 700 });
  await signInAs(page, 'david');
  await page.evaluate(() => {
    document.documentElement.style.fontSize = '200%';
  });
  for (const v of CREW_VIEWS) {
    await goTo(page, v);
    await noSideways(page, `crew ${v} at 200 % text`);
  }
  await goTo(page, '/pay');
  await expect(page.getByRole('button', { name: 'Send the prompt' })).toBeVisible();
  await switchTo(page, 'owner');
  for (const v of ['/', '/days', '/weeks', '/approvals?tab=costs']) {
    await goTo(page, v);
    await noSideways(page, `owner ${v} at 200 % text`);
  }
});

test('rotating a phone keeps the page and what was typed, and the keyboard does not hide the button', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await signInAs(page, 'david');
  await goTo(page, '/costs');
  await page.getByLabel('What for').fill('Diesel at the stage');
  await page.setViewportSize({ width: 844, height: 390 });
  await noSideways(page, 'costs, landscape');
  await expect(page.getByLabel('What for')).toHaveValue('Diesel at the stage');
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByLabel('What for')).toHaveValue('Diesel at the stage');
  // a short viewport stands in for the on-screen keyboard: the focused field and the submit button can both be scrolled into view
  await page.setViewportSize({ width: 390, height: 360 });
  await page.getByLabel('What for').blur();
  await page.getByLabel('What for').focus();
  await page.waitForTimeout(150);
  const [field, nav] = await Promise.all([
    page.getByLabel('What for').boundingBox(),
    page.locator('.nav').boundingBox(),
  ]);
  expect(
    field && nav && field.y >= 0 && field.y + field.height <= nav.y + 1,
    'the focused field is clear of the navigation bar',
  ).toBe(true);
  await page.getByRole('button', { name: 'Send for approval' }).scrollIntoViewIfNeeded();
  await expect(page.getByRole('button', { name: 'Send for approval' })).toBeInViewport();
});

test('the phone navigation bar never covers the end of a page', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 640 });
  await signInAs(page, 'david');
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  const last = page.locator('.foot p').last();
  const [footBox, navBox] = await Promise.all([
    last.boundingBox(),
    page.locator('.nav').boundingBox(),
  ]);
  expect(footBox && navBox && footBox.y + footBox.height <= navBox.y + 1).toBe(true);
});

/** A figure or a table heading broken across two lines ("2,80" / "0", "TARGE" / "T") is a defect, at any width. */
async function brokenTokens(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const out: string[] = [];
    const walker = document.createTreeWalker(
      document.querySelector('main') as Node,
      NodeFilter.SHOW_TEXT,
    );
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const el = n.parentElement;
      if (!el || getComputedStyle(el).visibility === 'hidden') continue;
      // content of a closed disclosure is not laid out, so it has no lines to break
      if (el.closest('details:not([open])') && !el.closest('summary')) continue;
      const inCell = el.closest('td, th');
      const text = n.textContent ?? '';
      const re = inCell ? /[\p{L}\p{N},.]+/gu : /\d[\d,]*\d|\d/g; // every word in a table (a hyphen is a legitimate break); figures elsewhere
      for (const m of text.matchAll(re)) {
        const r = document.createRange();
        r.setStart(n, m.index ?? 0);
        r.setEnd(n, (m.index ?? 0) + m[0].length);
        const rects = [...r.getClientRects()].filter((q) => q.width > 0);
        // fragments on different lines have different tops; a token on one line has one top
        if (new Set(rects.map((q) => Math.round(q.top))).size > 1)
          out.push(
            `${m[0]} in ${el.closest('table')?.querySelector('caption')?.textContent ?? el.tagName}`,
          );
      }
    }
    return out;
  });
}

for (const width of [320, 390]) {
  test(`no figure or table heading is broken across lines at ${width}px`, async ({ page }) => {
    test.setTimeout(180_000);
    await page.setViewportSize({ width, height: 780 });
    await signInAs(page, 'david');
    for (const v of ['/', '/costs', '/statement']) {
      await goTo(page, v);
      expect(await brokenTokens(page), `crew ${v} at ${width}px`).toEqual([]);
    }
    await goTo(page, '/statement');
    await page
      .getByRole('table', { name: /Settlement weeks/ })
      .getByRole('link')
      .first()
      .click();
    await expect(page.locator('main h1').first()).toBeVisible();
    expect(await brokenTokens(page), `crew week statement at ${width}px`).toEqual([]);
    await switchTo(page, 'owner');
    for (const v of ['/', '/days', '/weeks', '/approvals?tab=costs', '/setup?tab=vehicles']) {
      await goTo(page, v);
      expect(await brokenTokens(page), `owner ${v} at ${width}px`).toEqual([]);
    }
  });
}
