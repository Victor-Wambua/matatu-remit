import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { all, get } from '../server/db/core.ts';
import { verifyBooks } from '../server/domain/books.ts';
import { closeDay } from '../server/domain/close.ts';
import { decideDeduction, submitDeduction } from '../server/domain/deductions.ts';
import { crewJournalBalance } from '../server/domain/journal.ts';
import { HttpError } from '../server/lib/errors.ts';
import { openFleet, pay } from './helpers.ts';

/**
 * SQLite serialises writers and every domain action runs in one transaction, so two people acting on one resource at the
 * same moment is two calls in a row: the second must get a clear conflict and change nothing.
 */
describe('two people acting on one resource', () => {
  it('two staff closing the same day: one closes it, the other is told it is already closed', async () => {
    const f = await openFleet();
    f.clock.set('2026-11-16', 21);
    const results = await Promise.allSettled([
      Promise.resolve().then(() => closeDay(f.owner)),
      Promise.resolve().then(() => closeDay(f.manager)),
    ]);
    assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
    const failed = results.find((r) => r.status === 'rejected') as PromiseRejectedResult;
    assert.ok(
      failed.reason instanceof HttpError &&
        ['already_closed', 'date'].includes(
          failed.reason.code === 'unprocessable' ? 'date' : failed.reason.code,
        ),
    );
    assert.equal(all(f.db, 'SELECT id FROM daily_closes').length, 1);
    assert.equal(all(f.db, 'SELECT id FROM close_lines WHERE date = ?', '2026-11-16').length, 3);
    assert.ok(verifyBooks(f.db).every((c) => c.ok));
  });

  it('an owner and a manager deciding the same deduction: it is decided once and money moves once', async () => {
    const f = await openFleet();
    const id = submitDeduction(f.crewCtx(f.wanjala), {
      forDate: '2026-11-16',
      kind: 'fuel',
      amountKes: 900,
      reason: 'Fuel for the run',
      slipNo: '',
    });
    const results = await Promise.allSettled([
      Promise.resolve().then(() => decideDeduction(f.owner, id, 'approve', '')),
      Promise.resolve().then(() => decideDeduction(f.manager, id, 'reject', 'Not a vehicle cost')),
    ]);
    assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
    const status = get<{ status: string }>(
      f.db,
      'SELECT status FROM deductions WHERE id = ?',
      id,
    )?.status;
    assert.equal(crewJournalBalance(f.db, f.wanjala), status === 'approved' ? -900 : 0);
    const failed = results.find((r) => r.status === 'rejected') as PromiseRejectedResult;
    assert.equal((failed.reason as HttpError).code, 'already_decided');
  });

  it('the same cash payment recorded by two staff with one reference is recorded once', async () => {
    const f = await openFleet();
    const results = await Promise.allSettled([
      Promise.resolve().then(() => pay(f, f.wanjala, 500, 'cash:same-1')),
      Promise.resolve().then(() => pay(f, f.wanjala, 500, 'cash:same-1')),
    ]);
    assert.equal(
      results.every((r) => r.status === 'fulfilled'),
      true,
    );
    assert.equal(all(f.db, 'SELECT id FROM remittances').length, 1);
    assert.equal(crewJournalBalance(f.db, f.wanjala), -500);
  });
});
