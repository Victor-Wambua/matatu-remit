import { expect, openApp, openDetails, signInAs, switchTo, test } from './fixtures.ts';

/** The guided path of the demo, end to end, in the real page with the real server code. */

test('the owner sees which vehicles are short today, with the shortfall in numbers', async ({
  page,
}) => {
  await signInAs(page, 'owner');
  await expect(page.getByRole('heading', { level: 1, name: 'Today' })).toBeVisible();
  await expect(page.getByRole('table', { name: /remittances against target/ })).toBeVisible();
  await expect(page.locator('.glance').first()).toContainText('Still short');
  await expect(page.getByText('Waiting for you')).toBeVisible();
});

test('a crew member remits KES 2,000 by prompt: confirming first, then paid, with a receipt; a double tap sends one prompt', async ({
  page,
}) => {
  await signInAs(page, 'david');
  await expect(page.getByText('You owe now')).toBeVisible();
  await page.getByRole('link', { name: 'Pay by M-Pesa' }).click();
  await page.getByLabel('Amount', { exact: true }).fill('2000');
  await page.getByLabel('Phone number for the prompt').fill('0712 345 678');
  await expect(page.getByLabel('In-browser simulator')).toBeChecked();
  const send = page.getByRole('button', { name: 'Send the prompt' });
  await send.dblclick();
  await expect(page.getByRole('heading', { name: /Confirming with M-Pesa/ })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Paid', exact: true })).toBeVisible({
    timeout: 30_000,
  });
  await page.getByRole('link', { name: 'See the receipt' }).click();
  await expect(page.getByRole('heading', { name: 'Receipt', exact: true })).toBeVisible();
  await expect(page.locator('.receipt')).toContainText('KES 2,000');
  await page.getByRole('link', { name: 'Back' }).click();
  // one prompt only: exactly one new receipt for KES 2,000 today
  await expect(
    page.getByRole('table', { name: /recent payments/ }).getByRole('row', { name: /2,000/ }),
  ).toHaveCount(1);
});

test('a prompt that is cancelled records nothing and says so', async ({ page }) => {
  await signInAs(page, 'david');
  await page.getByRole('link', { name: 'Pay by M-Pesa' }).click();
  await page.getByLabel('Amount', { exact: true }).fill('500');
  await page.getByLabel('Phone number for the prompt').fill('0712345678');
  await page.getByLabel('What should the simulated phone do?').selectOption('cancelled_by_user');
  await page.getByRole('button', { name: 'Send the prompt' }).click();
  await expect(page.getByRole('heading', { name: 'Not paid' })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText(/nothing was charged/)).toBeVisible();
});

test('the sandbox is opt-in: it needs the acknowledgement, which is never remembered', async ({
  page,
}) => {
  await signInAs(page, 'david');
  await page.getByRole('link', { name: 'Pay by M-Pesa' }).click();
  await page.getByLabel('Safaricom sandbox').check();
  await expect(page.getByText(/sends a real prompt to the number you enter/).first()).toBeVisible();
  await page.getByLabel('Phone number for the prompt').fill('0712345678');
  await page.getByRole('button', { name: 'Send the prompt' }).click();
  await expect(page.getByText('Tick the box to continue.')).toBeVisible();
  await page.reload();
  await page.getByLabel('Safaricom sandbox').check();
  await expect(page.getByLabel(/I understand this sends a real prompt/)).not.toBeChecked();
});

