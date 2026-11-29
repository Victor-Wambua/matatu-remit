/**
 * Target maths. Pure functions: no clock, no database. A day's target for a vehicle is the latest
 * effective-dated target on or before that day, zero on an off weekday, a public holiday or a
 * garage day, possibly reduced for a breakdown, and then split between the crews accountable for
 * the vehicle that day.
 */
import { roundDiv } from './money.ts';
import { dayNumber } from './time.ts';

export interface TargetRow {
  id: number;
  effectiveFrom: string;
  amountKes: number;
}

/** The target in force on `date`: the latest `effectiveFrom <= date`, ties broken by the later row. Zero if none yet. */
export function targetOn(rows: readonly TargetRow[], date: string): number {
  let best: TargetRow | undefined;
  for (const r of rows) {
    if (r.effectiveFrom > date) continue;
    if (
      !best ||
      r.effectiveFrom > best.effectiveFrom ||
      (r.effectiveFrom === best.effectiveFrom && r.id > best.id)
    )
      best = r;
  }
  return best?.amountKes ?? 0;
}

/** 0 = Sunday ... 6 = Saturday, for a calendar date (Nairobi dates are plain dates). */
export const weekdayOf = (date: string): number => (dayNumber(date) + 4) % 7;

export const WEEKDAY_NAME = [
  'Sunday',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
];

/** Off weekdays are stored as a 7-bit mask, bit 0 = Sunday. */
export const maskOf = (days: readonly number[]): number => days.reduce((m, d) => m | (1 << d), 0);
export const daysOfMask = (mask: number): number[] =>
  [0, 1, 2, 3, 4, 5, 6].filter((d) => (mask & (1 << d)) !== 0);

export type DayStatus = 'working' | 'off_weekday' | 'holiday' | 'garage';

export interface DayFacts {
  offMask: number;
  holiday: boolean;
  garage: boolean;
}

/** Garage beats holiday beats off weekday, because it is the most specific reason a vehicle earns nothing. */
export function dayStatus(date: string, f: DayFacts): DayStatus {
  if (f.garage) return 'garage';
  if (f.holiday) return 'holiday';
  if ((f.offMask & (1 << weekdayOf(date))) !== 0) return 'off_weekday';
  return 'working';
}

/** The vehicle's target for the day: zero when it is not a working day; a breakdown reduction can only lower it. */
export function vehicleDayTarget(
  base: number,
  status: DayStatus,
  reducedKes: number | null,
): number {
  if (status !== 'working') return 0;
  return reducedKes === null ? base : Math.min(base, Math.max(0, reducedKes));
}

/** A reduced target for a part day: the share of the day worked, rounded to the shilling (halves up). */
export function proRata(targetKes: number, workedMinutes: number, dayMinutes: number): number {
  if (dayMinutes <= 0) throw new RangeError('A day has a positive length');
  const worked = Math.min(Math.max(workedMinutes, 0), dayMinutes);
  return roundDiv(targetKes * worked, dayMinutes);
}

export const FULL_SHARE_BP = 10_000;

/**
 * Split `totalKes` between crews by `sharesBp` (basis points, sum at most 10,000) with the largest
 * remainder method, so the parts always add up to exactly `round(total * sum / 10,000)` shillings
 * (the whole target when the shares add up to 10,000). Any remainder goes to the larger fractions
 * first, and to the earlier crew on a tie.
 */
export function splitByShare(totalKes: number, sharesBp: readonly number[]): number[] {
  const sum = sharesBp.reduce((a, b) => a + b, 0);
  if (sharesBp.some((s) => !Number.isInteger(s) || s < 0) || sum > FULL_SHARE_BP)
    throw new RangeError('Shares must be whole basis points adding up to at most 10,000');
  if (sum === 0) return sharesBp.map(() => 0);
  const target = roundDiv(totalKes * sum, FULL_SHARE_BP);
  const floors = sharesBp.map((s) => Math.floor((totalKes * s) / FULL_SHARE_BP));
  const rest = sharesBp.map((s, i) => ({ i, frac: (totalKes * s) % FULL_SHARE_BP }));
  let left = target - floors.reduce((a, b) => a + b, 0);
  rest.sort((a, b) => b.frac - a.frac || a.i - b.i);
  for (const r of rest) {
    if (left <= 0) break;
    floors[r.i] = (floors[r.i] ?? 0) + 1;
    left -= 1;
  }
  return floors;
}

/** The share of a vehicle's target not given to any accountable crew (not accrued, flagged at close). */
export const unassignedBp = (sharesBp: readonly number[]): number =>
  FULL_SHARE_BP - sharesBp.reduce((a, b) => a + b, 0);
