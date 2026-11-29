import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { all, get, run } from '../server/db/core.ts';
import { verifyBooks } from '../server/domain/books.ts';
import { crewPosition, dayPlan } from '../server/domain/calendar.ts';
import { closeDay, closeThrough } from '../server/domain/close.ts';
import { crewJournalBalance } from '../server/domain/journal.ts';
import {
  addHoliday,
  addGarageSpell,
  changeTarget,
  reduceDay,
  setRules,
} from '../server/domain/setup.ts';
import { HttpError } from '../server/lib/errors.ts';
import { closeNext, openFleet, pay } from './helpers.ts';

const line = (f: Awaited<ReturnType<typeof openFleet>>, crew: number, date: string) =>
  get<Record<string, number>>(
    f.db,
    'SELECT * FROM close_lines WHERE crew_id = ? AND date = ?',
    crew,
    date,
  ) as Record<string, number>;

describe('closing a day', () => {
  it('compares expected with remitted, carries a shortfall in full and keeps a snapshot', async () => {
    const f = await openFleet();
    pay(f, f.wanjala, 2000);
    const s = closeNext(f);
    assert.equal(s.date, '2026-11-16');
    const l = line(f, f.wanjala, '2026-11-16');
    assert.equal(l.target_kes, 3000);
    assert.equal(l.remitted_kes, 2000);
    assert.equal(l.carried_kes, 1000);
    assert.equal(l.waived_kes, 0);
    assert.equal(l.closing_kes, 1000);
    assert.equal(crewJournalBalance(f.db, f.wanjala), 1000);
    assert.ok(verifyBooks(f.db).every((c) => c.ok));
  });

  it('applies the owner rule: capped carries up to the cap and records the rest as waived with the rule as the reason', async () => {
    const f = await openFleet();
    setRules(f.owner, { cutoffMin: 1200, carry: { kind: 'cap', capKes: 400 }, settlementDow: 0 });
    pay(f, f.wanjala, 1000);
    closeNext(f);
    const l = line(f, f.wanjala, '2026-11-16');
    assert.equal(l.carried_kes, 400);
    assert.equal(l.waived_kes, 1600);
    assert.equal(l.rule_waived_kes, 1600);
    assert.equal(l.closing_kes, 400);
    const memo = get<{ memo: string }>(
      f.db,
      `SELECT memo FROM journal_entries WHERE kind = 'rule_waiver'`,
    );
    assert.match(memo?.memo ?? '', /above KES 400 is forgiven/);
  });

  it('forgive: nothing carries and everything short is waived', async () => {
    const f = await openFleet();
    setRules(f.owner, { cutoffMin: 1200, carry: { kind: 'forgive' }, settlementDow: 0 });
    closeNext(f);
    assert.equal(line(f, f.wanjala, '2026-11-16').closing_kes, 0);
    assert.equal(line(f, f.wanjala, '2026-11-16').waived_kes, 3000);
    assert.ok(verifyBooks(f.db).every((c) => c.ok));
  });

  it('a surplus is a visible credit, never silently consumed on the day it arises', async () => {
    const f = await openFleet();
    pay(f, f.wanjala, 4000);
    closeNext(f);
    const l = line(f, f.wanjala, '2026-11-16');
    assert.equal(l.carried_kes, -1000);
    assert.equal(l.closing_kes, -1000);
    assert.equal(
      crewPosition(f.db, f.wanjala, '2026-11-17').owedKes,
      3000 - 1000,
      'the credit shows as an opening balance and offsets the next day',
    );
  });

  it('days close in order, once each, and not before they have started', async () => {
    const f = await openFleet();
    closeNext(f);
    assert.throws(
      () => closeDay(f.owner, { date: '2026-11-16' }),
      (e) => e instanceof HttpError && e.code === 'already_closed',
    );
    f.clock.set('2026-11-20', 21);
    assert.throws(
      () => closeDay(f.owner, { date: '2026-11-19' }),
      (e) => e instanceof HttpError && e.code === 'close_in_order',
    );
    assert.throws(
      () => closeDay(f.owner, { date: '2026-11-21' }),
      (e) => e instanceof HttpError && e.code === 'close_in_order',
    );
    f.clock.set('2026-11-16', 21);
    assert.throws(
      () => closeDay(f.owner), // the next open day, 17 Nov, has not started
      (e) => e instanceof HttpError && e.field === 'date',
    );
  });

  it('the database itself refuses to close a day out of order', async () => {
    const f = await openFleet();
    closeNext(f);
    assert.throws(
      () =>
        run(
          f.db,
          `INSERT INTO daily_closes (date, closed_at, early, rule) VALUES ('2026-11-19', 0, 0, '{}')`,
        ),
      /date order/,
    );
  });

  it('closing before the cut-off asks for confirmation and is audited as early', async () => {
    const f = await openFleet();
    f.clock.set('2026-11-16', 14);
    assert.throws(
      () => closeDay(f.owner),
      (e) => e instanceof HttpError && e.code === 'before_cutoff',
    );
    closeDay(f.owner, { early: true });
    assert.equal(
      get<{ action: string }>(f.db, `SELECT action FROM audit_log WHERE entity = 'daily_close'`)
        ?.action,
      'day.close_early',
    );
    assert.equal(get<{ early: number }>(f.db, 'SELECT early FROM daily_closes')?.early, 1);
  });

  it('a payment after an early close counts for the next day, so the early close stays exact', async () => {
    const f = await openFleet();
    f.clock.set('2026-11-16', 14);
    pay(f, f.wanjala, 1000);
    closeDay(f.owner, { early: true });
    f.clock.set('2026-11-16', 18);
    pay(f, f.wanjala, 2000);
    assert.equal(line(f, f.wanjala, '2026-11-16').remitted_kes, 1000);
    assert.equal(
      all<{ credit_date: string }>(f.db, 'SELECT credit_date FROM remittances ORDER BY id').at(-1)
        ?.credit_date,
      '2026-11-17',
    );
  });

  it('closeThrough closes every open day and the books still verify', async () => {
    const f = await openFleet();
    f.clock.set('2026-11-20', 21);
    const out = closeThrough(f.owner, '2026-11-20');
    assert.equal(out.length, 5);
    assert.ok(verifyBooks(f.db).every((c) => c.ok));
  });
});

