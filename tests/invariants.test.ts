import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import fc from 'fast-check';
import { all, scalar } from '../server/db/core.ts';
import { verifyBooks } from '../server/domain/books.ts';
import { crewPosition, firstOpenDate } from '../server/domain/calendar.ts';
import { closeDay } from '../server/domain/close.ts';
import { decideDeduction, submitDeduction } from '../server/domain/deductions.ts';
import { createWaiver, raiseDispute, resolveDispute } from '../server/domain/disputes.ts';
import { setRules } from '../server/domain/setup.ts';
import { settleWeek } from '../server/domain/weeks.ts';
import { HttpError } from '../server/lib/errors.ts';
import { addDays, nairobiDate, startOfNairobiDay } from '../shared/time.ts';
import { openFleet, pay, type Fleet } from './helpers.ts';

type Op =
  | { t: 'pay'; crew: number; amount: number }
  | { t: 'deduct'; crew: number; amount: number; approve: boolean }
  | { t: 'close' }
  | { t: 'dispute'; amount: number }
  | { t: 'waive'; crew: number; amount: number }
  | { t: 'nextDay' }
  | { t: 'rule'; rule: number }
  | { t: 'settle' };

const op = fc.oneof(
  fc.record({
    t: fc.constant('pay' as const),
    crew: fc.nat(2),
    amount: fc.integer({ min: 1, max: 4000 }),
  }),
  fc.record({
    t: fc.constant('deduct' as const),
    crew: fc.nat(2),
    amount: fc.integer({ min: 1, max: 2500 }),
    approve: fc.boolean(),
  }),
  fc.record({ t: fc.constant('close' as const) }),
  fc.record({ t: fc.constant('dispute' as const), amount: fc.integer({ min: -800, max: 800 }) }),
  fc.record({
    t: fc.constant('waive' as const),
    crew: fc.nat(2),
    amount: fc.integer({ min: 1, max: 1500 }),
  }),
  fc.record({ t: fc.constant('nextDay' as const) }),
  fc.record({ t: fc.constant('rule' as const), rule: fc.nat(2) }),
  fc.record({ t: fc.constant('settle' as const) }),
);

const crews = (f: Fleet) => [f.wanjala, f.akinyi, f.barasa];
const owed = (f: Fleet) =>
  new Map(crews(f).map((c) => [c, crewPosition(f.db, c, nairobiDate(f.clock.now())).owedKes]));
const ignorable = (e: unknown) => e instanceof HttpError;

/** Apply one operation. Returns the change in each crew member's position that the operation explains. */
async function apply(f: Fleet, o: Op): Promise<Map<number, number>> {
  const explained = new Map(crews(f).map((c) => [c, 0]));
  const today = () => nairobiDate(f.clock.now());
  try {
    switch (o.t) {
      case 'pay': {
        const c = crews(f)[o.crew] as number;
        pay(f, c, o.amount);
        explained.set(c, -o.amount);
        break;
      }
      case 'deduct': {
        const c = crews(f)[o.crew] as number;
        const id = submitDeduction(f.crewCtx(c), {
          forDate: today(),
          kind: 'fuel',
          amountKes: o.amount,
          reason: 'Fuel for the day',
          slipNo: '',
        });
        const charged = scalar<number>(
          f.db,
          'SELECT crew_id FROM deductions WHERE id = ?',
          [id],
          0,
        );
        decideDeduction(f.manager, id, o.approve ? 'approve' : 'reject', 'Decided');
        if (o.approve) explained.set(charged, -o.amount);
        break;
      }
      case 'close': {
        const open = firstOpenDate(f.db);
        if (open > today()) break;
        if (open === today() && f.clock.now() < startOfNairobiDay(open) + 20 * 3_600_000)
          f.clock.set(open, 21);
        closeDay(f.owner);
        for (const l of all<{ crew_id: number; rule_waived_kes: number }>(
          f.db,
          'SELECT crew_id, rule_waived_kes FROM close_lines WHERE date = ?',
          open,
        ))
          explained.set(l.crew_id, 0 - l.rule_waived_kes);
        break;
      }
      case 'dispute': {
        const day = addDays(firstOpenDate(f.db), -1);
        if (day < '2026-11-16' || o.amount === 0) break;
        const id = raiseDispute(f.crewCtx(f.wanjala), day, 'Please check this day');
        resolveDispute(f.owner, id, o.amount, 'Checked and adjusted');
        explained.set(f.wanjala, o.amount);
        break;
      }
      case 'waive': {
        const c = crews(f)[o.crew] as number;
        createWaiver(f.owner, { crewId: c, amountKes: o.amount, reason: 'Goodwill' });
        explained.set(c, -o.amount);
        break;
      }
      case 'nextDay':
        f.clock.set(addDays(today(), 1), 8);
        break;
      case 'rule': {
        const carry = [{ kind: 'full' }, { kind: 'cap', capKes: 700 }, { kind: 'forgive' }][
          o.rule
        ] as { kind: 'full' } | { kind: 'cap'; capKes: number } | { kind: 'forgive' };
        setRules(f.owner, { cutoffMin: 1200, carry, settlementDow: 0 });
        break;
      }
      case 'settle': {
        const last = scalar<string | null>(f.db, 'SELECT MAX(date) FROM daily_closes', [], null);
        if (last)
          await settleWeek(
            f.owner,
            addDays(last, (7 - ((Date.parse(`${last}T00:00:00Z`) / 86_400_000 + 4) % 7)) % 7),
          );
        break;
      }
    }
  } catch (e) {
    if (!ignorable(e)) throw e;
    return new Map(crews(f).map((c) => [c, 0]));
  }
  return explained;
}

