import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import fc from 'fast-check';
import {
  addTotals,
  carryOf,
  describeRule,
  lineBalances,
  ruleReason,
  settleDay,
  ZERO_TOTALS,
  type CarryRule,
} from '../shared/settlement.ts';

const rules = fc.oneof(
  fc.constant<CarryRule>({ kind: 'full' }),
  fc.constant<CarryRule>({ kind: 'forgive' }),
  fc.integer({ min: 0, max: 50000 }).map<CarryRule>((capKes) => ({ kind: 'cap', capKes })),
);
const kes = fc.integer({ min: 0, max: 200000 });
const signed = fc.integer({ min: -200000, max: 200000 });
const input = fc.record({
  openingKes: signed,
  expectedKes: signed,
  remittedKes: kes,
  deductedKes: kes,
  manualWaivedKes: kes,
  rule: rules,
});

describe('carry rules (deterministic)', () => {
  it('full carries everything, forgive carries nothing, a cap keeps at most the cap', () => {
    assert.equal(carryOf(1200, { kind: 'full' }), 1200);
    assert.equal(carryOf(1200, { kind: 'forgive' }), 0);
    assert.equal(carryOf(1200, { kind: 'cap', capKes: 500 }), 500);
    assert.equal(carryOf(300, { kind: 'cap', capKes: 500 }), 300);
    assert.equal(carryOf(1200, { kind: 'cap', capKes: -5 }), 0);
    assert.equal(carryOf(0, { kind: 'full' }), 0);
    assert.equal(carryOf(-50, { kind: 'full' }), 0);
  });

  it('examples from the brief: a short day under each rule', () => {
    const base = {
      openingKes: 0,
      expectedKes: 3000,
      remittedKes: 2000,
      deductedKes: 0,
      manualWaivedKes: 0,
    };
    assert.deepEqual(settleDay({ ...base, rule: { kind: 'full' } }), {
      resultKes: 1000,
      waivedKes: 0,
      carriedKes: 1000,
      closingKes: 1000,
    });
    assert.deepEqual(settleDay({ ...base, rule: { kind: 'cap', capKes: 400 } }), {
      resultKes: 1000,
      waivedKes: 600,
      carriedKes: 400,
      closingKes: 400,
    });
    assert.deepEqual(settleDay({ ...base, rule: { kind: 'forgive' } }), {
      resultKes: 1000,
      waivedKes: 1000,
      carriedKes: 0,
      closingKes: 0,
    });
  });

  it('a surplus is carried as a visible credit, whatever the rule', () => {
    for (const rule of [
      { kind: 'full' },
      { kind: 'forgive' },
      { kind: 'cap', capKes: 100 },
    ] as CarryRule[]) {
      const r = settleDay({
        openingKes: 500,
        expectedKes: 3000,
        remittedKes: 3000,
        deductedKes: 700,
        manualWaivedKes: 0,
        rule,
      });
      assert.equal(r.resultKes, -700);
      assert.equal(r.carriedKes, -700);
      assert.equal(r.waivedKes, 0);
      assert.equal(r.closingKes, -200);
    }
  });

  it('deductions reduce the shortfall before the rule runs', () => {
    const r = settleDay({
      openingKes: 0,
      expectedKes: 3000,
      remittedKes: 1500,
      deductedKes: 1000,
      manualWaivedKes: 0,
      rule: { kind: 'full' },
    });
    assert.equal(r.carriedKes, 500);
  });
});

describe('settlement properties', () => {
  it('waived + remitted + carried + deducted equals expected, and closing = opening + carried', () => {
    fc.assert(
      fc.property(input, (i) => {
        const r = settleDay(i);
        assert.ok(
          lineBalances({
            openingKes: i.openingKes,
            expectedKes: i.expectedKes,
            remittedKes: i.remittedKes,
            deductedKes: i.deductedKes,
            waivedKes: r.waivedKes,
            carriedKes: r.carriedKes,
            closingKes: r.closingKes,
          }),
        );
      }),
      { numRuns: 2000 },
    );
  });

  it('carrying never exceeds the shortfall and is never negative on a shortfall', () => {
    fc.assert(
      fc.property(input, (i) => {
        const r = settleDay(i);
        if (r.resultKes > 0) assert.ok(r.carriedKes >= 0 && r.carriedKes <= r.resultKes);
        else assert.equal(r.carriedKes, r.resultKes);
      }),
    );
  });

  it('forgiving never waives more than the owner rule allows: forgive waives all, full waives none beyond manual', () => {
    fc.assert(
      fc.property(input, (i) => {
        const full = settleDay({ ...i, rule: { kind: 'full' } });
        assert.equal(full.waivedKes, i.manualWaivedKes);
        const forgive = settleDay({ ...i, rule: { kind: 'forgive' } });
        assert.equal(forgive.carriedKes, Math.min(0, forgive.resultKes));
      }),
    );
  });

  it('a surplus is never consumed by the day it arises on: more remitted never raises the closing balance', () => {
    fc.assert(
      fc.property(input, kes, (i, extra) => {
        const a = settleDay(i);
        const b = settleDay({ ...i, remittedKes: i.remittedKes + extra });
        assert.ok(b.closingKes <= a.closingKes);
      }),
    );
  });

  it('is deterministic', () => {
    fc.assert(fc.property(input, (i) => assert.deepEqual(settleDay(i), settleDay({ ...i }))));
  });
});

describe('totals and wording', () => {
  it('adds partial totals', () => {
    const t = addTotals(addTotals(ZERO_TOTALS, { targetKes: 100, remittedKes: 40 }), {
      targetKes: 50,
      carriedKes: 10,
      adjustedKes: -5,
    });
    assert.deepEqual(t, {
      targetKes: 150,
      adjustedKes: -5,
      expectedKes: 0,
      remittedKes: 40,
      deductedKes: 0,
      waivedKes: 0,
      carriedKes: 10,
    });
  });

  it('states the rule in words, and records a reason for what it forgives', () => {
    assert.match(describeRule({ kind: 'full' }), /carried forward in full/);
    assert.match(describeRule({ kind: 'cap', capKes: 500 }), /up to KES 500/);
    assert.match(describeRule({ kind: 'forgive' }), /forgiven/);
    assert.match(ruleReason({ kind: 'cap', capKes: 500 }), /above KES 500/);
    assert.match(ruleReason({ kind: 'forgive' }), /forgiven/);
    assert.match(ruleReason({ kind: 'full' }), /carried in full/);
  });
});
