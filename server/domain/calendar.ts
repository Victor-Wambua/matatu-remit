/**
 * What a day is for a vehicle and a crew: the rules in force, the target and who owes what share of it.
 * Read-only. Closing a day (`close.ts`) snapshots these answers; after that nothing here can change them.
 */
import type { CarryRule } from '../../shared/settlement.ts';
import {
  dayStatus,
  splitByShare,
  targetOn,
  unassignedBp,
  vehicleDayTarget,
  type DayStatus,
  type TargetRow,
} from '../../shared/targets.ts';
import { addDays } from '../../shared/time.ts';
import { all, get, scalar } from '../db/core.ts';
import type { Db } from '../db/core.ts';
import { crewJournalBalance } from './journal.ts';

export interface Rules {
  /** Minutes after Nairobi midnight when the day's remittances are due, for example 1200 for 20:00. */
  cutoffMin: number;
  rule: CarryRule;
  /** Weekday the settlement week ends on (0 = Sunday). */
  settlementDow: number;
  /** The first day this book covers. */
  booksStart: string;
}

export function loadRules(db: Db): Rules {
  const rows = all<{ key: string; value: string }>(db, 'SELECT key, value FROM settings');
  const s = Object.fromEntries(rows.map((r) => [r.key, r.value]));
  const kind = s.carry_rule ?? 'full';
  const rule: CarryRule =
    kind === 'cap'
      ? { kind: 'cap', capKes: Number(s.carry_cap_kes ?? 0) }
      : kind === 'forgive'
        ? { kind: 'forgive' }
        : { kind: 'full' };
  return {
    cutoffMin: Number(s.cutoff_min ?? 1200),
    rule,
    settlementDow: Number(s.settlement_dow ?? 0),
    booksStart: s.books_start ?? '2026-01-01',
  };
}

export const lastClosedDate = (db: Db): string | null =>
  scalar<string | null>(db, 'SELECT MAX(date) FROM daily_closes', [], null);

/** The oldest day not yet closed. Days close in order, so this is the only day that can close next. */
export function firstOpenDate(db: Db, rules: Rules = loadRules(db)): string {
  const last = lastClosedDate(db);
  return last === null ? rules.booksStart : addDays(last, 1);
}

export interface Accountable {
  assignmentId: number;
  crewId: number;
  shareBp: number;
}

export interface VehicleDay {
  vehicleId: number;
  plate: string;
  route: string;
  date: string;
  status: DayStatus;
  /** The effective-dated target for the day, before off days and reductions. */
  baseKes: number;
  /** What the vehicle is expected to earn that day. */
  effectiveKes: number;
  reductionReason: string;
  accountable: Accountable[];
  unassignedBp: number;
  /** Each accountable crew's part, in the same order as `accountable`. */
  parts: number[];
}

interface VehicleRow {
  id: number;
  plate: string;
  route: string;
  off_dow_mask: number;
}

export const targetRows = (db: Db, vehicleId: number): TargetRow[] =>
  all<{ id: number; effective_from: string; amount_kes: number }>(
    db,
    'SELECT id, effective_from, amount_kes FROM targets WHERE vehicle_id = ?',
    vehicleId,
  ).map((r) => ({ id: r.id, effectiveFrom: r.effective_from, amountKes: r.amount_kes }));

export function accountableOn(db: Db, vehicleId: number, date: string): Accountable[] {
  return all<{ id: number; crew_id: number; share_bp: number }>(
    db,
    `SELECT id, crew_id, share_bp FROM assignments
      WHERE vehicle_id = ? AND role = 'driver' AND start_date <= ? AND COALESCE(end_date, '9999-12-31') >= ?
      ORDER BY id`,
    vehicleId,
    date,
    date,
  ).map((r) => ({ assignmentId: r.id, crewId: r.crew_id, shareBp: r.share_bp }));
}

export function vehicleDay(db: Db, v: VehicleRow, date: string): VehicleDay {
  const status = dayStatus(date, {
    offMask: v.off_dow_mask,
    holiday: !!get(db, 'SELECT 1 FROM calendar_days WHERE date = ?', date),
    garage: !!get(
      db,
      'SELECT 1 FROM garage_spells WHERE vehicle_id = ? AND from_date <= ? AND to_date >= ?',
      v.id,
      date,
      date,
    ),
  });
  const base = targetOn(targetRows(db, v.id), date);
  const reduction = get<{ reduced_kes: number; reason: string }>(
    db,
    'SELECT reduced_kes, reason FROM day_reductions WHERE vehicle_id = ? AND date = ? ORDER BY id DESC LIMIT 1',
    v.id,
    date,
  );
  const effective = vehicleDayTarget(base, status, reduction?.reduced_kes ?? null);
  const accountable = accountableOn(db, v.id, date);
  const shares = accountable.map((a) => a.shareBp);
  return {
    vehicleId: v.id,
    plate: v.plate,
    route: v.route,
    date,
    status,
    baseKes: base,
    effectiveKes: effective,
    reductionReason:
      status === 'working' && reduction && reduction.reduced_kes < base ? reduction.reason : '',
    accountable,
    unassignedBp: unassignedBp(shares),
    parts: splitByShare(effective, shares),
  };
}

