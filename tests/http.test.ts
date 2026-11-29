import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { all } from '../server/db/core.ts';
import { verifyBooks } from '../server/domain/books.ts';
import { rig } from './httpHelpers.ts';

describe('the API end to end', () => {
  it('a crew member pays by prompt, the manager closes the day, the week is settled and printed from the same numbers', async () => {
    const r = await rig({ idleTimeoutMs: 100 * 86_400_000, sessionTtlMs: 100 * 86_400_000 });
    const crew = await r.client('wanjala');
    const staff = await r.client('manager');
    const start = await crew.post('/api/pay/requests', {
      amountKes: 2000,
      phone: '0712 000 111',
      provider: 'simulator',
    });
    assert.equal(start.status, 202);
    assert.equal(start.body.data.status, 'pending');
    r.f.clock.advance(6_000);
    const done = await crew.get(`/api/pay/requests/${start.body.data.id}`);
    assert.equal(done.body.data.status, 'succeeded');
    assert.equal(done.body.data.receiptNo, 'MR-000001');
    const receipt = await crew.get(`/api/receipts/${done.body.data.remittanceId}`);
    assert.equal(receipt.body.data.amountKes, 2000);
    assert.equal(receipt.body.data.crewName, 'Wanjala');

    for (let i = 0; i < 7; i += 1) {
      r.f.clock.set(`2026-11-${16 + i}`, 21);
      const closed = await staff.post('/api/days/close', {});
      assert.equal(closed.status, 200, JSON.stringify(closed.body));
    }
    const settled = await staff.post('/api/weeks/2026-11-22/settle', {});
    assert.equal(settled.body.data.state, 'settled');
    const owner = settled.body.data.vehicles.find((v: { plate: string }) => v.plate === 'KZA 101A');
    const mine = (await crew.get('/api/weeks/2026-11-22')).body.data.vehicles[0];
    assert.deepEqual(
      mine.crews[0].totals,
      owner.crews[0].totals,
      'both sides see the same numbers',
    );
    const books = await staff.get('/api/books');
    assert.ok(books.body.data.checks.every((c: { ok: boolean }) => c.ok));
    assert.ok(verifyBooks(r.f.db).every((c) => c.ok));
  });

  it('a double tap (same Idempotency-Key) on cash recording makes one remittance and replays the first answer', async () => {
    const r = await rig();
    const staff = await r.client('manager');
    const key = { 'Idempotency-Key': 'cash-key-0000001' };
    const [a, b] = await Promise.all([
      staff.post('/api/remittances/cash', { crewId: r.f.wanjala, amountKes: 800 }, key),
      staff.post('/api/remittances/cash', { crewId: r.f.wanjala, amountKes: 800 }, key),
    ]);
    assert.equal(a.status, 201);
    assert.equal(b.status, 201);
    assert.equal(a.body.data.id, b.body.data.id);
    assert.equal(all(r.f.db, 'SELECT id FROM remittances').length, 1);
    const clash = await staff.post(
      '/api/remittances/cash',
      { crewId: r.f.wanjala, amountKes: 900 },
      key,
    );
    assert.equal(clash.status, 409);
    assert.equal(clash.body.error.code, 'idempotency_conflict');
  });

  it('every create needs an Idempotency-Key', async () => {
    const r = await rig();
    const staff = await r.client('manager');
    const res = await staff.call(
      'POST',
      '/api/remittances/cash',
      { crewId: r.f.wanjala, amountKes: 800 },
      { 'Idempotency-Key': 'short' },
    );
    assert.equal(res.status, 400);
    assert.equal(res.body.error.code, 'idempotency_key_required');
  });

  it('errors say what happened and what to do, with the field, and never leak internals', async () => {
    const r = await rig();
    const staff = await r.client('manager');
    const bad = await staff.post('/api/remittances/cash', { crewId: r.f.wanjala, amountKes: 12.5 });
    assert.equal(bad.status, 400);
    assert.equal(bad.body.error.field, 'amountKes');
    assert.match(bad.body.error.message, /whole number of shillings/);
    const missing = await staff.get('/api/nothing-here');
    assert.equal(missing.status, 404);
    assert.deepEqual(Object.keys(missing.body.error).sort(), ['code', 'message']);
  });

  it('answers with the security headers on every response', async () => {
    const r = await rig();
    const c = await r.client();
    const res = await c.get('/api/health');
    assert.match(
      res.headers.get('content-security-policy') ?? '',
      /default-src 'self'.*script-src 'self'/,
    );
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(res.headers.get('referrer-policy'), 'no-referrer');
    assert.equal(res.headers.get('x-frame-options'), 'DENY');
    assert.match(res.headers.get('strict-transport-security') ?? '', /max-age=31536000/);
    assert.match(res.headers.get('permissions-policy') ?? '', /geolocation=\(\)/);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.ok(res.headers.get('x-request-id'));
  });

  it('the owner sets the carry rule and a crew member’s home shows it in words', async () => {
    const r = await rig();
    const owner = await r.client('owner');
    assert.equal(
      (
        await owner.post('/api/rules', {
          cutoffMin: 1140,
          carry: 'cap',
          capKes: 500,
          settlementDow: 0,
        })
      ).status,
      200,
    );
    const crew = await r.client('wanjala');
    const home = await crew.get('/api/me/home');
    assert.match(home.body.data.rule, /up to KES 500/);
    assert.equal(home.body.data.cutoffMin, 1140);
  });

  it('adds a crew member with a login atomically: a bad PIN leaves nothing behind', async () => {
    const r = await rig();
    const owner = await r.client('owner');
    const before = all(r.f.db, 'SELECT id FROM crews').length;
    const bad = await owner.post('/api/crews', {
      name: 'New Person',
      phone: '0712 345 678',
      username: 'newperson',
      pin: '123',
    });
    assert.equal(bad.status, 422);
    assert.equal(all(r.f.db, 'SELECT id FROM crews').length, before);
    const ok = await owner.post('/api/crews', {
      name: 'New Person',
      phone: '0712 345 678',
      username: 'newperson',
      pin: '654321',
    });
    assert.equal(ok.status, 201);
    const row = all<{ phone_masked: string; phone_hash: string }>(
      r.f.db,
      'SELECT phone_masked, phone_hash FROM crews ORDER BY id DESC LIMIT 1',
    )[0];
    assert.equal(row?.phone_masked, '2547****678');
    assert.match(row?.phone_hash ?? '', /^[0-9a-f]{64}$/);
    assert.equal(
      JSON.stringify(all(r.f.db, 'SELECT * FROM crews')).includes('712345678'),
      false,
      'the full number is not stored',
    );
  });
});
