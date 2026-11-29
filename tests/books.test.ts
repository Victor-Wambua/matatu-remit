import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { insert, run } from '../server/db/core.ts';
import { verifyBooks } from '../server/domain/books.ts';
import { post, trialBalance } from '../server/domain/journal.ts';
import { closeNext, openFleet, pay } from './helpers.ts';

const failing = (f: Awaited<ReturnType<typeof openFleet>>) =>
  verifyBooks(f.db)
    .filter((c) => !c.ok)
    .map((c) => c.id);

describe('the books check finds writes that bypass the domain code', () => {
  it('a clean book passes every check', async () => {
    const f = await openFleet();
    pay(f, f.wanjala, 1000);
    closeNext(f);
    assert.deepEqual(failing(f), []);
    assert.ok(verifyBooks(f.db).length >= 9);
  });

  it('flags money received with no journal entry', async () => {
    const f = await openFleet();
    run(
      f.db,
      `INSERT INTO remittances (crew_id, vehicle_id, amount_kes, method, credit_date, received_at, source_ref, created_at) VALUES (?,?,500,'cash','2026-11-16',0,'bypass:1',0)`,
      f.wanjala,
      f.a,
    );
    run(
      f.db,
      `INSERT INTO receipts (receipt_no, remittance_id, issued_at) VALUES ('MR-000001', 1, 0)`,
    );
    assert.ok(failing(f).includes('remittances'));
  });

  it('flags a receipt number with a gap', async () => {
    const f = await openFleet();
    pay(f, f.wanjala, 100);
    run(
      f.db,
      `INSERT INTO remittances (crew_id, vehicle_id, amount_kes, method, credit_date, received_at, source_ref, is_test, created_at) VALUES (?,?,1,'cash','2026-11-16',0,'bypass:2',1,0)`,
      f.wanjala,
      f.a,
    );
    run(
      f.db,
      `INSERT INTO receipts (receipt_no, remittance_id, is_test, issued_at) VALUES ('TEST-000009', 2, 1, 0)`,
    );
    assert.ok(failing(f).includes('receipts'));
  });

  it('flags an approved deduction with no journal entry', async () => {
    const f = await openFleet();
    run(
      f.db,
      `INSERT INTO deductions (crew_id, vehicle_id, for_date, kind, amount_kes, reason, status, submitted_at, counted_on) VALUES (?,?,'2026-11-16','fuel',500,'Bypass','approved',0,'2026-11-16')`,
      f.wanjala,
      f.a,
    );
    assert.ok(failing(f).includes('deductions'));
  });

  it('flags a crew balance that no longer equals its journal, and a skipped day', async () => {
    const f = await openFleet();
    closeNext(f);
    post(
      { db: f.db, now: f.clock.now, actor: f.owner.actor, requestId: 't' },
      {
        kind: 'bypass',
        refType: 'x',
        refId: 1,
        bizDate: '2026-11-16',
        lines: [
          { account: '1100', side: 'D', amount: 100, crewId: f.wanjala },
          { account: '4100', side: 'C', amount: 100 },
        ],
      },
    );
    assert.ok(failing(f).includes('balances'));
    const g = await openFleet();
    insert(
      g.db,
      `INSERT INTO daily_closes (date, closed_at, early, rule) VALUES ('2026-11-20', 0, 0, '{}')`,
    );
    assert.ok(failing(g).includes('order'));
  });

  it('flags a broken chain of opening and closing balances', async () => {
    const f = await openFleet();
    closeNext(f);
    closeNext(f);
    f.db.exec('DROP TRIGGER close_lines_no_update');
    run(
      f.db,
      `UPDATE close_lines SET opening_kes = 5, closing_kes = 5 + carried_kes WHERE date = '2026-11-17' AND crew_id = ?`,
      f.wanjala,
    );
    assert.ok(failing(f).includes('chain'));
  });
});

describe('the journal refuses what is not a balanced entry', () => {
  it('needs two lines, balanced sides, whole positive shillings and known accounts', async () => {
    const f = await openFleet();
    const ctx = { db: f.db, now: f.clock.now, actor: f.owner.actor, requestId: 't' };
    const base = { kind: 'x', refType: 'x', refId: 1, bizDate: '2026-11-16' };
    assert.throws(
      () => post(ctx, { ...base, lines: [{ account: '1000', side: 'D', amount: 5 }] }),
      /at least two lines/,
    );
    assert.throws(
      () =>
        post(ctx, {
          ...base,
          lines: [
            { account: '1000', side: 'D', amount: 5 },
            { account: '1100', side: 'C', amount: 4 },
          ],
        }),
      /Unbalanced/,
    );
    assert.throws(
      () =>
        post(ctx, {
          ...base,
          lines: [
            { account: '1000', side: 'D', amount: 5.5 },
            { account: '1100', side: 'C', amount: 5.5 },
          ],
        }),
      /whole shillings/,
    );
    assert.throws(
      () =>
        post(ctx, {
          ...base,
          lines: [
            { account: '9999' as never, side: 'D', amount: 5 },
            { account: '1100', side: 'C', amount: 5 },
          ],
        }),
      /Unknown account/,
    );
    assert.equal(trialBalance(f.db).length, 0);
    post(ctx, {
      ...base,
      lines: [
        { account: '1000', side: 'D', amount: 5 },
        { account: '1100', side: 'C', amount: 5 },
      ],
    });
    assert.deepEqual(
      trialBalance(f.db).map((r) => [r.account, r.debit, r.credit]),
      [
        ['1000', 5, 0],
        ['1100', 0, 5],
      ],
    );
  });
});
