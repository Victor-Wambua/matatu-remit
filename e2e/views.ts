import type { Page } from '@playwright/test';
import { expect } from './fixtures.ts';

/** Every view of the app, by role. Dynamic ones (a week, a day, a receipt) are reached by following the first link. */
export const OWNER_VIEWS = [
  '/',
  '/days',
  '/approvals?tab=costs',
  '/approvals?tab=queries',
  '/approvals?tab=payments',
  '/approvals?tab=cash',
  '/weeks',
  '/setup?tab=rules',
  '/setup?tab=vehicles',
  '/setup?tab=crews',
  '/setup?tab=calendar',
  '/audit?tab=log',
  '/audit?tab=books',
  '/more',
  '/crew/5',
] as const;
export const CREW_VIEWS = ['/', '/pay', '/costs', '/queries', '/statement'] as const;

export async function goTo(page: Page, view: string): Promise<void> {
  await page.goto(`/#${view}`);
  await expect(page.locator('main h1').first()).toBeVisible();
  await page.waitForTimeout(250);
}

/** Open the first link in a table: a week, a closed day or a receipt. */
export async function openFirstLink(
  page: Page,
  view: string,
  table: RegExp | string,
): Promise<void> {
  await goTo(page, view);
  await page.getByRole('table', { name: table }).getByRole('link').first().click();
  await expect(page.locator('main h1').first()).toBeVisible();
  await page.waitForTimeout(250);
}
