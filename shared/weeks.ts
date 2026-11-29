import { weekdayOf } from './targets.ts';
import { addDays } from './time.ts';

/** The last day of the settlement week that contains `date`: the first date on or after it that is the settlement weekday. */
export function weekEndOf(date: string, settlementDow: number): string {
  const ahead = (settlementDow - weekdayOf(date) + 7) % 7;
  return addDays(date, ahead);
}

export const weekStartOf = (weekEnd: string): string => addDays(weekEnd, -6);

export function weekDates(weekEnd: string): string[] {
  const start = weekStartOf(weekEnd);
  return Array.from({ length: 7 }, (_, i) => addDays(start, i));
}

/** Week ends from the one containing `from` through the one containing `to`. */
export function weekEndsBetween(from: string, to: string, settlementDow: number): string[] {
  const out: string[] = [];
  for (let e = weekEndOf(from, settlementDow); e <= weekEndOf(to, settlementDow); e = addDays(e, 7))
    out.push(e);
  return out;
}
