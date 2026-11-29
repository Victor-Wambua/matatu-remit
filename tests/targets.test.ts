import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import fc from 'fast-check';
import {
  dayStatus,
  daysOfMask,
  maskOf,
  proRata,
  splitByShare,
  targetOn,
  unassignedBp,
  vehicleDayTarget,
  weekdayOf,
  type TargetRow,
} from '../shared/targets.ts';
import { addDays } from '../shared/time.ts';
import { weekDates, weekEndOf, weekEndsBetween, weekStartOf } from '../shared/weeks.ts';

const date = fc.integer({ min: 0, max: 4000 }).map((n) => addDays('2020-01-01', n));

describe('weekday and masks', () => {
  it('knows the weekday of fixed dates', () => {
    assert.equal(weekdayOf('1970-01-01'), 4); // Thursday
    assert.equal(weekdayOf('2026-11-29'), 0); // Sunday
    assert.equal(weekdayOf('2026-11-30'), 1);
    assert.equal(weekdayOf('2024-02-29'), 4);
  });

  it('weekday advances by one each day, wrapping at seven', () => {
    fc.assert(fc.property(date, (d) => weekdayOf(addDays(d, 1)) === (weekdayOf(d) + 1) % 7));
  });

  it('mask round trips', () => {
    fc.assert(
      fc.property(fc.subarray([0, 1, 2, 3, 4, 5, 6]), (days) => {
        assert.deepEqual(daysOfMask(maskOf(days)), [...days].sort());
      }),
    );
  });
});

describe('effective-dated targets', () => {
  const rows: TargetRow[] = [
    { id: 1, effectiveFrom: '2026-01-01', amountKes: 3000 },
    { id: 2, effectiveFrom: '2026-03-01', amountKes: 3500 },
    { id: 3, effectiveFrom: '2026-03-01', amountKes: 3400 },
  ];

  it('is zero before any target exists', () => {
    assert.equal(targetOn(rows, '2025-12-31'), 0);
    assert.equal(targetOn([], '2026-01-01'), 0);
  });

  it('uses the latest row on or before the day, the later row winning a tie', () => {
    assert.equal(targetOn(rows, '2026-01-01'), 3000);
    assert.equal(targetOn(rows, '2026-02-28'), 3000);
    assert.equal(targetOn(rows, '2026-03-01'), 3400);
    assert.equal(targetOn(rows, '2030-01-01'), 3400);
  });

  it('a later row never changes the answer for an earlier day (history is not rewritten)', () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            id: fc.nat(1000),
            effectiveFrom: date,
            amountKes: fc.integer({ min: 0, max: 100000 }),
          }),
          { maxLength: 8 },
        ),
        fc.record({
          id: fc.constant(5000),
          effectiveFrom: date,
          amountKes: fc.integer({ min: 0, max: 100000 }),
        }),
        date,
        (existing, added, day) => {
          fc.pre(day < added.effectiveFrom);
          assert.equal(targetOn([...existing, added], day), targetOn(existing, day));
        },
      ),
    );
  });
});

describe('day status and the vehicle target', () => {
  const none = { offMask: 0, holiday: false, garage: false };
  it('prefers garage, then holiday, then the off weekday', () => {
    assert.equal(
      dayStatus('2026-11-29', { offMask: maskOf([0]), holiday: true, garage: true }),
      'garage',
    );
    assert.equal(
      dayStatus('2026-11-29', { offMask: maskOf([0]), holiday: true, garage: false }),
      'holiday',
    );
    assert.equal(
      dayStatus('2026-11-29', { offMask: maskOf([0]), holiday: false, garage: false }),
      'off_weekday',
    );
    assert.equal(
      dayStatus('2026-11-30', { offMask: maskOf([0]), holiday: false, garage: false }),
      'working',
    );
    assert.equal(dayStatus('2026-11-29', none), 'working');
  });

  it('is zero off the road and never above the base on a reduction', () => {
    assert.equal(vehicleDayTarget(3000, 'garage', null), 0);
    assert.equal(vehicleDayTarget(3000, 'holiday', 1000), 0);
    assert.equal(vehicleDayTarget(3000, 'off_weekday', null), 0);
    assert.equal(vehicleDayTarget(3000, 'working', null), 3000);
    assert.equal(vehicleDayTarget(3000, 'working', 1200), 1200);
    assert.equal(vehicleDayTarget(3000, 'working', 9000), 3000);
    assert.equal(vehicleDayTarget(3000, 'working', -5), 0);
  });

  it('property: the target is between zero and the base', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 100000 }),
        fc.constantFrom('working', 'off_weekday', 'holiday', 'garage' as const),
        fc.option(fc.integer({ min: -10, max: 200000 }), { nil: null }),
        (base, status, red) => {
          const t = vehicleDayTarget(base, status, red);
          assert.ok(t >= 0 && t <= base);
        },
      ),
    );
  });
});

