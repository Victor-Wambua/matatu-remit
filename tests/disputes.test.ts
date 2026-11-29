import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { all, get } from '../server/db/core.ts';
import { verifyBooks } from '../server/domain/books.ts';
import { crewPosition } from '../server/domain/calendar.ts';
import {
  createWaiver,
  listDisputes,
  raiseDispute,
  resolveDispute,
} from '../server/domain/disputes.ts';
import { crewJournalBalance } from '../server/domain/journal.ts';
import { settleWeek } from '../server/domain/weeks.ts';
import { HttpError } from '../server/lib/errors.ts';
import { closeNext, openFleet, pay } from './helpers.ts';

const status = (code: number) => (e: unknown) => e instanceof HttpError && e.status === code;
const code = (c: string) => (e: unknown) => e instanceof HttpError && e.code === c;

describe('disputes and adjustments', () => {
  it('a crew member queries a day and the owner resolves it with an adjustment, never an edit', async () => {
    const f = await openFleet();
    closeNext(f); // 16th: owes 3,000
    const before = {
      ...(get(
        f.db,
        `SELECT * FROM close_lines WHERE crew_id = ? AND date = '2026-11-16'`,
        f.wanjala,
      ) as object),
    };
    f.clock.set('2026-11-17', 9);
    const id = raiseDispute(
      f.crewCtx(f.wanjala),
      '2026-11-16',
      'I paid 1,500 in cash to the owner on the 16th',
    );
    const v = resolveDispute(f.owner, id, -1500, 'Cash confirmed with the owner. Credit given.');
    assert.equal(v.status, 'resolved');
    assert.equal(v.adjustmentKes, -1500);
    assert.deepEqual(
      {
        ...(get(
          f.db,
          `SELECT * FROM close_lines WHERE crew_id = ? AND date = '2026-11-16'`,
          f.wanjala,
        ) as object),
      },
      before,
    );
    assert.equal(crewJournalBalance(f.db, f.wanjala), 3000 - 1500);
    f.clock.set('2026-11-17', 21);
    closeNext(f);
    const l = get<Record<string, number>>(
      f.db,
      `SELECT * FROM close_lines WHERE crew_id = ? AND date = '2026-11-17'`,
      f.wanjala,
    ) as Record<string, number>;
    assert.equal(l.adjusted_kes, -1500);
    assert.equal(l.expected_kes, 3000 - 1500);
    assert.ok(verifyBooks(f.db).every((c) => c.ok));
  });

  it('a positive adjustment makes the crew owe more', async () => {
    const f = await openFleet();
    closeNext(f);
    f.clock.set('2026-11-17', 9);
    const id = raiseDispute(f.crewCtx(f.wanjala), '2026-11-16', 'Why is the target 3,000');
    resolveDispute(f.owner, id, 500, 'The target was right; there was an unrecorded fine.');
    assert.equal(crewPosition(f.db, f.wanjala, '2026-11-17').owedKes, 3000 + 500 + 3000);
  });

  it('resolving with 0 answers the query and moves no money', async () => {
    const f = await openFleet();
    closeNext(f);
    f.clock.set('2026-11-17', 9);
    const id = raiseDispute(f.crewCtx(f.wanjala), '2026-11-16', 'Is this right?');
    const v = resolveDispute(f.owner, id, 0, 'Checked: the figures are right.');
    assert.equal(v.adjustmentKes, null);
    assert.equal(all(f.db, 'SELECT id FROM adjustments').length, 0);
  });

  it('only the owner resolves, only once, and a note is needed', async () => {
    const f = await openFleet();
    closeNext(f);
    f.clock.set('2026-11-17', 9);
    const id = raiseDispute(f.crewCtx(f.wanjala), '2026-11-16', 'Query');
    assert.throws(() => resolveDispute(f.manager, id, 0, 'ok'), status(403));
    assert.throws(() => resolveDispute(f.crewCtx(f.wanjala), id, 0, 'ok'), status(403));
    assert.throws(
      () => resolveDispute(f.owner, id, 0, ' '),
      (e) => e instanceof HttpError && e.field === 'note',
    );
    resolveDispute(f.owner, id, 0, 'Done');
    assert.throws(() => resolveDispute(f.owner, id, 100, 'Again'), code('already_resolved'));
  });

  it('a crew member sees only their own queries and cannot query a day they were not on a vehicle', async () => {
    const f = await openFleet();
    raiseDispute(f.crewCtx(f.wanjala), '2026-11-16', 'Mine');
    raiseDispute(f.crewCtx(f.akinyi), '2026-11-16', 'Theirs');
    assert.deepEqual(
      listDisputes(f.crewCtx(f.wanjala)).map((d) => d.crewId),
      [f.wanjala],
    );
    assert.throws(
      () => raiseDispute(f.crewCtx(f.wanjala), '2026-11-16', 'Again'),
      code('duplicate_dispute'),
    );
    assert.throws(
      () => raiseDispute(f.crewCtx(f.wanjala), '2026-11-10', 'Before I started'),
      (e) => e instanceof HttpError && e.field === 'forDate',
    );
    assert.throws(
      () => raiseDispute(f.crewCtx(f.wanjala), '2026-11-20', 'Future'),
      (e) => e instanceof HttpError && e.field === 'forDate',
    );
  });
});

