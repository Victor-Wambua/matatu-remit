import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { all } from '../server/db/core.ts';
import { verifyBooks } from '../server/domain/books.ts';
import { decideDeduction, submitDeduction } from '../server/domain/deductions.ts';
import { createWaiver, raiseDispute, resolveDispute } from '../server/domain/disputes.ts';
import { reopenWeek, settleWeek, weekList, weekStatement } from '../server/domain/weeks.ts';
import { HttpError } from '../server/lib/errors.ts';
import { closeNext, openFleet, pay } from './helpers.ts';

const status = (n: number) => (e: unknown) => e instanceof HttpError && e.status === n;
const code = (c: string) => (e: unknown) => e instanceof HttpError && e.code === c;

describe('weekly statement', () => {
  it('adds the closed days of Monday to Sunday per vehicle and per crew, and both sides see the same numbers', async () => {
    const f = await openFleet();
    pay(f, f.wanjala, 2000);
    const id = submitDeduction(f.crewCtx(f.wanjala), {
      forDate: '2026-11-16',
      kind: 'fuel',
      amountKes: 800,
      reason: 'Fuel for the run',
      slipNo: 'A1',
    });
    decideDeduction(f.manager, id, 'approve', 'Slip seen');
    for (let i = 0; i < 7; i += 1) closeNext(f);
    const staff = await weekStatement(f.manager, '2026-11-22');
    assert.equal(staff.weekStart, '2026-11-16');
    assert.equal(staff.closedDays, 7);
    assert.equal(staff.state, 'ready');
    const a = staff.vehicles.find((v) => v.plate === 'KZA 101A');
    assert.equal(a?.totals.targetKes, 6 * 3000, 'Sunday has no target');
    assert.equal(a?.totals.remittedKes, 2000);
    assert.equal(a?.totals.deductedKes, 800);
    const mine = await weekStatement(f.crewCtx(f.wanjala), '2026-11-22');
    assert.equal(mine.vehicles.length, 1);
    const w = mine.vehicles[0]?.crews[0];
    assert.equal(w?.crewId, f.wanjala);
    assert.deepEqual(
      w?.totals,
      staff.vehicles.find((v) => v.plate === 'KZA 101A')?.crews.find((c) => c.crewId === f.wanjala)
        ?.totals,
    );
    assert.equal(mine.deductions.length, 1);
    assert.equal(mine.deductions[0]?.note, 'Fuel for the run');
  });

  it('a crew member cannot read another crew member’s statement', async () => {
    const f = await openFleet();
    closeNext(f);
    const mine = await weekStatement(f.crewCtx(f.akinyi), '2026-11-22');
    assert.ok(mine.vehicles.every((v) => v.crews.every((c) => c.crewId === f.akinyi)));
    // naming another crew member changes nothing: a crew member only ever gets their own statement
    const other = await weekStatement(f.crewCtx(f.akinyi), '2026-11-22', f.wanjala);
    assert.deepEqual(
      other.vehicles.flatMap((v) => v.crews.map((c) => c.crewId)),
      [f.akinyi],
    );
  });

  it('refuses a date that is not the last day of a settlement week', async () => {
    const f = await openFleet();
    await assert.rejects(
      weekStatement(f.owner, '2026-11-20'),
      (e) => e instanceof HttpError && e.field === 'weekEnd',
    );
  });
});

describe('settling and reopening', () => {
  it('needs all seven days closed, settles once, and detects any later difference', async () => {
    const f = await openFleet();
    for (let i = 0; i < 6; i += 1) closeNext(f);
    await assert.rejects(settleWeek(f.manager, '2026-11-22'), code('week_not_closed'));
    closeNext(f);
    const s = await settleWeek(f.manager, '2026-11-22');
    assert.equal(s.state, 'settled');
    assert.equal(s.version, 1);
    assert.equal(s.intact, true);
    await assert.rejects(settleWeek(f.owner, '2026-11-22'), code('already_settled'));
    assert.ok(verifyBooks(f.db).every((c) => c.ok));
  });

  it('only the owner reopens, with a reason; a change is then possible and a new version is settled', async () => {
    const f = await openFleet();
    pay(f, f.wanjala, 500);
    for (let i = 0; i < 7; i += 1) closeNext(f);
    await settleWeek(f.owner, '2026-11-22');
    await assert.rejects(reopenWeek(f.manager, '2026-11-22', 'Because'), status(403));
    await assert.rejects(
      reopenWeek(f.owner, '2026-11-22', ' '),
      (e) => e instanceof HttpError && e.field === 'reason',
    );
    f.clock.set('2026-11-23', 9);
    const dispute = raiseDispute(f.crewCtx(f.wanjala), '2026-11-18', 'Tuesday looks wrong');
    await assert.rejects(
      Promise.resolve().then(() => resolveDispute(f.owner, dispute, -300, 'Credit')),
      code('week_settled'),
    );
    const reopened = await reopenWeek(
      f.owner,
      '2026-11-22',
      'A dispute about Tuesday was found to be right',
    );
    assert.equal(reopened.state, 'reopened');
    assert.equal(reopened.reopenReason, 'A dispute about Tuesday was found to be right');
    resolveDispute(f.owner, dispute, -300, 'Credit');
    for (let i = 0; i < 1; i += 1) closeNext(f);
    const again = await settleWeek(f.owner, '2026-11-22');
    assert.equal(again.version, 2);
    assert.equal(again.history.length, 2);
    assert.equal(again.history[0]?.reopenReason, 'A dispute about Tuesday was found to be right');
    const audit = all<{ action: string }>(
      f.db,
      `SELECT action FROM audit_log WHERE entity = 'week' ORDER BY id`,
    ).map((r) => r.action);
    assert.deepEqual(audit, ['week.settle', 'week.reopen', 'week.settle']);
  });

  it('a waiver for a day outside the settled week is fine', async () => {
    const f = await openFleet();
    for (let i = 0; i < 8; i += 1) closeNext(f);
    await settleWeek(f.owner, '2026-11-22');
    f.clock.set('2026-11-24', 9);
    assert.doesNotThrow(() =>
      createWaiver(f.owner, {
        crewId: f.wanjala,
        amountKes: 100,
        reason: 'Goodwill',
        forDate: '2026-11-23',
      }),
    );
  });

  it('lists the weeks with their state', async () => {
    const f = await openFleet();
    assert.deepEqual(weekList(f.owner), []);
    assert.deepEqual(weekList(f.crewCtx(f.wanjala)), []);
    for (let i = 0; i < 9; i += 1) closeNext(f);
    await settleWeek(f.owner, '2026-11-22');
    const l = weekList(f.owner);
    assert.deepEqual(
      l.map((w) => [w.weekEnd, w.state, w.closedDays]),
      [
        ['2026-11-29', 'open', 2],
        ['2026-11-22', 'settled', 7],
      ],
    );
  });
});