describe('pro rata', () => {
  it('rounds to the shilling, halves up', () => {
    assert.equal(proRata(3000, 360, 720), 1500);
    assert.equal(proRata(3000, 361, 720), 1504); // 1504.17
    assert.equal(proRata(1001, 1, 2), 501);
    assert.equal(proRata(3000, 0, 720), 0);
    assert.equal(proRata(3000, 9999, 720), 3000);
    assert.equal(proRata(3000, -4, 720), 0);
    assert.throws(() => proRata(3000, 1, 0), RangeError);
  });

  it('property: between zero and the target, monotonic in minutes worked', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 100000 }),
        fc.integer({ min: 1, max: 1440 }),
        fc.integer({ min: 0, max: 1440 }),
        (target, day, worked) => {
          const a = proRata(target, worked, day);
          const b = proRata(target, worked + 1, day);
          assert.ok(a >= 0 && a <= target && b >= a);
        },
      ),
    );
  });
});

describe('splitByShare (shifts)', () => {
  it('splits a full target exactly, with the remainder to the largest fraction', () => {
    assert.deepEqual(splitByShare(3000, [6000, 4000]), [1800, 1200]);
    assert.deepEqual(splitByShare(1001, [5000, 5000]), [501, 500]);
    assert.deepEqual(splitByShare(100, [3333, 3333, 3334]), [33, 33, 34]);
    assert.deepEqual(splitByShare(3000, [10000]), [3000]);
  });

  it('assigns only the covered share when shares add up to less than 10,000', () => {
    assert.deepEqual(splitByShare(3000, [6000]), [1800]);
    assert.equal(unassignedBp([6000]), 4000);
    assert.equal(unassignedBp([6000, 4000]), 0);
    assert.deepEqual(splitByShare(3000, []), []);
    assert.deepEqual(splitByShare(3000, [0, 0]), [0, 0]);
  });

  it('refuses shares above 10,000 or not whole', () => {
    assert.throws(() => splitByShare(3000, [6000, 5000]), RangeError);
    assert.throws(() => splitByShare(3000, [-1]), RangeError);
    assert.throws(() => splitByShare(3000, [100.5]), RangeError);
  });

  it('property: parts are non-negative integers adding up to round(total * sum / 10,000)', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 1_000_000 }),
        fc.array(fc.integer({ min: 1, max: 10000 }), { minLength: 1, maxLength: 6 }),
        (total, raw) => {
          // normalise so the shares add up to at most 10,000
          const sum = raw.reduce((a, b) => a + b, 0);
          const shares = raw.map((s) => Math.floor((s * 10000) / Math.max(sum, 10000)));
          const parts = splitByShare(total, shares);
          const covered = shares.reduce((a, b) => a + b, 0);
          assert.ok(parts.every((p) => Number.isInteger(p) && p >= 0));
          assert.equal(
            parts.reduce((a, b) => a + b, 0),
            Math.floor((2 * total * covered + 10000) / 20000),
          );
          // no crew is more than one shilling away from its exact share
          parts.forEach((p, i) => assert.ok(Math.abs(p - (total * (shares[i] ?? 0)) / 10000) < 1));
        },
      ),
    );
  });

  it('property: shares adding up to 10,000 give the whole target to the shilling', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 1_000_000 }),
        fc.array(fc.integer({ min: 1, max: 100 }), { minLength: 1, maxLength: 5 }),
        (total, weights) => {
          const w = weights.reduce((a, b) => a + b, 0);
          const shares = weights.map((x) => Math.floor((x * 10000) / w));
          shares[0] = (shares[0] ?? 0) + (10000 - shares.reduce((a, b) => a + b, 0));
          const parts = splitByShare(total, shares);
          assert.equal(
            parts.reduce((a, b) => a + b, 0),
            total,
          );
        },
      ),
    );
  });
});

describe('settlement weeks', () => {
  it('a Sunday-ending week starts on Monday', () => {
    assert.equal(weekEndOf('2026-11-25', 0), '2026-11-29');
    assert.equal(weekEndOf('2026-11-29', 0), '2026-11-29');
    assert.equal(weekEndOf('2026-11-30', 0), '2026-12-06');
    assert.equal(weekStartOf('2026-11-29'), '2026-11-23');
    assert.deepEqual(weekDates('2026-11-29')[0], '2026-11-23');
    assert.equal(weekDates('2026-11-29').length, 7);
  });

  it('property: every date belongs to exactly one week, ending on the settlement weekday', () => {
    fc.assert(
      fc.property(date, fc.integer({ min: 0, max: 6 }), (d, dow) => {
        const end = weekEndOf(d, dow);
        assert.equal(weekdayOf(end), dow);
        assert.ok(weekDates(end).includes(d));
        assert.ok(end >= d && end < addDays(d, 7));
      }),
    );
  });

  it('lists the weeks spanned', () => {
    assert.deepEqual(weekEndsBetween('2026-11-25', '2026-12-08', 0), [
      '2026-11-29',
      '2026-12-06',
      '2026-12-13',
    ]);
  });
});
