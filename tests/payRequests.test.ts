import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { all, get } from '../server/db/core.ts';
import { verifyBooks } from '../server/domain/books.ts';
import { crewPosition } from '../server/domain/calendar.ts';
import { closeDay } from '../server/domain/close.ts';
import { listExceptions, resolveException } from '../server/domain/exceptions.ts';
import { crewJournalBalance } from '../server/domain/journal.ts';
import {
  createPayRequest,
  listPayRequests,
  refreshPayRequest,
  type Gateways,
} from '../server/domain/payRequests.ts';
import { GatewayError, type Gateway } from '../server/gateway/client.ts';
import { createSimulator } from '../server/gateway/simulator.ts';
import type { GatewayPayment } from '../shared/gateway.ts';
import { HttpError } from '../server/lib/errors.ts';
import { openFleet } from './helpers.ts';

async function setup() {
  const f = await openFleet();
  const ctx = f.crewCtx(f.wanjala);
  const sim = createSimulator({ now: ctx.now });
  const gateways: Gateways = {
    simulator: sim,
    gateway: createSimulator({ now: ctx.now, cap: 1_000 }),
    sandbox: createSimulator({ now: ctx.now, cap: 100 }),
  };
  const pay = (over: Partial<Parameters<typeof createPayRequest>[3]> = {}, c = ctx) =>
    createPayRequest(c, gateways, true, {
      amountKes: 2_000,
      phone: '0712 000 111',
      provider: 'simulator',
      idempotencyKey: 'key-0001-abcd',
      ...over,
    });
  return { f, ctx, sim, gateways, pay };
}