test('a crew member records a fuel cost and the owner approves it', async ({ page }) => {
  await signInAs(page, 'david');
  await page.getByRole('link', { name: 'Costs', exact: true }).click();
  await page.getByLabel('Amount', { exact: true }).fill('1200');
  await page.getByLabel('What for').fill('Diesel at the Githurai stage');
  await page.getByLabel('Slip or receipt number').fill('S-77');
  await page.getByRole('button', { name: 'Send for approval' }).click();
  await expect(page.getByRole('table', { name: /Costs you have recorded/ })).toContainText(
    'Waiting',
  );
  await switchTo(page, 'owner');
  await page.getByRole('link', { name: 'Approvals', exact: true }).click();
  await page.getByRole('button', { name: /Approve: Fuel KES 1,200/ }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Approve', exact: true }).click();
  await expect(page.getByRole('table', { name: 'Decided' })).toContainText('Approved');
});

test('the owner closes the oldest open day and sees the shortfall carry; the day is then in the closed list', async ({
  page,
}) => {
  await signInAs(page, 'owner');
  await page.getByRole('link', { name: 'Days', exact: true }).click();
  await expect(page.getByRole('table', { name: /What closing .* will record/ })).toBeVisible();
  await page
    .getByRole('button', { name: /^Close .*/ })
    .first()
    .click();
  await page
    .getByRole('dialog')
    .getByRole('button', { name: /^Close / })
    .click();
  await expect(page.locator('.toast')).toContainText(/is closed/);
  await expect(
    page.getByRole('table', { name: 'Closed days, newest first' }).getByRole('row').nth(1),
  ).toBeVisible();
});

test('the weekly statement is the same for the owner and the crew member, can be settled and printed', async ({
  page,
}) => {
  await signInAs(page, 'owner');
  await page.getByRole('link', { name: 'Statements', exact: true }).click();
  // the latest complete week is ready to settle
  const ready = page
    .getByRole('table', { name: /Settlement weeks/ })
    .getByRole('row', { name: /Ready to settle/ });
  const weekName = (await ready.getByRole('link').textContent()) ?? '';
  await ready.getByRole('link').click();
  await expect(page.getByRole('heading', { level: 1, name: /Week of/ })).toBeVisible();
  await page.getByRole('button', { name: 'Settle this week' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Settle this week' }).click();
  await expect(page.getByText('The numbers still match what was settled.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Print' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Reopen this week' })).toBeVisible();
  const ownerRow = await page
    .getByRole('table', { name: /KZA 104D: totals per crew member/ })
    .locator('tbody tr')
    .first()
    .innerText();
  await switchTo(page, 'david');
  await page.getByRole('link', { name: 'Statement', exact: true }).click();
  await page
    .getByRole('table', { name: /Settlement weeks/ })
    .getByRole('link', { name: weekName })
    .click();
  const crewRow = await page
    .getByRole('table', { name: /KZA 104D: totals per crew member/ })
    .locator('tbody tr')
    .first()
    .innerText();
  expect(crewRow.replace(/\s+/g, ' ')).toBe(ownerRow.replace(/\s+/g, ' '));
});

test('a crew member queries a day and the owner answers it with an adjustment, never an edit', async ({
  page,
}) => {
  await signInAs(page, 'david');
  await page.getByRole('link', { name: 'Queries', exact: true }).click();
  await page
    .getByLabel('What looks wrong')
    .fill('I paid KES 300 in cash at the stage and it is missing.');
  await page.getByRole('button', { name: 'Send the query' }).click();
  await expect(page.getByRole('table', { name: /Queries you have sent/ })).toContainText(
    'Waiting for an answer',
  );
  await switchTo(page, 'owner');
  await page.getByRole('link', { name: 'Approvals', exact: true }).click();
  await page.getByRole('link', { name: 'Queries', exact: true }).click();
  await page.getByRole('button', { name: /Answer: David Njoroge/ }).click();
  const dlg = page.getByRole('dialog');
  await dlg.getByLabel('Adjustment', { exact: true }).selectOption('less');
  await dlg.getByLabel('Amount of the adjustment').fill('300');
  await dlg.getByLabel('Your answer').fill('Cash confirmed. KES 300 credited.');
  await dlg.getByRole('button', { name: 'Answer', exact: true }).click();
  await expect(page.getByRole('table', { name: 'Answered' })).toContainText('Cash confirmed');
});

test('Reset demo restores the starting fleet', async ({ page }) => {
  await signInAs(page, 'david');
  await page.getByRole('link', { name: 'Costs', exact: true }).click();
  await page.getByLabel('Amount', { exact: true }).fill('900');
  await page.getByLabel('What for').fill('Parking and a small repair');
  await page.getByRole('button', { name: 'Send for approval' }).click();
  await expect(page.getByRole('table', { name: /Costs you have recorded/ })).toContainText('900');
  await openDetails(page);
  await page.getByRole('button', { name: 'Reset demo' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Reset demo' }).click();
  await page.getByLabel('Username').focus();
  await page.getByText('Ready.', { exact: true }).waitFor();
  await page.getByLabel('Username').fill('david');
  await page.getByLabel('PIN').fill('135790');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByRole('link', { name: 'Costs', exact: true }).click();
  await expect(page.getByRole('table', { name: /Costs you have recorded/ })).not.toContainText(
    '900',
  );
});

test('roles are enforced in the page: a crew member cannot open a staff page and a manager cannot open set up', async ({
  page,
}) => {
  await signInAs(page, 'david');
  await page.goto('/#/approvals');
  await expect(
    page.getByRole('heading', { name: 'Your role cannot open that page' }),
  ).toBeVisible();
  await switchTo(page, 'manager');
  await page.goto('/#/setup');
  await expect(
    page.getByRole('heading', { name: 'Your role cannot open that page' }),
  ).toBeVisible();
  await expect(page.getByRole('link', { name: 'Set up' })).toHaveCount(0);
});

test('a wrong PIN is refused in plain words and keeps what was typed', async ({ page }) => {
  await openApp(page);
  await page.getByLabel('Username').fill('owner');
  await page.getByLabel('PIN').fill('000000');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByText('That username and PIN do not match.')).toBeVisible();
  await expect(page.getByLabel('Username')).toHaveValue('owner');
});

test('the demo banner is one short line on a phone, with the full text, the guided path, Reset and Source under Details', async ({
  page,
}) => {
  await openApp(page);
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 780 });
    const height = (await page.locator('.demo-bar').boundingBox())?.height ?? 999;
    expect(height, `banner height at ${width}px`).toBeLessThanOrEqual(60);
  }
  await expect(page.getByRole('button', { name: 'Reset demo' })).toBeHidden();
  await openDetails(page);
  await expect(page.getByText('The owner and crew views are in one browser')).toBeVisible();
  await expect(page.getByText('Try this')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Reset demo' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Source' }).first()).toBeVisible();
});

test('the sign-in page shows no status line; the engine is announced to screen readers only', async ({
  page,
}) => {
  await openApp(page);
  await expect(page.locator('#boot-status')).toHaveClass(/sr-only/);
  await expect(page.locator('#boot-status')).toHaveText('Ready.');
});

test('the database engine is not fetched until the sign-in form is touched', async ({ page }) => {
  const wasm: string[] = [];
  page.on('request', (r) => r.url().endsWith('.wasm') && wasm.push(r.url()));
  await page.goto('/');
  await page.getByRole('heading', { name: 'Sign in' }).waitFor();
  await page.waitForTimeout(1500);
  expect(wasm).toEqual([]);
  await page.getByLabel('Username').focus();
  await page.getByText('Ready.', { exact: true }).waitFor();
  expect(wasm.length).toBe(1);
});