describe('invariants hold under any sequence of operations', () => {
  it('books balance, every crew position change is explained, and closed days never change', async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(op, { minLength: 1, maxLength: 40 }), async (ops) => {
        const f = await openFleet();
        for (const o of ops) {
          const closedBefore = JSON.stringify(all(f.db, 'SELECT * FROM close_lines ORDER BY id'));
          if (o.t === 'nextDay') f.clock.set(addDays(nairobiDate(f.clock.now()), 1), 8);
          const before = owed(f);
          const explained = await apply(f, o);
          if (o.t === 'nextDay') continue;
          const after = owed(f);
          for (const c of crews(f))
            assert.equal(
              (after.get(c) as number) - (before.get(c) as number),
              explained.get(c),
              `crew ${c} after ${JSON.stringify(o)}`,
            );
          // a closed line only ever gains rows; existing rows are untouched
          const closedAfter = JSON.parse(
            JSON.stringify(all(f.db, 'SELECT * FROM close_lines ORDER BY id')),
          ) as unknown[];
          const prior = JSON.parse(closedBefore) as unknown[];
          assert.deepEqual(closedAfter.slice(0, prior.length), prior);
        }
        const bad = verifyBooks(f.db).filter((c) => !c.ok);
        assert.deepEqual(bad, []);
      }),
      { numRuns: 60 },
    );
  });
});

describe('the settlement identity per closed line', () => {
  it('waived + remitted + carried + deducted equals expected on every line, for every rule', async () => {
    for (const carry of [
      { kind: 'full' },
      { kind: 'cap', capKes: 500 },
      { kind: 'forgive' },
    ] as const) {
      const f = await openFleet();
      setRules(f.owner, { cutoffMin: 1200, carry, settlementDow: 0 });
      pay(f, f.wanjala, 1234);
      pay(f, f.akinyi, 5000);
      for (let i = 0; i < 3; i += 1) {
        f.clock.set(firstOpenDate(f.db), 21);
        closeDay(f.owner);
      }
      const lines = all<Record<string, number>>(f.db, 'SELECT * FROM close_lines');
      assert.ok(lines.length > 0);
      for (const l of lines) {
        assert.equal(
          l.expected_kes,
          (l.remitted_kes as number) +
            (l.deducted_kes as number) +
            (l.waived_kes as number) +
            (l.carried_kes as number),
        );
        assert.equal(l.closing_kes, (l.opening_kes as number) + (l.carried_kes as number));
      }
    }
  });

  it('the database refuses a line that breaks the identity', async () => {
    const f = await openFleet();
    f.clock.set('2026-11-16', 21);
    closeDay(f.owner);
    const { run } = await import('../server/db/core.ts');
    assert.throws(
      () =>
        run(
          f.db,
          `INSERT INTO close_lines (close_id, date, crew_id, vehicle_id, share_bp, opening_kes, target_kes, adjusted_kes, expected_kes, remitted_kes, deducted_kes, waived_kes, carried_kes, closing_kes)
           VALUES (1, '2026-11-17', ?, ?, 10000, 0, 100, 0, 100, 0, 0, 0, 99, 99)`,
          f.wanjala,
          f.a,
        ),
      /CHECK constraint failed/,
    );
  });
});
