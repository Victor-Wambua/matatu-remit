import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import fc from 'fast-check';
import {
  formatAmount,
  formatKes,
  isKes,
  isPositiveKes,
  MAX_KES,
  parseKes,
  roundDiv,
} from '../shared/money.ts';
import { maskPhone, normalisePhone } from '../shared/phone.ts';
import {
  addDays,
  addMonths,
  currentPeriod,
  dayNumber,
  daysBetween,
  daysInMonth,
  dueDateFor,
  firstOfPeriod,
  formatDate,
  formatDateTime,
  formatPeriod,
  fromDayNumber,
  isDate,
  isPeriod,
  lastOfPeriod,
  nairobiDate,
  periodOf,
  startOfNairobiDay,
} from '../shared/time.ts';
import { describeFlags, reviewAdvice } from '../shared/gateway.ts';

describe('money', () => {
  it('knows whole shillings', () => {
    for (const ok of [0, 1, 1250, MAX_KES]) assert.equal(isKes(ok), true);
    for (const bad of [-1, 1.5, MAX_KES + 1, Number.NaN, '5', null])
      assert.equal(isKes(bad), false);
    assert.equal(isPositiveKes(0), false);
    assert.equal(isPositiveKes(1), true);
  });

  it('reads what a person types, and refuses cents and words', () => {
    assert.equal(parseKes('8000'), 8000);
    assert.equal(parseKes('8,000'), 8000);
    assert.equal(parseKes('KES 8,000'), 8000);
    assert.equal(parseKes('ksh. 8 000'), 8000);
    for (const bad of ['', '12.50', '-5', 'abc', '1e3', '99999999999'])
      assert.equal(parseKes(bad), null);
  });

  it('formats as KES 1,250 with a minus sign for a negative', () => {
    assert.equal(formatKes(1250), 'KES 1,250');
    assert.equal(formatKes(-500), '-KES 500');
    assert.equal(formatAmount(1234567), '1,234,567');
  });

  it('roundDiv rounds halves up and refuses non-integers', () => {
    assert.equal(roundDiv(5, 2), 3);
    assert.equal(roundDiv(4, 2), 2);
    assert.equal(roundDiv(1, 3), 0);
    assert.throws(() => roundDiv(-1, 2), RangeError);
    assert.throws(() => roundDiv(1, 0), RangeError);
    assert.throws(() => roundDiv(1.5, 2), RangeError);
    fc.assert(
      fc.property(
        fc.nat(1_000_000),
        fc.integer({ min: 1, max: 1000 }),
        (n, d) => Math.abs(roundDiv(n, d) - n / d) <= 0.5,
      ),
    );
  });
});

describe('time', () => {
  it('validates dates and periods', () => {
    assert.equal(isDate('2026-02-28'), true);
    assert.equal(isDate('2026-02-30'), false);
    assert.equal(isDate('2026-2-3'), false);
    assert.equal(isDate(5), false);
    assert.equal(isPeriod('2026-11'), true);
    assert.equal(isPeriod('2026-13'), false);
    assert.equal(isPeriod('1999-01'), false);
    assert.equal(isPeriod(null), false);
  });

  it('does day arithmetic exactly across months, years and leap days', () => {
    assert.equal(addDays('2026-11-30', 1), '2026-12-01');
    assert.equal(addDays('2027-03-01', -1), '2027-02-28');
    assert.equal(addDays('2028-03-01', -1), '2028-02-29');
    assert.equal(daysBetween('2026-11-16', '2026-11-23'), 7);
    assert.equal(fromDayNumber(dayNumber('2026-11-29')), '2026-11-29');
    assert.throws(() => dayNumber('2026-02-30'), RangeError);
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 5000 }),
        fc.integer({ min: -400, max: 400 }),
        (n, k) => daysBetween(addDays('2020-01-01', n), addDays('2020-01-01', n + k)) === k,
      ),
    );
  });

  it('a Nairobi day starts at 21:00 UTC the evening before', () => {
    assert.equal(nairobiDate(Date.parse('2026-11-28T20:59:59Z')), '2026-11-28');
    assert.equal(nairobiDate(Date.parse('2026-11-28T21:00:00Z')), '2026-11-29');
    assert.equal(startOfNairobiDay('2026-11-29'), Date.parse('2026-11-28T21:00:00Z'));
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 5000 }),
        (n) =>
          nairobiDate(startOfNairobiDay(addDays('2020-01-01', n))) === addDays('2020-01-01', n),
      ),
    );
  });

  it('periods, month lengths and display formats', () => {
    assert.equal(periodOf('2026-11-29'), '2026-11');
    assert.equal(currentPeriod(Date.parse('2026-11-30T22:00:00Z')), '2026-12');
    assert.equal(daysInMonth('2028-02'), 29);
    assert.throws(() => daysInMonth('2028-13'), RangeError);
    assert.equal(firstOfPeriod('2026-11'), '2026-11-01');
    assert.equal(lastOfPeriod('2026-11'), '2026-11-30');
    assert.equal(addMonths('2026-11', 2), '2027-01');
    assert.equal(addMonths('2026-01', -1), '2025-12');
    assert.throws(() => addMonths('x', 1), RangeError);
    assert.equal(dueDateFor('2026-11', 5), '2026-11-05');
    assert.equal(formatDate('2026-11-29'), '29 Nov 2026');
    assert.equal(formatPeriod('2026-11'), 'November 2026');
    assert.match(formatDateTime(Date.parse('2026-11-28T18:30:00Z')), /28 Nov 2026, 21:30 EAT/);
  });
});

describe('phone numbers', () => {
  it('normalises Kenyan mobile numbers and refuses others', () => {
    for (const ok of ['0712345678', '+254712345678', '254712345678', '0712 345 678', '0112345678'])
      assert.ok(normalisePhone(ok));
    assert.equal(normalisePhone('0712345678'), '254712345678');
    for (const bad of ['12345', '0212345678', '+1555123456', '07123456789', 'abc'])
      assert.equal(normalisePhone(bad), null);
  });

  it('masks all but the first four and last three digits', () => {
    assert.equal(maskPhone('254712345678'), '2547****678');
  });
});

describe('gateway wording', () => {
  it('turns flags into sentences and gives next steps that never say paid', () => {
    assert.equal(describeFlags(['late_success', 'unknown_flag']).length, 1);
    for (const flags of [
      ['late_success'],
      ['callback_query_mismatch'],
      ['amount_mismatch'],
      ['push_outcome_unknown'],
      [],
    ]) {
      const a = reviewAdvice(flags);
      assert.ok(a.steps.length >= 2);
      assert.doesNotMatch(a.why, /\bpaid\b/i);
    }
  });
});
