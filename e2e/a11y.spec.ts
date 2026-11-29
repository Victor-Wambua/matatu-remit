import AxeBuilder from '@axe-core/playwright';
import { mkdirSync, writeFileSync } from 'node:fs';
import type { Page } from '@playwright/test';
import { expect, signInAs, switchTo, test } from './fixtures.ts';
import { CREW_VIEWS, goTo, openFirstLink, OWNER_VIEWS } from './views.ts';

/**
 * Runs axe (WCAG 2.2 A and AA rules plus best practice) on every view at 320 and 1440 CSS px, in light and dark. Zero serious
 * or critical violations are allowed; anything lesser is listed in docs/measurements/axe.json, which ACCEPTANCE.md quotes.
 */
const WIDTHS = [320, 1440] as const;
const SCHEMES = ['light', 'dark'] as const;

interface Run {
  view: string;
  width: number;
  scheme: string;
  violations: { id: string; impact: string; nodes: number; help: string }[];
}
const results: Run[] = [];

async function scan(page: Page, view: string, width: number, scheme: string): Promise<void> {
  const r = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'])
    .analyze();
  results.push({
    view,
    width,
    scheme,
    violations: r.violations.map((v) => ({
      id: v.id,
      impact: v.impact ?? 'minor',
      nodes: v.nodes.length,
      help: v.help,
    })),
  });
  const bad = r.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
  expect(
    bad.map(
      (v) =>
        `${v.id} (${v.impact}) at ${view}: ${v.nodes
          .map((n) => n.target.join(' '))
          .slice(0, 3)
          .join(' | ')}`,
    ),
  ).toEqual([]);
}

for (const width of WIDTHS) {
  for (const scheme of SCHEMES) {
    test(`axe: every view at ${width}px, ${scheme}`, async ({ page }) => {
      test.setTimeout(480_000);
      await page.setViewportSize({ width, height: width < 500 ? 740 : 900 });
      await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
      await page.goto('/');
      await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
      await scan(page, 'sign-in', width, scheme);
      await signInAs(page, 'owner');
      for (const v of OWNER_VIEWS) {
        await goTo(page, v);
        await scan(page, `owner ${v}`, width, scheme);
      }
      await openFirstLink(page, '/days', /Closed days/);
      await scan(page, 'owner day detail', width, scheme);
      await openFirstLink(page, '/weeks', /Settlement weeks/);
      await scan(page, 'owner week statement', width, scheme);
      // a dialog is part of the view too
      await goTo(page, '/approvals?tab=costs');
      await page
        .getByRole('button', { name: /^Approve:/ })
        .first()
        .click();
      await expect(page.getByRole('dialog')).toBeVisible();
      await scan(page, 'owner approve dialog', width, scheme);
      await page.keyboard.press('Escape');
      await switchTo(page, 'david');
      for (const v of CREW_VIEWS) {
        await goTo(page, v);
        await scan(page, `crew ${v}`, width, scheme);
      }
      await openFirstLink(page, '/statement', /Settlement weeks/);
      await scan(page, 'crew week statement', width, scheme);
      await openFirstLink(page, '/', /recent payments/);
      await scan(page, 'crew receipt', width, scheme);
    });
  }
}

test.afterAll(() => {
  mkdirSync('docs/measurements', { recursive: true });
  const rest = results.flatMap((r) =>
    r.violations.map((v) => ({ ...v, where: `${r.view} ${r.width}px ${r.scheme}` })),
  );
  writeFileSync(
    'docs/measurements/axe.json',
    JSON.stringify({ runs: results.length, violations: rest }, null, 2),
  );
});