describe('what a day is', () => {
  it('Sunday is off by default, so no target accrues and the crew owes nothing', async () => {
    const f = await openFleet();
    f.clock.set('2026-11-22', 21); // Sunday
    closeThrough(f.owner, '2026-11-22');
    assert.equal(line(f, f.wanjala, '2026-11-22').target_kes, 0);
    assert.equal(
      get<{ status: string }>(
        f.db,
        `SELECT status FROM close_vehicles WHERE date = '2026-11-22' AND vehicle_id = ?`,
        f.a,
      )?.status,
      'off_weekday',
    );
  });

  it('a public holiday and a garage spell remove the target; a breakdown reduces it', async () => {
    const f = await openFleet();
    addHoliday(f.owner, '2026-11-17', 'Invented holiday');
    addGarageSpell(f.owner, {
      vehicleId: f.a,
      from: '2026-11-18',
      to: '2026-11-18',
      reason: 'Gearbox',
    });
    f.clock.set('2026-11-19', 13);
    reduceDay(f.owner, {
      vehicleId: f.a,
      date: '2026-11-19',
      reducedKes: 1200,
      reason: 'Broke down at noon',
    });
    const plan = (d: string) => dayPlan(f.db, d).find((p) => p.vehicleId === f.a);
    assert.equal(plan('2026-11-17')?.status, 'holiday');
    assert.equal(plan('2026-11-18')?.status, 'garage');
    assert.equal(plan('2026-11-19')?.effectiveKes, 1200);
    assert.equal(plan('2026-11-19')?.reductionReason, 'Broke down at noon');
    f.clock.set('2026-11-19', 21);
    closeThrough(f.owner, '2026-11-19');
    assert.equal(line(f, f.wanjala, '2026-11-17').target_kes, 0);
    assert.equal(line(f, f.wanjala, '2026-11-18').target_kes, 0);
    assert.equal(line(f, f.wanjala, '2026-11-19').target_kes, 1200);
  });

  it('a garage spell, a holiday and a reduction cannot touch a closed day', async () => {
    const f = await openFleet();
    closeNext(f);
    const past = (e: unknown) => e instanceof HttpError && e.code === 'past_date';
    assert.throws(
      () =>
        addGarageSpell(f.owner, {
          vehicleId: f.a,
          from: '2026-11-16',
          to: '2026-11-16',
          reason: 'Too late',
        }),
      past,
    );
    assert.throws(() => addHoliday(f.owner, '2026-11-16', 'Too late'), past);
    assert.throws(
      () =>
        reduceDay(f.owner, {
          vehicleId: f.a,
          date: '2026-11-16',
          reducedKes: 1,
          reason: 'Too late',
        }),
      past,
    );
  });

  it('two crews on one vehicle in a day split the target by shift and always add up', async () => {
    const f = await openFleet();
    pay(f, f.akinyi, 1000);
    closeNext(f);
    assert.equal(line(f, f.akinyi, '2026-11-16').target_kes, 1200);
    assert.equal(line(f, f.barasa, '2026-11-16').target_kes, 800);
    assert.equal(line(f, f.akinyi, '2026-11-16').carried_kes, 200);
    assert.equal(line(f, f.barasa, '2026-11-16').carried_kes, 800);
  });

  it('a conductor owes nothing and has no close line', async () => {
    const f = await openFleet();
    closeNext(f);
    assert.equal(all(f.db, 'SELECT id FROM close_lines WHERE crew_id = ?', f.chebet).length, 0);
  });

  it('a target change takes effect from its date and never rewrites a past day', async () => {
    const f = await openFleet();
    closeNext(f); // 16th closed at 3,000
    f.clock.set('2026-11-17', 9);
    changeTarget(f.owner, {
      vehicleId: f.a,
      effectiveFrom: '2026-11-19',
      amountKes: 3500,
      reason: 'New fare',
    });
    f.clock.set('2026-11-19', 21);
    closeThrough(f.owner, '2026-11-19');
    assert.equal(line(f, f.wanjala, '2026-11-16').target_kes, 3000);
    assert.equal(line(f, f.wanjala, '2026-11-17').target_kes, 3000);
    assert.equal(line(f, f.wanjala, '2026-11-18').target_kes, 3000);
    assert.equal(line(f, f.wanjala, '2026-11-19').target_kes, 3500);
  });

  it('a target cannot start in the past, nor on a closed day', async () => {
    const f = await openFleet();
    closeNext(f);
    f.clock.set('2026-11-17', 9);
    assert.throws(
      () =>
        changeTarget(f.owner, {
          vehicleId: f.a,
          effectiveFrom: '2026-11-16',
          amountKes: 1,
          reason: 'x',
        }),
      (e) => e instanceof HttpError && e.code === 'past_date',
    );
    assert.throws(
      () =>
        changeTarget(f.owner, {
          vehicleId: f.a,
          effectiveFrom: '2026-11-16',
          amountKes: 3500,
          reason: 'Back-dated',
        }),
      (e) => e instanceof HttpError && e.code === 'past_date',
    );
    assert.doesNotThrow(() =>
      changeTarget(f.owner, {
        vehicleId: f.a,
        effectiveFrom: '2026-11-17',
        amountKes: 3500,
        reason: 'From today',
      }),
    );
  });
});
