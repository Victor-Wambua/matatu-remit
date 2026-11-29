import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { isValidPin } from '../server/auth.ts';
import { get } from '../server/db/core.ts';
import { PIN, rig } from './httpHelpers.ts';

describe('signing in', () => {
  it('starts a session whose cookie is HttpOnly, Secure and SameSite=Strict, and writes an audit row', async () => {
    const r = await rig();
    const c = await r.client();
    const res = await c.signIn('manager', PIN);
    assert.equal(res.status, 200);
    const cookie = res.headers.get('set-cookie') ?? '';
    assert.match(cookie, /remit_sid=/);
    assert.match(cookie, /HttpOnly/i);
    assert.match(cookie, /Secure/i);
    assert.match(cookie, /SameSite=Strict/i);
    assert.equal(res.body.data.user.role, 'manager');
    assert.equal(
      get<{ action: string }>(r.f.db, `SELECT action FROM audit_log WHERE action = 'auth.login'`)
        ?.action,
      'auth.login',
    );
  });

  it('answers a wrong PIN and an unknown user the same way', async () => {
    const r = await rig();
    const c = await r.client();
    const a = await c.signIn('manager', '000000');
    const b = await c.signIn('nobody', '000000');
    assert.equal(a.status, 401);
    assert.equal(b.status, 401);
    assert.equal(a.body.error.message, b.body.error.message);
    assert.equal(a.body.error.code, b.body.error.code);
  });

  it('locks the account after five wrong tries, with Retry-After, and unlocks after the wait', async () => {
    const r = await rig();
    const c = await r.client();
    for (let i = 0; i < 5; i += 1) assert.equal((await c.signIn('wanjala', '111111')).status, 401);
    const locked = await c.signIn('wanjala', PIN);
    assert.equal(locked.status, 429);
    assert.equal(locked.body.error.code, 'rate_limited');
    assert.ok(Number(locked.headers.get('retry-after')) >= 1);
    r.f.clock.advance(31_000);
    assert.equal((await c.signIn('wanjala', PIN)).status, 200);
  });

  it('doubles the lock each time up to a ceiling', async () => {
    const r = await rig();
    const c = await r.client();
    for (let i = 0; i < 5; i += 1) await c.signIn('wanjala', '111111');
    r.f.clock.advance(31_000);
    await c.signIn('wanjala', '111111'); // sixth wrong try: lock 60 s
    const second = await c.signIn('wanjala', PIN);
    assert.equal(second.status, 429);
    assert.ok(Number(second.headers.get('retry-after')) > 31);
  });

  it('only accepts a PIN of 6 to 12 digits', () => {
    for (const ok of ['123456', '123456789012']) assert.equal(isValidPin(ok), true);
    for (const bad of ['12345', '1234567890123', 'abcdef', '12 3456', 123456, null])
      assert.equal(isValidPin(bad), false);
  });
});

describe('sessions', () => {
  it('end after inactivity with a reason the page can show, and after the ceiling', async () => {
    const r = await rig();
    const c = await r.client('manager');
    assert.equal((await c.get('/api/auth/me')).status, 200);
    r.f.clock.advance(r.config.idleTimeoutMs + 1000);
    const idle = await c.get('/api/auth/me');
    assert.equal(idle.status, 401);
    assert.equal(idle.body.error.code, 'session_locked');
    const again = await c.get('/api/auth/me');
    assert.equal(again.status, 401);
    assert.equal(again.body.error.code, 'unauthorized');

    // an active session is kept alive by use, but never beyond the ceiling
    const d = await r.client('manager');
    const step = 10 * 60_000;
    let alive = 0;
    for (let t = 0; t < r.config.sessionTtlMs + 2 * step; t += step) {
      r.f.clock.advance(step);
      const res = await d.get('/api/auth/me');
      if (res.status !== 200) break;
      alive = t + step;
    }
    assert.ok(
      alive >= r.config.sessionTtlMs - step && alive <= r.config.sessionTtlMs,
      `ended after ${alive} ms`,
    );
    assert.equal((await d.get('/api/auth/me')).status, 401);
  });

  it('logout ends the session on the server', async () => {
    const r = await rig();
    const c = await r.client('wanjala');
    const cookie = c.cookie;
    assert.equal((await c.post('/api/auth/logout', {})).status, 200);
    const stale = await r.client();
    stale.cookie = cookie;
    assert.equal((await stale.get('/api/auth/me')).status, 401);
  });
});

describe('cross-site requests', () => {
  it('a state change without the CSRF token is refused', async () => {
    const r = await rig();
    const c = await r.client('owner');
    c.csrf = '';
    const res = await c.post('/api/rules', { cutoffMin: 1200, carry: 'full', settlementDow: 0 });
    assert.equal(res.status, 403);
  });

  it('a state change with a wrong token or from another origin is refused', async () => {
    const r = await rig();
    const c = await r.client('owner');
    const body = { cutoffMin: 1200, carry: 'full', settlementDow: 0 };
    c.csrf = 'not-the-token';
    assert.equal((await c.post('/api/rules', body)).status, 403);
    const good = await r.client('owner');
    assert.equal(
      (await good.post('/api/rules', body, { origin: 'https://evil.example' })).status,
      403,
    );
    assert.equal(
      (await good.post('/api/rules', body, { origin: 'http://remit.test' })).status,
      200,
    );
  });

  it('refuses an oversized body and a body that is not a JSON object', async () => {
    const r = await rig();
    const c = await r.client('owner');
    const big = await c.call('POST', '/api/rules', 'x'.repeat(1_100_000), {
      'content-length': '1100000',
    });
    assert.equal(big.status, 413);
    assert.equal((await c.post('/api/rules', '[1,2]')).status, 400);
    assert.equal((await c.post('/api/rules', 'not json')).status, 400);
    assert.equal(
      (
        await c.post('/api/rules', {
          cutoffMin: 1200,
          carry: 'full',
          settlementDow: 0,
          surprise: 1,
        })
      ).status,
      400,
    );
  });
});