describe('waivers', () => {
  it('the owner waives part of what a crew member owes, with a reason, and it is audited', async () => {
    const f = await openFleet();
    closeNext(f);
    f.clock.set('2026-11-17', 9);
    createWaiver(f.owner, {
      crewId: f.wanjala,
      amountKes: 1000,
      reason: 'Goodwill after the breakdown',
    });
    assert.equal(crewJournalBalance(f.db, f.wanjala), 2000);
    const a = get<{ action: string; detail: string }>(
      f.db,
      `SELECT action, detail FROM audit_log WHERE action = 'waiver.create'`,
    );
    assert.match(a?.detail ?? '', /Goodwill after the breakdown/);
    f.clock.set('2026-11-17', 21);
    closeNext(f);
    const l = get<Record<string, number>>(
      f.db,
      `SELECT * FROM close_lines WHERE crew_id = ? AND date = '2026-11-17'`,
      f.wanjala,
    ) as Record<string, number>;
    assert.equal(l.waived_kes, 1000);
    assert.ok(verifyBooks(f.db).every((c) => c.ok));
  });

  it('is owner only, needs a reason, and cannot exceed what is owed', async () => {
    const f = await openFleet();
    closeNext(f);
    f.clock.set('2026-11-17', 9);
    assert.throws(
      () => createWaiver(f.manager, { crewId: f.wanjala, amountKes: 100, reason: 'Friend' }),
      status(403),
    );
    assert.throws(
      () => createWaiver(f.owner, { crewId: f.wanjala, amountKes: 100, reason: ' ' }),
      (e) => e instanceof HttpError && e.field === 'reason',
    );
    assert.throws(
      () => createWaiver(f.owner, { crewId: f.wanjala, amountKes: 9000, reason: 'Too much' }),
      (e) => e instanceof HttpError && e.field === 'amount',
    );
    assert.throws(
      () => createWaiver(f.owner, { crewId: f.akinyi, amountKes: 0, reason: 'Zero' }),
      (e) => e instanceof HttpError && e.field === 'amount',
    );
  });

  it('a crew member cannot waive their own balance', async () => {
    const f = await openFleet();
    assert.throws(
      () =>
        createWaiver(f.crewCtx(f.wanjala), { crewId: f.wanjala, amountKes: 100, reason: 'Please' }),
      status(403),
    );
  });
});

describe('a settled week is frozen', () => {
  async function settledWeek() {
    const f = await openFleet();
    pay(f, f.wanjala, 1000);
    for (let i = 0; i < 7; i += 1) closeNext(f);
    await settleWeek(f.owner, '2026-11-22');
    return f;
  }

  it('refuses an adjustment or waiver dated inside the week until the owner reopens it', async () => {
    const f = await settledWeek();
    f.clock.set('2026-11-23', 9);
    const id = raiseDispute(f.crewCtx(f.wanjala), '2026-11-17', 'Wrong day');
    assert.throws(() => resolveDispute(f.owner, id, -500, 'Fix'), code('week_settled'));
    assert.throws(
      () =>
        createWaiver(f.owner, {
          crewId: f.wanjala,
          amountKes: 100,
          reason: 'Fix the day',
          forDate: '2026-11-18',
        }),
      code('week_settled'),
    );
    assert.equal(all(f.db, 'SELECT id FROM adjustments').length, 0);
    // a zero-amount answer changes no numbers, so it is allowed
    assert.doesNotThrow(() => resolveDispute(f.owner, id, 0, 'Checked, nothing to change'));
  });
});
