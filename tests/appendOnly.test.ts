import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { run } from '../server/db/core.ts';
import { decideDeduction, submitDeduction } from '../server/domain/deductions.ts';
import { raiseDispute, resolveDispute } from '../server/domain/disputes.ts';
import { reopenWeek, settleWeek } from '../server/domain/weeks.ts';
import { closeNext, openFleet, pay } from './helpers.ts';

/** Every money table refuses UPDATE and DELETE in the database itself, whatever the application code does. */
describe('append-only tables', () => {
  it('the journal, remittances, receipts, closes, lines, waivers, adjustments, targets and the audit log refuse UPDATE and DELETE', async () => {
    const f = await openFleet();
    pay(f, f.wanjala, 1000);
    closeNext(f);
    f.clock.set('2026-11-17', 9);
    const id = raiseDispute(f.crewCtx(f.wanjala), '2026-11-16', 'Check please');
    resolveDispute(f.owner, id, -100, 'Adjusted');
    const { createWaiver } = await import('../server/domain/disputes.ts');
    createWaiver(f.owner, { crewId: f.wanjala, amountKes: 50, reason: 'Goodwill' });
    const edits: [string, string][] = [
      ['journal_entries', 'UPDATE journal_entries SET total_kes = 1'],
      ['journal_lines', 'UPDATE journal_lines SET amount_kes = 1'],
      ['remittances', 'UPDATE remittances SET amount_kes = 1'],
      ['receipts', `UPDATE receipts SET receipt_no = 'X'`],
      ['daily_closes', `UPDATE daily_closes SET early = 1`],
      ['close_lines', 'UPDATE close_lines SET remitted_kes = 1'],
      ['close_vehicles', 'UPDATE close_vehicles SET effective_kes = 1'],
      ['waivers', 'UPDATE waivers SET amount_kes = 1'],
      ['adjustments', 'UPDATE adjustments SET amount_kes = 1'],
      ['targets', 'UPDATE targets SET amount_kes = 1'],
      ['audit_log', `UPDATE audit_log SET action = 'x'`],
    ];
    for (const [table, sql] of edits) {
      assert.throws(() => run(f.db, sql), /append-only/, `UPDATE on ${table}`);
      assert.throws(() => run(f.db, `DELETE FROM ${table}`), /append-only/, `DELETE on ${table}`);
    }
  });

  it('a journal side cannot exceed its entry total', async () => {
    const f = await openFleet();
    run(
      f.db,
      `INSERT INTO journal_entries (at, biz_date, kind, ref_type, ref_id, total_kes) VALUES (0, '2026-11-16', 'x', 'x', '1', 100)`,
    );
    run(
      f.db,
      `INSERT INTO journal_lines (entry_id, account, side, amount_kes) VALUES (1, '1000', 'D', 100)`,
    );
    assert.throws(
      () =>
        run(
          f.db,
          `INSERT INTO journal_lines (entry_id, account, side, amount_kes) VALUES (1, '1000', 'D', 1)`,
        ),
      /exceeds the entry total/,
    );
  });
});

describe('the few tables that change state allow exactly one transition', () => {
  it('a decided deduction cannot change and cannot be deleted', async () => {
    const f = await openFleet();
    const id = submitDeduction(f.crewCtx(f.wanjala), {
      forDate: '2026-11-16',
      kind: 'fuel',
      amountKes: 500,
      reason: 'Fuel for the run',
      slipNo: '',
    });
    assert.throws(
      () => run(f.db, `UPDATE deductions SET amount_kes = 9 WHERE id = ?`, id),
      /only the decision can change|decision must be/,
    );
    decideDeduction(f.owner, id, 'approve', '');
    assert.throws(
      () => run(f.db, `UPDATE deductions SET status = 'rejected' WHERE id = ?`, id),
      /cannot change/,
    );
    assert.throws(() => run(f.db, 'DELETE FROM deductions'), /cannot be deleted/);
  });

  it('a resolved dispute cannot change; a settled week only moves to reopened', async () => {
    const f = await openFleet();
    closeNext(f);
    f.clock.set('2026-11-17', 9);
    const id = raiseDispute(f.crewCtx(f.wanjala), '2026-11-16', 'Query');
    assert.throws(
      () => run(f.db, `UPDATE disputes SET text = 'edited' WHERE id = ?`, id),
      /only the resolution can change/,
    );
    resolveDispute(f.owner, id, 0, 'Fine');
    assert.throws(
      () => run(f.db, `UPDATE disputes SET resolution = 'edited' WHERE id = ?`, id),
      /cannot change/,
    );
    for (let i = 0; i < 6; i += 1) closeNext(f);
    await settleWeek(f.owner, '2026-11-22');
    assert.throws(
      () => run(f.db, `UPDATE weeks SET status = 'reopened', checksum = 'x'`),
      /only the reopen fields can change/,
    );
    assert.throws(
      () => run(f.db, `UPDATE weeks SET checksum = 'x'`),
      /only a settled week can be reopened/,
    );
    assert.throws(() => run(f.db, 'DELETE FROM weeks'), /cannot be deleted/);
    await reopenWeek(f.owner, '2026-11-22', 'Correcting a day');
    assert.throws(() => run(f.db, `UPDATE weeks SET status = 'settled'`), /only a settled week/);
  });
});
