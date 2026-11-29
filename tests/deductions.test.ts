import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { get } from '../server/db/core.ts';
import { verifyBooks } from '../server/domain/books.ts';
import { crewPosition } from '../server/domain/calendar.ts';
import { decideDeduction, listDeductions, submitDeduction } from '../server/domain/deductions.ts';
import { crewJournalBalance } from '../server/domain/journal.ts';
import { HttpError } from '../server/lib/errors.ts';
import { closeNext, openFleet, pay } from './helpers.ts';

const fuel = (forDate: string, amountKes = 1500) => ({
  forDate,
  kind: 'fuel' as const,
  amountKes,
  reason: 'Diesel at the Total on Ngong Road',
  slipNo: 'S-1042',
});
const line = (f: Awaited<ReturnType<typeof openFleet>>, crew: number, date: string) =>
  get<Record<string, number>>(
    f.db,
    'SELECT * FROM close_lines WHERE crew_id = ? AND date = ?',
    crew,
    date,
  ) as Record<string, number>;

describe('deductions', () => {
  it('an approved deduction reduces what the crew owes that day and shows on the line', async () => {
    const f = await openFleet();
    const id = submitDeduction(f.crewCtx(f.wanjala), fuel('2026-11-16'));
    assert.equal(
      crewPosition(f.db, f.wanjala, '2026-11-16').owedKes,
      3000,
      'pending counts for nothing',
    );
    decideDeduction(f.manager, id, 'approve', 'Slip checked');
    assert.equal(crewPosition(f.db, f.wanjala, '2026-11-16').owedKes, 1500);
    pay(f, f.wanjala, 1000);
    closeNext(f);
    const l = line(f, f.wanjala, '2026-11-16');
    assert.equal(l.deducted_kes, 1500);
    assert.equal(l.carried_kes, 500);
    assert.ok(verifyBooks(f.db).every((c) => c.ok));
  });

  it('a conductor records a cost; it is charged to the accountable driver, never to the conductor', async () => {
    const f = await openFleet();
    const id = submitDeduction(f.crewCtx(f.chebet), fuel('2026-11-16', 800));
    const d = listDeductions(f.manager, { id })[0];
    assert.equal(d?.crewId, f.wanjala);
    decideDeduction(f.owner, id, 'approve', '');
    assert.equal(crewJournalBalance(f.db, f.chebet), 0);
    assert.equal(crewJournalBalance(f.db, f.wanjala), -800);
  });

  it('on a shift split a driver is charged for their own costs, not the other driver (regression: it once went to the larger share)', async () => {
    const f = await openFleet();
    const night = submitDeduction(f.crewCtx(f.barasa), {
      forDate: '2026-11-16',
      kind: 'fuel',
      amountKes: 500,
      reason: 'Fuel for the night shift',
      slipNo: '',
    });
    const day = submitDeduction(f.crewCtx(f.akinyi), {
      forDate: '2026-11-16',
      kind: 'fuel',
      amountKes: 700,
      reason: 'Fuel for the day shift',
      slipNo: '',
    });
    assert.equal(listDeductions(f.manager, { id: night })[0]?.crewId, f.barasa);
    assert.equal(listDeductions(f.manager, { id: day })[0]?.crewId, f.akinyi);
  });

  it('a decision is final: a second approve or a reject after approval is refused', async () => {
    const f = await openFleet();
    const id = submitDeduction(f.crewCtx(f.wanjala), fuel('2026-11-16'));
    decideDeduction(f.manager, id, 'approve', '');
    for (const d of ['approve', 'reject'] as const)
      assert.throws(
        () => decideDeduction(f.owner, id, d, 'Second thoughts'),
        (e) => e instanceof HttpError && e.code === 'already_decided',
      );
    assert.equal(crewJournalBalance(f.db, f.wanjala), -1500, 'money moved once');
  });

  it('a rejection needs a reason and moves no money', async () => {
    const f = await openFleet();
    const id = submitDeduction(f.crewCtx(f.wanjala), fuel('2026-11-16'));
    assert.throws(
      () => decideDeduction(f.manager, id, 'reject', ' '),
      (e) => e instanceof HttpError && e.field === 'note',
    );
    const v = decideDeduction(f.manager, id, 'reject', 'No slip attached');
    assert.equal(v.status, 'rejected');
    assert.equal(crewJournalBalance(f.db, f.wanjala), 0);
  });

  it('rejected after the day closed: the closed day is exactly as it was', async () => {
    const f = await openFleet();
    const id = submitDeduction(f.crewCtx(f.wanjala), fuel('2026-11-16'));
    pay(f, f.wanjala, 3000);
    closeNext(f);
    const before = { ...line(f, f.wanjala, '2026-11-16') };
    decideDeduction(f.manager, id, 'reject', 'Not a vehicle cost');
    assert.deepEqual({ ...line(f, f.wanjala, '2026-11-16') }, before);
    assert.equal(crewJournalBalance(f.db, f.wanjala), 0);
  });

  it('approved after the day closed: counts on the next open day, labelled late, closed day untouched', async () => {
    const f = await openFleet();
    const id = submitDeduction(f.crewCtx(f.wanjala), fuel('2026-11-16'));
    closeNext(f);
    const before = { ...line(f, f.wanjala, '2026-11-16') };
    const v = decideDeduction(f.manager, id, 'approve', 'Slip found');
    assert.equal(v.countedOn, '2026-11-17');
    assert.equal(v.late, true);
    assert.deepEqual({ ...line(f, f.wanjala, '2026-11-16') }, before);
    closeNext(f);
    assert.equal(line(f, f.wanjala, '2026-11-17').deducted_kes, 1500);
    assert.ok(verifyBooks(f.db).every((c) => c.ok));
  });

  it('validates who, when and how much', async () => {
    const f = await openFleet();
    const bad = (fn: () => unknown, field: string) =>
      assert.throws(fn, (e) => e instanceof HttpError && e.field === field);
    bad(() => submitDeduction(f.crewCtx(f.wanjala), fuel('2026-11-17')), 'forDate'); // future
    bad(() => submitDeduction(f.crewCtx(f.wanjala), fuel('2026-11-01')), 'forDate'); // too old (no assignment, and past the limit)
    bad(
      () =>
        submitDeduction(f.crewCtx(f.wanjala), { ...fuel('2026-11-16'), kind: 'bribe' as never }),
      'kind',
    );
    assert.throws(
      () => submitDeduction(f.manager, fuel('2026-11-16')),
      (e) => e instanceof HttpError && e.status === 403,
    );
  });

  it('a crew member sees only their own deductions; staff see all', async () => {
    const f = await openFleet();
    submitDeduction(f.crewCtx(f.wanjala), fuel('2026-11-16'));
    submitDeduction(f.crewCtx(f.akinyi), fuel('2026-11-16', 200));
    assert.equal(listDeductions(f.crewCtx(f.akinyi)).length, 1);
    assert.equal(listDeductions(f.crewCtx(f.akinyi))[0]?.crewId, f.akinyi);
    assert.equal(listDeductions(f.manager).length, 2);
    // asking for someone else's list is not an error and not a leak: the filter is always the caller's own crew
    assert.deepEqual(
      listDeductions(f.crewCtx(f.akinyi), { crewId: f.wanjala }).map((d) => d.crewId),
      [f.akinyi],
    );
  });

  it('only a person with the permission decides', async () => {
    const f = await openFleet();
    const id = submitDeduction(f.crewCtx(f.wanjala), fuel('2026-11-16'));
    assert.throws(
      () => decideDeduction(f.crewCtx(f.wanjala), id, 'approve', ''),
      (e) => e instanceof HttpError && e.status === 403,
    );
  });
});