export const allVehicles = (db: Db): VehicleRow[] =>
  all<VehicleRow>(db, 'SELECT id, plate, route, off_dow_mask FROM vehicles ORDER BY plate');

export const dayPlan = (db: Db, date: string): VehicleDay[] =>
  allVehicles(db).map((v) => vehicleDay(db, v, date));

/** A crew member's target for a day: their part of the vehicle they are accountable for, zero if none. */
export function crewTargetOn(db: Db, crewId: number, date: string): number {
  const a = get<{ vehicle_id: number }>(
    db,
    `SELECT vehicle_id FROM assignments
      WHERE crew_id = ? AND role = 'driver' AND start_date <= ? AND COALESCE(end_date, '9999-12-31') >= ?`,
    crewId,
    date,
    date,
  );
  if (!a) return 0;
  const v = get<VehicleRow>(
    db,
    'SELECT id, plate, route, off_dow_mask FROM vehicles WHERE id = ?',
    a.vehicle_id,
  );
  if (!v) return 0;
  const day = vehicleDay(db, v, date);
  const i = day.accountable.findIndex((x) => x.crewId === crewId);
  return i < 0 ? 0 : (day.parts[i] ?? 0);
}

/** The vehicle a crew member works on that day (any role), or null if they were not on one. */
export function vehicleOn(db: Db, crewId: number, date: string): number | null {
  return (
    get<{ vehicle_id: number }>(
      db,
      `SELECT vehicle_id FROM assignments WHERE crew_id = ? AND start_date <= ? AND COALESCE(end_date, '9999-12-31') >= ? ORDER BY id DESC`,
      crewId,
      date,
      date,
    )?.vehicle_id ?? null
  );
}

/** The vehicle a crew member works on that day (any role), or the one they most recently worked on. */
export function vehicleFor(db: Db, crewId: number, date: string): number | null {
  const on = get<{ vehicle_id: number }>(
    db,
    `SELECT vehicle_id FROM assignments WHERE crew_id = ? AND start_date <= ? AND COALESCE(end_date, '9999-12-31') >= ? ORDER BY id DESC`,
    crewId,
    date,
    date,
  );
  if (on) return on.vehicle_id;
  const last = get<{ vehicle_id: number }>(
    db,
    'SELECT vehicle_id FROM assignments WHERE crew_id = ? ORDER BY start_date DESC, id DESC',
    crewId,
  );
  return last?.vehicle_id ?? null;
}

/** Who a cost recorded for a vehicle and day is charged against: the driver with the largest share (earliest on a tie). */
export function attributedCrew(db: Db, vehicleId: number, date: string): number | null {
  const best = accountableOn(db, vehicleId, date).sort(
    (a, b) => b.shareBp - a.shareBp || a.assignmentId - b.assignmentId,
  )[0];
  return best?.crewId ?? null;
}

export interface Position {
  crewId: number;
  vehicleId: number | null;
  /** From the journal: what has happened and been posted. */
  journalKes: number;
  /** Targets for open days up to today that close has not posted yet. */
  accrualKes: number;
  /** What the crew owes right now: positive owes, negative is a credit they hold. */
  owedKes: number;
  todayTargetKes: number;
  todayRemittedKes: number;
  todayDeductedKes: number;
}

export function crewPosition(db: Db, crewId: number, today: string): Position {
  const rules = loadRules(db);
  const open = firstOpenDate(db, rules);
  let accrual = 0;
  for (let d = open; d <= today; d = addDays(d, 1)) accrual += crewTargetOn(db, crewId, d);
  const journalKes = crewJournalBalance(db, crewId);
  const sum = (sql: string, ...p: (string | number)[]) =>
    scalar<number>(db, sql, [crewId, ...p], 0);
  return {
    crewId,
    vehicleId: vehicleFor(db, crewId, today),
    journalKes,
    accrualKes: accrual,
    owedKes: journalKes + accrual,
    todayTargetKes: crewTargetOn(db, crewId, today),
    todayRemittedKes: sum(
      'SELECT COALESCE(SUM(amount_kes),0) FROM remittances WHERE crew_id = ? AND is_test = 0 AND credit_date = ?',
      today,
    ),
    todayDeductedKes: sum(
      `SELECT COALESCE(SUM(amount_kes),0) FROM deductions WHERE crew_id = ? AND status = 'approved' AND counted_on = ?`,
      today,
    ),
  };
}
