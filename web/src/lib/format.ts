import { formatAmount, formatKes, parseKes } from '../../../shared/money.ts';
import { formatDate, formatDateTime } from '../../../shared/time.ts';
import { WEEKDAY_NAME } from '../../../shared/targets.ts';
import { addDays } from '../../../shared/time.ts';

export { formatAmount, formatDate, formatDateTime, formatKes };

export const plural = (n: number, one: string, many = `${one}s`): string =>
  `${n} ${n === 1 ? one : many}`;

/** 1200 -> "20:00". */
export const clockText = (minutes: number): string =>
  `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;

export const percentText = (bp: number): string =>
  `${(bp / 100).toFixed(bp % 100 === 0 ? 0 : 1)} %`;

/** "Mon 16 Nov", short and unambiguous, from a calendar date. */
export function shortDay(date: string): string {
  const d = new Date(`${date}T00:00:00Z`);
  const wd = (WEEKDAY_NAME[d.getUTCDay()] ?? '').slice(0, 3);
  return `${wd} ${d.getUTCDate()} ${d.toLocaleString('en-KE', { month: 'short', timeZone: 'UTC' })}`;
}

export const weekdayName = (n: number): string => WEEKDAY_NAME[n] ?? '';

/** "16 to 22 Nov 2026" for the week ending `end`. */
export function weekText(end: string): string {
  const start = addDays(end, -6);
  const a = new Date(`${start}T00:00:00Z`);
  const b = new Date(`${end}T00:00:00Z`);
  const m = (d: Date) => d.toLocaleString('en-KE', { month: 'short', timeZone: 'UTC' });
  const sameMonth = a.getUTCMonth() === b.getUTCMonth();
  return `${a.getUTCDate()}${sameMonth ? '' : ` ${m(a)}`} to ${b.getUTCDate()} ${m(b)} ${b.getUTCFullYear()}`;
}

export const KIND_LABEL: Record<string, string> = {
  fuel: 'Fuel',
  repair: 'Repair',
  fine: 'Police fine',
  parking: 'Parking',
};
export const METHOD_LABEL: Record<string, string> = { cash: 'Cash', mpesa_prompt: 'M-Pesa prompt' };
export const DAY_STATUS_LABEL: Record<string, string> = {
  working: 'Working day',
  off_weekday: 'Off day',
  holiday: 'Public holiday',
  garage: 'In the garage',
};

/** The whole shillings in a form value, or null when it is missing or not a whole-shilling amount. */
export const kesOf = (value: string | undefined): number | null => parseKes(value ?? '');