describe('remitting by prompt', () => {
  it('KES 2,000 of 3,000: confirming first, recorded only after the gateway says succeeded, receipt issued', async () => {
    const { f, ctx, gateways, pay } = await setup();
    const started = await pay();
    assert.equal(started.status, 'pending');
    assert.match(started.message, /nothing is marked paid until then/);
    assert.equal(crewJournalBalance(f.db, f.wanjala), 0);
    ctx.now(); // no-op: the clock is fixed until advanced
    f.clock.advance(2_000);
    assert.equal((await refreshPayRequest(ctx, gateways, started.id)).status, 'pending');
    assert.equal(crewJournalBalance(f.db, f.wanjala), 0, 'nothing recorded before success');
    f.clock.advance(5_000);
    const done = await refreshPayRequest(ctx, gateways, started.id);
    assert.equal(done.status, 'succeeded');
    assert.equal(done.receiptNo, 'MR-000001');
    assert.equal(crewJournalBalance(f.db, f.wanjala), -2_000);
    assert.equal(crewPosition(f.db, f.wanjala, '2026-11-16').owedKes, 1_000);
    assert.ok(verifyBooks(f.db).every((c) => c.ok));
  });

  it('a double tap on Pay (same key, concurrent) creates one request and one gateway payment', async () => {
    const { f, sim, pay } = await setup();
    const [a, b] = await Promise.all([pay(), pay()]);
    assert.equal(a.id, b.id);
    assert.equal(sim.state().payments.length, 1);
    assert.equal(all(f.db, 'SELECT id FROM payment_requests').length, 1);
  });

  it('the same key for a different amount is refused', async () => {
    const { pay } = await setup();
    await pay();
    await assert.rejects(pay({ amountKes: 2_500 }), /different payment/);
  });

  it('a reload mid-payment resumes the same request; polling after success many times records once', async () => {
    const { f, ctx, gateways, pay } = await setup();
    const r = await pay();
    assert.equal(listPayRequests(ctx)[0]?.id, r.id);
    assert.equal(listPayRequests(ctx)[0]?.status, 'pending');
    f.clock.advance(6_000);
    await Promise.all([1, 2, 3, 4].map(() => refreshPayRequest(ctx, gateways, r.id)));
    f.clock.advance(2_000);
    await refreshPayRequest(ctx, gateways, r.id);
    assert.equal(get<{ n: number }>(f.db, 'SELECT COUNT(*) AS n FROM remittances')?.n, 1);
  });

  it('a duplicate success message is recorded once (the gateway payment id is the key)', async () => {
    const { f, ctx, gateways, pay } = await setup();
    const r = await pay({ scenario: 'duplicate_callback' });
    f.clock.advance(5_000);
    await refreshPayRequest(ctx, gateways, r.id);
    f.clock.advance(5_000);
    await refreshPayRequest(ctx, gateways, r.id);
    assert.equal(get<{ n: number }>(f.db, 'SELECT COUNT(*) AS n FROM remittances')?.n, 1);
    assert.equal(crewJournalBalance(f.db, f.wanjala), -2_000);
  });

  for (const [scenario, status] of [
    ['insufficient_funds', 'failed'],
    ['wrong_pin', 'failed'],
    ['cancelled_by_user', 'cancelled'],
  ] as const) {
    it(`${scenario} ends as ${status} and records no money`, async () => {
      const { f, ctx, gateways, pay } = await setup();
      const r = await pay({ scenario });
      f.clock.advance(5_000);
      const done = await refreshPayRequest(ctx, gateways, r.id);
      assert.equal(done.status, status);
      assert.match(done.message, /nothing was charged/);
      assert.equal(get<{ n: number }>(f.db, 'SELECT COUNT(*) AS n FROM remittances')?.n, 0);
    });
  }

  it('no answer by the deadline times out and records nothing', async () => {
    const { f, ctx, gateways, pay } = await setup();
    const r = await pay({ scenario: 'timeout_no_callback' });
    f.clock.advance(91_000);
    const out = await refreshPayRequest(ctx, gateways, r.id);
    assert.equal(out.status, 'timed_out');
    assert.match(out.message, /do not pay twice/);
    assert.equal(get<{ n: number }>(f.db, 'SELECT COUNT(*) AS n FROM remittances')?.n, 0);
  });

  it('a late success is never applied: it waits in the exceptions queue until a person decides, then counts for the first open day', async () => {
    const { f, ctx, gateways, pay } = await setup();
    const r = await pay({ scenario: 'late_success' });
    f.clock.advance(91_000);
    assert.equal((await refreshPayRequest(ctx, gateways, r.id)).status, 'timed_out');
    f.clock.advance(15_000);
    const review = await refreshPayRequest(ctx, gateways, r.id);
    assert.equal(review.status, 'needs_review');
    assert.equal(review.needsPerson, true);
    assert.equal(crewJournalBalance(f.db, f.wanjala), 0);
    const ex = listExceptions(f.manager);
    assert.equal(ex.length, 1);
    assert.match(ex[0]?.why ?? '', /nothing was recorded/);
    f.clock.advance(2_000);
    await refreshPayRequest(ctx, gateways, r.id);
    assert.equal(listExceptions(f.manager).length, 1, 'asking again makes no second item');
    const resolved = resolveException(
      f.manager,
      ex[0]?.id ?? 0,
      'apply',
      'Saw KES 2,000 from that number in the M-Pesa statement',
    );
    assert.equal(resolved.status, 'applied');
    assert.equal(crewJournalBalance(f.db, f.wanjala), -2_000);
    assert.equal(listPayRequests(ctx)[0]?.needsPerson, false);
    assert.match(listPayRequests(ctx)[0]?.message ?? '', /A person checked/);
    assert.throws(
      () => resolveException(f.manager, ex[0]?.id ?? 0, 'dismiss', 'Again please'),
      (e) => e instanceof HttpError && e.code === 'already_resolved',
    );
    assert.ok(verifyBooks(f.db).every((c) => c.ok));
  });

  it('a person can dismiss an item with a note; nothing is recorded', async () => {
    const { f, ctx, gateways, pay } = await setup();
    const r = await pay({ scenario: 'callback_then_query_disagree' });
    f.clock.advance(5_000);
    assert.equal((await refreshPayRequest(ctx, gateways, r.id)).status, 'needs_review');
    const id = listExceptions(f.owner)[0]?.id ?? 0;
    assert.throws(
      () => resolveException(f.owner, id, 'dismiss', ' '),
      (e) => e instanceof HttpError && e.field === 'note',
    );
    resolveException(f.owner, id, 'dismiss', 'The money is not in the statement');
    assert.equal(crewJournalBalance(f.db, f.wanjala), 0);
  });

  it('a success that arrives after the daily close counts for the next day and the closed day is untouched', async () => {
    const { f, ctx, gateways, pay } = await setup();
    const r = await pay({ amountKes: 2_000 });
    f.clock.set('2026-11-16', 21);
    closeDay(f.owner); // closes the 16th with nothing remitted: the prompt is still unanswered
    const closed = {
      ...(get(
        f.db,
        `SELECT remitted_kes, closing_kes FROM close_lines WHERE crew_id = ? AND date = '2026-11-16'`,
        f.wanjala,
      ) as object),
    };
    f.clock.advance(60_000);
    const done = await refreshPayRequest(ctx, gateways, r.id);
    assert.equal(done.status, 'succeeded');
    assert.equal(done.creditDate, '2026-11-17');
    assert.equal(done.afterCloseFor, '2026-11-16');
    assert.deepEqual(
      {
        ...(get(
          f.db,
          `SELECT remitted_kes, closing_kes FROM close_lines WHERE crew_id = ? AND date = '2026-11-16'`,
          f.wanjala,
        ) as object),
      },
      closed,
    );
    assert.ok(verifyBooks(f.db).every((c) => c.ok));
  });

  it('a success with the wrong amount is refused as a mismatch and never applied', async () => {
    const { f, ctx } = await setup();
    const liar: Gateway = {
      config: async () => ({
        mode: 'x',
        currency: 'KES',
        limits: { amount_min: 1, amount_max: 1, publishable_key_max_amount: 1 },
        scenarios: [],
        moves_real_money: false,
      }),
      createPayment: async (input) => ({
        payment: payment({ amount: input.amount + 500, reference: input.reference }),
        replayed: false,
      }),
      getPayment: async () => payment({}),
    };
    const out = await createPayRequest(ctx, { simulator: liar }, false, {
      amountKes: 2_000,
      phone: '0712000111',
      provider: 'simulator',
      idempotencyKey: 'key-liar-0001',
    });
    assert.equal(out.status, 'needs_review');
    assert.ok(out.flags.includes('amount_mismatch'));
    assert.equal(crewJournalBalance(f.db, f.wanjala), 0);
  });

  it('a dropped connection leaves the request as creating, and a retry with the same key cannot charge twice', async () => {
    const { f, ctx, sim } = await setup();
    let calls = 0;
    const flaky: Gateway = {
      config: sim.config,
      getPayment: sim.getPayment,
      createPayment: async (input, key) => {
        calls += 1;
        const result = await sim.createPayment(input, key); // the gateway did get it...
        if (calls === 1) throw new GatewayError(0, 'gateway_unreachable', 'down'); // ...but the answer was lost
        return result;
      },
    };
    const input = {
      amountKes: 2_000,
      phone: '0712000111',
      provider: 'simulator' as const,
      idempotencyKey: 'key-flaky-0001',
    };
    const first = await createPayRequest(ctx, { simulator: flaky }, false, input);
    assert.equal(first.status, 'creating');
    const retry = await createPayRequest(ctx, { simulator: flaky }, false, input);
    assert.equal(retry.id, first.id);
    assert.equal(retry.status, 'pending');
    assert.equal(sim.state().payments.length, 1);
    assert.equal(get<{ n: number }>(f.db, 'SELECT COUNT(*) AS n FROM payment_requests')?.n, 1);
  });

  it('refuses a second prompt while one is waiting, an amount above what is owed, a bad number, and a role that cannot pay', async () => {
    const { f, pay } = await setup();
    await assert.rejects(
      pay({ amountKes: 3_500, idempotencyKey: 'key-over-0001' }),
      /up to KES 3,000/,
    );
    await assert.rejects(
      pay({ phone: '12345', idempotencyKey: 'key-bad-00001' }),
      /Safaricom number/,
    );
    await assert.rejects(pay({ amountKes: 0, idempotencyKey: 'key-zero-0001' }), /up to KES 3,000/);
    await pay();
    await assert.rejects(pay({ idempotencyKey: 'key-second-001' }), /already waiting/);
    await assert.rejects(
      pay({ idempotencyKey: 'key-mgr-00001' }, f.manager),
      (e) => e instanceof HttpError && e.status === 403,
    );
  });

  it('refuses when nothing is owed', async () => {
    const { f, pay } = await setup();
    const { recordRemittance } = await import('../server/domain/remit.ts');
    recordRemittance(f.manager, {
      crewId: f.wanjala,
      amountKes: 3_000,
      method: 'cash',
      sourceRef: 'cash:full1',
      receivedAt: f.clock.now(),
    });
    await assert.rejects(
      pay({ idempotencyKey: 'key-paid-0001' }),
      (e) => e instanceof HttpError && e.code === 'nothing_owed',
    );
  });

  it('two crew members paying at once each get their own receipt and their own balance', async () => {
    const { f, gateways } = await setup();
    const a = f.crewCtx(f.wanjala);
    const b = f.crewCtx(f.akinyi);
    const [ra, rb] = await Promise.all([
      createPayRequest(a, gateways, true, {
        amountKes: 1_000,
        phone: '0712000111',
        provider: 'simulator',
        idempotencyKey: 'key-a-000001',
      }),
      createPayRequest(b, gateways, true, {
        amountKes: 500,
        phone: '0712000222',
        provider: 'simulator',
        idempotencyKey: 'key-b-000001',
      }),
    ]);
    f.clock.advance(6_000);
    await Promise.all([
      refreshPayRequest(a, gateways, ra.id),
      refreshPayRequest(b, gateways, rb.id),
    ]);
    assert.equal(crewJournalBalance(f.db, f.wanjala), -1_000);
    assert.equal(crewJournalBalance(f.db, f.akinyi), -500);
    assert.deepEqual(
      all<{ receipt_no: string }>(f.db, 'SELECT receipt_no FROM receipts ORDER BY id').map(
        (r) => r.receipt_no,
      ),
      ['MR-000001', 'MR-000002'],
    );
  });

  it('a crew member cannot look at another crew member’s payment', async () => {
    const { f, ctx, gateways, pay } = await setup();
    const r = await pay();
    await assert.rejects(
      refreshPayRequest(f.crewCtx(f.akinyi), gateways, r.id),
      (e) => e instanceof HttpError && e.status === 404,
    );
    assert.equal(listPayRequests(f.crewCtx(f.akinyi)).length, 0);
    void ctx;
  });

  it('the mock gateway refuses over its KES 1,000 cap with a plain message and sends nothing', async () => {
    const { gateways, pay } = await setup();
    await assert.rejects(
      pay({ provider: 'gateway', amountKes: 2_000, idempotencyKey: 'key-cap-00001' }),
      /accepts up to KES 1,000/,
    );
    assert.equal(
      (gateways.gateway as ReturnType<typeof createSimulator>).state().payments.length,
      0,
    );
  });

  it('the sandbox needs the acknowledgement, never stores it, charges a flat KES 1 and records a test that changes no balance', async () => {
    const { f, ctx, gateways, pay } = await setup();
    await assert.rejects(
      pay({ provider: 'sandbox', idempotencyKey: 'key-sbx-00001' }),
      /real prompt/,
    );
    const r = await pay({
      provider: 'sandbox',
      sandboxAcknowledged: true,
      idempotencyKey: 'key-sbx-00002',
      amountKes: 2_000,
    });
    assert.equal(r.chargedKes, 1);
    assert.equal(r.amountKes, 2_000);
    f.clock.advance(5_000);
    const done = await refreshPayRequest(ctx, gateways, r.id);
    assert.equal(done.status, 'succeeded');
    assert.equal(done.isTest, true);
    assert.equal(done.receiptNo, 'TEST-000001');
    assert.match(done.message, /does not change what you owe/);
    assert.equal(crewJournalBalance(f.db, f.wanjala), 0);
    assert.equal(crewPosition(f.db, f.wanjala, '2026-11-16').owedKes, 3_000);
    assert.equal(
      all(f.db, `SELECT * FROM audit_log WHERE detail LIKE '%sandboxAcknowledged%'`).length,
      0,
    );
    assert.ok(verifyBooks(f.db).every((c) => c.ok));
  });

  it('scenarios are refused when not allowed', async () => {
    const { ctx, gateways } = await setup();
    await assert.rejects(
      createPayRequest(ctx, gateways, false, {
        amountKes: 100,
        phone: '0712000111',
        provider: 'simulator',
        scenario: 'wrong_pin',
        idempotencyKey: 'key-scn-00001',
      }),
      /not available/,
    );
  });

  it('a provider that is not configured is refused', async () => {
    const { ctx } = await setup();
    await assert.rejects(
      createPayRequest(ctx, {}, false, {
        amountKes: 100,
        phone: '0712000111',
        provider: 'gateway',
        idempotencyKey: 'key-none-0001',
      }),
      /not available/,
    );
  });
});

function payment(over: Partial<GatewayPayment>): GatewayPayment {
  return {
    id: 'pay_liar0001',
    reference: 'x',
    amount: 2_000,
    currency: 'KES',
    phone_masked: '2547****111',
    status: 'succeeded',
    mpesa_receipt: 'MOCKLIAR01',
    created_at: new Date(0).toISOString(),
    updated_at: new Date(0).toISOString(),
    expires_at: new Date(90_000).toISOString(),
    flags: [],
    ...over,
  };
}
