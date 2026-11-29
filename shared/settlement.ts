/**
 * Settlement maths for one crew and one closed day. Pure and total: every integer input in range gives an
 * answer, and the answer always satisfies the identity the database also enforces:
 *
 *   expected = remitted + deducted + waived + carried     (carried is signed: negative is a credit)
 *   closing  = opening + carried
 */
import { formatKes } from './money.ts';

export type CarryRule = { kind: 'full' } | { kind: 'cap'; capKes: number } | { kind: 'forgive' };

export interface DayInput {
  /** The crew's balance before the day: positive owes, negative is in credit. */
  openingKes: number;
  /** Target for the day plus any adjustments dated that day (signed). */
  expectedKes: number;
  remittedKes: number;
  /** Approved deductions counted on the day. */
  deductedKes: number;
  /** Waivers the owner entered for the day, before the rule runs. */
  manualWaivedKes: number;
  rule: CarryRule;
}

export interface DayResult {
  /** expected - remitted - deducted - manual waivers: positive is a shortfall, negative a surplus. */
  resultKes: number;
  /** Manual waivers plus whatever the rule forgave. */
  waivedKes: number;
  /** What stays in the balance: the shortfall the rule carries, or the surplus as a negative number. */
  carriedKes: number;
  closingKes: number;
}

/** What the rule keeps of a shortfall; the rest is waived. */
export function carryOf(shortfallKes: number, rule: CarryRule): number {
  if (shortfallKes <= 0) return 0;
  if (rule.kind === 'full') return shortfallKes;
  if (rule.kind === 'cap') return Math.min(shortfallKes, Math.max(0, rule.capKes));
  return 0;
}

export function settleDay(i: DayInput): DayResult {
  const resultKes = i.expectedKes - i.remittedKes - i.deductedKes - i.manualWaivedKes;
  const carriedKes = resultKes > 0 ? carryOf(resultKes, i.rule) : resultKes;
  const ruleWaived = resultKes > 0 ? resultKes - carriedKes : 0;
  return {
    resultKes,
    waivedKes: i.manualWaivedKes + ruleWaived,
    carriedKes,
    closingKes: i.openingKes + carriedKes,
  };
}

export interface ClosedLine {
  openingKes: number;
  expectedKes: number;
  remittedKes: number;
  deductedKes: number;
  waivedKes: number;
  carriedKes: number;
  closingKes: number;
}

/** The two identities every closed line must satisfy. */
export const lineBalances = (l: ClosedLine): boolean =>
  l.expectedKes === l.remittedKes + l.deductedKes + l.waivedKes + l.carriedKes &&
  l.closingKes === l.openingKes + l.carriedKes;

export interface Totals {
  targetKes: number;
  adjustedKes: number;
  expectedKes: number;
  remittedKes: number;
  deductedKes: number;
  waivedKes: number;
  carriedKes: number;
}

export const ZERO_TOTALS: Totals = {
  targetKes: 0,
  adjustedKes: 0,
  expectedKes: 0,
  remittedKes: 0,
  deductedKes: 0,
  waivedKes: 0,
  carriedKes: 0,
};

export function addTotals(a: Totals, l: Partial<Totals>): Totals {
  return {
    targetKes: a.targetKes + (l.targetKes ?? 0),
    adjustedKes: a.adjustedKes + (l.adjustedKes ?? 0),
    expectedKes: a.expectedKes + (l.expectedKes ?? 0),
    remittedKes: a.remittedKes + (l.remittedKes ?? 0),
    deductedKes: a.deductedKes + (l.deductedKes ?? 0),
    waivedKes: a.waivedKes + (l.waivedKes ?? 0),
    carriedKes: a.carriedKes + (l.carriedKes ?? 0),
  };
}

/** The sentence recorded as the reason when the rule forgives part of a shortfall. */
export function ruleReason(rule: CarryRule): string {
  if (rule.kind === 'forgive') return 'Owner rule: a daily shortfall is forgiven.';
  if (rule.kind === 'cap')
    return `Owner rule: a daily shortfall above ${formatKes(rule.capKes)} is forgiven.`;
  return 'Owner rule: a daily shortfall is carried in full.';
}

export function describeRule(rule: CarryRule): string {
  if (rule.kind === 'full') return 'A shortfall is carried forward in full.';
  if (rule.kind === 'cap')
    return `A shortfall is carried up to ${formatKes(rule.capKes)} a day; the rest is forgiven.`;
  return 'A shortfall is forgiven at the end of each day.';
}

/** Seven-day weeks ending on the settlement weekday (0 = Sunday). */
export const WEEK_DAYS = 7;
