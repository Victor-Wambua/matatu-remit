// Writes docs/API.md from real requests to the app (the server code, run in-process with the simulator as the gateway), so every
// example in it was run. Usage: npm run api-doc
import { writeFileSync } from 'node:fs';
import { rig, type Client } from '../tests/httpHelpers.ts';

const r = await rig({ idleTimeoutMs: 30 * 86_400_000, sessionTtlMs: 30 * 86_400_000 });
const out: string[] = [];
const fence = (v: unknown): string => '```json\n' + JSON.stringify(v, null, 2) + '\n```';
const trim = (v: unknown, depth = 0): unknown => {
  if (Array.isArray(v))
    return v.length > 2 && depth > 0
      ? [...v.slice(0, 2).map((x) => trim(x, depth + 1)), '...']
      : v.map((x) => trim(x, depth + 1));
  if (v && typeof v === 'object')
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, trim(x, depth + 1)]));
  return v;
};
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the examples read fields of JSON answers
async function show(
  who: Client,
  title: string,
  method: 'GET' | 'POST',
  path: string,
  body?: unknown,
  headers?: Record<string, string>,
): Promise<{ status: number; body: any }> {
  const res = method === 'GET' ? await who.get(path) : await who.post(path, body, headers);
  out.push(
    `### ${title}\n\n\`${method} ${path}\`${
      headers
        ? ` with \`${Object.entries(headers)
            .map(([k, v]) => `${k}: ${v}`)
            .join(', ')}\``
        : ''
    }\n`,
  );
  if (body !== undefined) out.push('Request body:\n\n' + fence(body) + '\n');
  out.push(`Response \`${res.status}\`:\n\n` + fence(trim(res.body)) + '\n');
  return res;
}

const crew = await r.client('wanjala');
const staff = await r.client('manager');
const owner = await r.client('owner');

out.push(`# API

The routes the page calls with \`fetch('/api/...')\`. In the demo the Hono app answers them inside the page; a Node or Worker deployment would serve the same routes.
Every example below was produced by running the request against the app (\`npm run api-doc\`) with the in-process simulator as the gateway and invented data.

**Conventions.** Bodies are JSON objects; unexpected fields are refused. Answers are \`{ "data": ... }\` or \`{ "error": { "code", "message", "field"? } }\`.
State-changing requests need the session cookie, the \`X-CSRF-Token\` returned by sign-in, a same-origin \`Origin\`, and an \`Idempotency-Key\` (8 to 128 printable
characters). The same key with the same body returns the first answer; with a different body it is refused with \`409 idempotency_conflict\`. Amounts are whole
shillings (integers). Dates are Nairobi calendar dates, \`YYYY-MM-DD\`. Roles are checked on every route; the table is in [THREATS.md](THREATS.md).
`);
out.push('## Sign in\n');
await show(await r.client(), 'Sign in', 'POST', '/api/auth/login', {
  username: 'wanjala',
  pin: '246810',
});
await show(
  await r.client(),
  'A wrong PIN looks the same as an unknown user',
  'POST',
  '/api/auth/login',
  { username: 'nobody', pin: '000000' },
);

out.push('## A crew member pays by prompt\n');
const start = await show(
  crew,
  'Start a prompt',
  'POST',
  '/api/pay/requests',
  { amountKes: 2000, phone: '0712 345 678', provider: 'simulator' },
  { 'Idempotency-Key': 'doc-pay-0000001' },
);
await show(
  crew,
  'The same request again returns the same payment',
  'POST',
  '/api/pay/requests',
  { amountKes: 2000, phone: '0712 345 678', provider: 'simulator' },
  { 'Idempotency-Key': 'doc-pay-0000001' },
);
await show(
  crew,
  'Over what is owed',
  'POST',
  '/api/pay/requests',
  { amountKes: 90000, phone: '0712 345 678', provider: 'simulator' },
  { 'Idempotency-Key': 'doc-pay-0000002' },
);
r.f.clock.advance(6000);
const done = await show(
  crew,
  'Poll until the gateway says succeeded',
  'GET',
  `/api/pay/requests/${start.body.data.id}`,
);
await show(crew, 'The receipt', 'GET', `/api/receipts/${done.body.data.remittanceId}`);
await show(crew, 'The crew member’s own home', 'GET', '/api/me/home');

out.push('## Costs, queries and approvals\n');
const cost = await show(crew, 'Record a cost', 'POST', '/api/deductions', {
  forDate: '2026-11-16',
  kind: 'fuel',
  amountKes: 1500,
  reason: 'Diesel on Ngong Road',
  slipNo: 'S-1042',
});
await show(staff, 'Approve it', 'POST', `/api/deductions/${cost.body.data.id}/decide`, {
  decision: 'approve',
  note: 'Slip seen',
});
await show(staff, 'A manager cannot waive', 'POST', '/api/waivers', {
  crewId: r.f.wanjala,
  amountKes: 100,
  reason: 'Friend',
});

out.push('## Closing days and the weekly statement\n');
for (let i = 0; i < 7; i += 1) {
  r.f.clock.set(`2026-11-${16 + i}`, 21);
  const res = await staff.post('/api/days/close', {});
  if (i === 0) {
    out.push(
      '### Close the oldest open day\n\n`POST /api/days/close`\n\nResponse `' +
        res.status +
        '` (the first of seven closes):\n\n' +
        fence(res.body) +
        '\n',
    );
  }
}
await show(staff, 'Close again: days close once, in order', 'POST', '/api/days/close', {});
await show(staff, 'Settle the week', 'POST', '/api/weeks/2026-11-22/settle', {});
await show(
  owner,
  'The statement a crew member and the owner both read (abridged)',
  'GET',
  '/api/weeks/2026-11-22',
);
await show(owner, 'The books check', 'GET', '/api/books');
await show(owner, 'Reopen is owner only, with a reason', 'POST', '/api/weeks/2026-11-22/reopen', {
  reason: 'Correcting a day after a query',
});

out.push('## Errors\n');
await show(crew, 'A crew member cannot reach a staff route', 'GET', '/api/dashboard');
await show(staff, 'Validation names the field', 'POST', '/api/remittances/cash', {
  crewId: r.f.wanjala,
  amountKes: 12.5,
});
writeFileSync('docs/API.md', out.join('\n'));
console.log('docs/API.md written');
