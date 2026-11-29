import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { rig, type Client } from './httpHelpers.ts';

type Who = 'owner' | 'manager' | 'crew';
const ALL: Who[] = ['owner', 'manager', 'crew'];
const STAFF: Who[] = ['owner', 'manager'];
const OWNER: Who[] = ['owner'];
const CREW: Who[] = ['crew'];

/** Every route the app serves except sign-in, sign-out, "who am I" and health, with the roles allowed to use it. */
const MATRIX: [string, string, Who[]][] = [
  ['GET', '/api/dashboard', STAFF],
  ['GET', '/api/setup', STAFF],
  ['GET', '/api/days', STAFF],
  ['GET', '/api/days/:date', STAFF],
  ['GET', '/api/crews/:id/home', STAFF],
  ['GET', '/api/audit', STAFF],
  ['GET', '/api/books', STAFF],
  ['GET', '/api/logins', OWNER],
  ['POST', '/api/days/close', STAFF],
  ['POST', '/api/remittances/cash', STAFF],
  ['GET', '/api/receipts/:id', ALL],
  ['GET', '/api/deductions', ALL],
  ['POST', '/api/deductions', CREW],
  ['POST', '/api/deductions/:id/decide', STAFF],
  ['GET', '/api/disputes', ALL],
  ['POST', '/api/disputes', CREW],
  ['POST', '/api/disputes/:id/resolve', OWNER],
  ['POST', '/api/waivers', OWNER],
  ['GET', '/api/exceptions', STAFF],
  ['POST', '/api/exceptions/:id/resolve', STAFF],
  ['GET', '/api/weeks', STAFF],
  ['GET', '/api/weeks/:end', ALL],
  ['POST', '/api/weeks/:end/settle', STAFF],
  ['POST', '/api/weeks/:end/reopen', OWNER],
  ['GET', '/api/me/home', CREW],
  ['POST', '/api/vehicles', OWNER],
  ['POST', '/api/vehicles/:id/target', OWNER],
  ['POST', '/api/vehicles/:id/off-days', OWNER],
  ['POST', '/api/vehicles/:id/garage', OWNER],
  ['POST', '/api/garage/:id/end', OWNER],
  ['POST', '/api/vehicles/:id/reduce', OWNER],
  ['POST', '/api/crews', OWNER],
  ['POST', '/api/assignments', OWNER],
  ['POST', '/api/assignments/:id/end', OWNER],
  ['POST', '/api/calendar', OWNER],
  ['POST', '/api/calendar/remove', OWNER],
  ['POST', '/api/rules', OWNER],
  ['GET', '/api/pay/options', CREW],
  ['GET', '/api/pay/requests', CREW],
  ['POST', '/api/pay/requests', CREW],
  ['GET', '/api/pay/requests/:id', CREW],
];

const concrete = (path: string): string =>
  path.replace(':date', '2026-11-16').replace(':end', '2026-11-22').replace(':id', '1');

async function call(c: Client, method: string, path: string) {
  return method === 'GET' ? c.get(concrete(path)) : c.post(concrete(path), {});
}

describe('roles are enforced on every route', () => {
  it('the matrix covers every route the app serves, so a new route without a role test fails here', async () => {
    const r = await rig();
    // a route with middleware is listed once per handler, so de-duplicate
    const served = [
      ...new Set(
        r.app.routes
          .filter((x) => x.method !== 'ALL' && x.path.startsWith('/api/'))
          .map((x) => `${x.method} ${x.path}`)
          .filter((x) => !/\/api\/(auth\/|health)/.test(x)),
      ),
    ].sort();
    assert.deepEqual(served, MATRIX.map(([m, p]) => `${m} ${p}`).sort());
  });

  it('an anonymous caller gets 401 on every route', async () => {
    const r = await rig();
    const anon = await r.client();
    for (const [method, path] of MATRIX)
      assert.equal((await call(anon, method, path)).status, 401, `${method} ${path}`);
  });

  for (const who of ALL) {
    it(`a ${who} is allowed exactly what the matrix says, and gets 403 for everything else`, async () => {
      const r = await rig();
      const c = await r.client(who === 'crew' ? 'wanjala' : who);
      for (const [method, path, roles] of MATRIX) {
        const res = await call(c, method, path);
        if (roles.includes(who))
          assert.ok(
            res.status !== 401 && res.status !== 403,
            `${who} should reach ${method} ${path}, got ${res.status}`,
          );
        else assert.equal(res.status, 403, `${who} must not reach ${method} ${path}`);
      }
    });
  }
});

describe('a crew member is limited to their own records', () => {
  it('cannot read another crew member’s home, receipt, payment or statement lines', async () => {
    const r = await rig();
    const mine = await r.client('wanjala');
    const theirs = await r.client('akinyi');
    const staff = await r.client('manager');
    const cash = await staff.post('/api/remittances/cash', {
      crewId: r.f.akinyi,
      amountKes: 500,
      note: 'at the stage',
    });
    assert.equal(cash.status, 201);
    assert.equal((await theirs.get(`/api/receipts/${cash.body.data.id}`)).status, 200);
    assert.equal((await mine.get(`/api/receipts/${cash.body.data.id}`)).status, 404);
    assert.equal(
      (await mine.get('/api/receipts/999')).status,
      404,
      'a missing id and someone else’s look the same',
    );
    const home = await mine.get('/api/me/home');
    assert.equal(home.body.data.crew.id, r.f.wanjala);
    const week = await mine.get('/api/weeks/2026-11-22');
    assert.equal(week.status, 200);
    assert.ok(
      JSON.stringify(week.body).indexOf('Akinyi') === -1,
      'no other crew member appears in a crew statement',
    );
  });

  it('only ever sees their own deductions and queries', async () => {
    const r = await rig();
    const a = await r.client('wanjala');
    const b = await r.client('akinyi');
    await a.post('/api/deductions', {
      forDate: '2026-11-16',
      kind: 'fuel',
      amountKes: 1000,
      reason: 'Fuel for the run',
      slipNo: 'A1',
    });
    await b.post('/api/deductions', {
      forDate: '2026-11-16',
      kind: 'fuel',
      amountKes: 700,
      reason: 'Fuel for the run',
      slipNo: 'B1',
    });
    await a.post('/api/disputes', { forDate: '2026-11-16', text: 'Please check' });
    assert.deepEqual(
      (await a.get('/api/deductions')).body.data.map((d: { amountKes: number }) => d.amountKes),
      [1000],
    );
    assert.deepEqual(
      (await b.get('/api/deductions')).body.data.map((d: { amountKes: number }) => d.amountKes),
      [700],
    );
    assert.equal((await b.get('/api/disputes')).body.data.length, 0);
    assert.equal((await a.get('/api/disputes')).body.data.length, 1);
  });
});
