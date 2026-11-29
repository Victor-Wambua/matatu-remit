import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import fc from 'fast-check';
import { all, get, tx } from '../server/db/core.ts';
import { verifyBooks } from '../server/domain/books.ts';
import { crewPosition } from '../server/domain/calendar.ts';
import { crewJournalBalance } from '../server/domain/journal.ts';
import { receiptView, recordRemittance } from '../server/domain/remit.ts';
import { HttpError } from '../server/lib/errors.ts';
import { closeNext, openFleet, pay } from './helpers.ts';

describe('recording a remittance', () => {
  it('posts a balanced journal entry, a receipt and an audit row, and reduces what the crew owes', async () => {
    const f = await openFleet();
    const r = pay(f, f.wanjala, 2000);
    assert.equal(r.receiptNo, 'MR-000001');
    assert.equal(r.remittance.credit_date, '2026-11-16');
    assert.equal(crewJournalBalance(f.db, f.wanjala), -2000);
    // 3,000 target for today not yet accrued, so the live position is 1,000 owed
    assert.equal(crewPosition(f.db, f.wanjala, '2026-11-16').owedKes, 1000);
    const audit = get<{ action: string }>(
      f.db,
      `SELECT action FROM audit_log WHERE entity = 'remittance'`,
    );
    assert.equal(audit?.action, 'remit.record');
    assert.ok(verifyBooks(f.db).every((c) => c.ok));
  });

  it('is idempotent by source reference: a repeat changes nothing and returns the first entry', async () => {
    const f = await openFleet();
    const first = pay(f, f.wanjala, 1500, 'gw:gateway:pay_001');
    const again = pay(f, f.wanjala, 1500, 'gw:gateway:pay_001');
    assert.equal(again.replayed, true);
    assert.equal(again.remittance.id, first.remittance.id);
    assert.equal(again.receiptNo, first.receiptNo);
    assert.equal(all(f.db, 'SELECT id FROM remittances').length, 1);
    assert.equal(all(f.db, 'SELECT id FROM journal_entries').length, 1);
  });

  it('refuses the same reference for a different amount or a different crew member', async () => {
    const f = await openFleet();
    pay(f, f.wanjala, 1500, 'gw:gateway:pay_002');
    assert.throws(
      () => pay(f, f.wanjala, 1600, 'gw:gateway:pay_002'),
      (e) => e instanceof HttpError && e.code === 'source_ref_conflict',
    );
    assert.throws(
      () => pay(f, f.akinyi, 1500, 'gw:gateway:pay_002'),
      (e) => e instanceof HttpError && e.code === 'source_ref_conflict',
    );
  });

  it('refuses amounts that are not whole shillings above zero', async () => {
    const f = await openFleet();
    for (const bad of [0, -5, 1.5, 10_000_001, Number.NaN]) {
      assert.throws(
        () => pay(f, f.wanjala, bad),
        (e) => e instanceof HttpError && e.field === 'amount',
      );
    }
    assert.throws(
      () => pay(f, f.wanjala, 100, 'bad ref!'),
      (e) => e instanceof HttpError && e.field === 'sourceRef',
    );
  });

  it('numbers receipts without gaps even when a failure rolls a recording back', async () => {
    const f = await openFleet();
    pay(f, f.wanjala, 100);
    assert.throws(() =>
      tx(f.db, () => {
        pay(f, f.wanjala, 200);
        throw new Error('the rest of the request failed');
      }),
    );
    const r = pay(f, f.wanjala, 300);
    assert.equal(r.receiptNo, 'MR-000002');
    assert.ok(verifyBooks(f.db).find((c) => c.id === 'receipts')?.ok);
  });

  it('property: any number of remittances gives receipts 1..n and the journal matches the money', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(fc.integer({ min: 1, max: 5000 }), { minLength: 1, maxLength: 12 }),
        async (amounts) => {
          const f = await openFleet();
          amounts.forEach((a, i) => pay(f, f.wanjala, a, `cash:p${i}`));
          const nos = all<{ receipt_no: string }>(
            f.db,
            'SELECT receipt_no FROM receipts ORDER BY id',
          ).map((r) => r.receipt_no);
          assert.deepEqual(
            nos,
            amounts.map((_, i) => `MR-${String(i + 1).padStart(6, '0')}`),
          );
          assert.equal(crewJournalBalance(f.db, f.wanjala), -amounts.reduce((a, b) => a + b, 0));
          assert.ok(verifyBooks(f.db).every((c) => c.ok));
        },
      ),
      { numRuns: 25 },
    );
  });

  it('a sandbox test is receipted as a test and never changes a balance or a report', async () => {
    const f = await openFleet();
    const t = recordRemittance(f.manager, {
      crewId: f.wanjala,
      amountKes: 1,
      method: 'mpesa_prompt',
      sourceRef: 'gw:sandbox:pay_t1',
      receivedAt: f.clock.now(),
      isTest: true,
    });
    assert.equal(t.receiptNo, 'TEST-000001');
    assert.equal(crewJournalBalance(f.db, f.wanjala), 0);
    assert.equal(all(f.db, 'SELECT id FROM journal_entries').length, 0);
    assert.equal(crewPosition(f.db, f.wanjala, '2026-11-16').todayRemittedKes, 0);
    const real = pay(f, f.wanjala, 500);
    assert.equal(real.receiptNo, 'MR-000001');
    assert.ok(verifyBooks(f.db).every((c) => c.ok));
  });

  it('a payment received after its day closed counts for the next open day and says so', async () => {
    const f = await openFleet();
    closeNext(f); // 2026-11-16 closed
    f.clock.set('2026-11-16', 23); // a callback lands late on the closed day
    const r = pay(f, f.wanjala, 1000, 'gw:gateway:late1');
    assert.equal(r.remittance.credit_date, '2026-11-17');
    assert.equal(r.remittance.after_close_for, '2026-11-16');
    // the closed line is untouched
    const line = get<{ remitted_kes: number; closing_kes: number }>(
      f.db,
      `SELECT remitted_kes, closing_kes FROM close_lines WHERE crew_id = ? AND date = '2026-11-16'`,
      f.wanjala,
    );
    assert.deepEqual({ ...line }, { remitted_kes: 0, closing_kes: 3000 });
    assert.equal(crewPosition(f.db, f.wanjala, '2026-11-17').owedKes, 3000 - 1000 + 3000);
  });
});

describe('receipts and who may read them', () => {
  it('a crew member reads their own receipt and a stranger gets "not found"', async () => {
    const f = await openFleet();
    const r = pay(f, f.wanjala, 800);
    assert.equal(receiptView(f.crewCtx(f.wanjala), r.remittance.id).amountKes, 800);
    assert.equal(receiptView(f.manager, r.remittance.id).crewName, 'Wanjala');
    assert.throws(
      () => receiptView(f.crewCtx(f.akinyi), r.remittance.id),
      (e) => e instanceof HttpError && e.status === 404,
    );
    assert.throws(
      () => receiptView(f.manager, 99999),
      (e) => e instanceof HttpError && e.status === 404,
    );
  });

  it('a crew member cannot record money for another crew member', async () => {
    const f = await openFleet();
    assert.throws(
      () =>
        recordRemittance(f.crewCtx(f.akinyi), {
          crewId: f.wanjala,
          amountKes: 100,
          method: 'cash',
          sourceRef: 'cash:x1',
          receivedAt: f.clock.now(),
        }),
      (e) => e instanceof HttpError && e.status === 404,
    );
  });
});
