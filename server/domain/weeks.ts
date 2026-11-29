import { addTotals, ZERO_TOTALS, type Totals } from '../../shared/settlement.ts';
import { addDays } from '../../shared/time.ts';
import { weekDates, weekEndOf, weekStartOf } from '../../shared/weeks.ts';
import { all, get, insert, run, tx } from '../db/core.ts';
import type { Db } from '../db/core.ts';
import { conflict, notFound, unprocessable } from '../lib/errors.ts';
import { sha256Hex } from '../lib/crypto.ts';
import { audit } from './audit.ts';
import { lastClosedDate, loadRules } from './calendar.ts';
import type { Ctx } from './context.ts';
import { requirePerm } from './guard.ts';
import { assertCrew } from './scope.ts';

export interface DayLine {
  date: string;
  targetKes: number;
  adjustedKes: number;
  remittedKes: number;
  deductedKes: number;
  waivedKes: number;
  carriedKes: number;
  closingKes: number;
  vehicleStatus: string;
}

export interface CrewWeek {
  crewId: number;
  name: string;
  shareBp: number;
  openingKes: number;
  closingKes: number;
  totals: Totals;
  days: DayLine[];
}

export interface VehicleWeek {
  vehicleId: number;
  plate: string;
  route: string;
  totals: Totals;
  crews: CrewWeek[];
}

export interface WeekItem {
  date: string;
  crewName: string;
  plate: string;
  label: string;
  amountKes: number;
  note: string;
}

export interface WeekStatement {
  weekStart: string;
  weekEnd: string;
  days: string[];
  closedDays: number;
  state: 'open' | 'ready' | 'settled' | 'reopened';
  version: number;
  checksum: string;
  settledAt: number | null;
  reopenedAt: number | null;
  reopenReason: string;
  /** True when the numbers still hash to what was settled. Always true for a week that is not settled. */
  intact: boolean;
  vehicles: VehicleWeek[];
  totals: Totals;
  deductions: WeekItem[];
  waivers: WeekItem[];
  adjustments: WeekItem[];
  lateRemittances: WeekItem[];
  history: {
    version: number;
    settledAt: number;
    reopenedAt: number | null;
    reopenReason: string;
  }[];
}

interface LineRow {
  date: string;
  crew_id: number;
  vehicle_id: number;
  share_bp: number;
  opening_kes: number;
  target_kes: number;
  adjusted_kes: number;
  remitted_kes: number;
  deducted_kes: number;
  waived_kes: number;
  carried_kes: number;
  closing_kes: number;
}

const settledRow = (db: Db, weekEnd: string) =>
  get<{ id: number; version: number; checksum: string; settled_at: number }>(
    db,
    `SELECT id, version, checksum, settled_at FROM weeks WHERE week_end = ? AND status = 'settled'`,
    weekEnd,
  );

export const isWeekSettled = (db: Db, date: string): boolean =>
  !!settledRow(db, weekEndOf(date, loadRules(db).settlementDow));

/** Refuse a change that would alter a settled week: the owner must reopen it first. */
export function assertWeekOpenFor(db: Db, date: string): void {
  if (isWeekSettled(db, date))
    throw conflict(
      'That day is in a settled week. The owner can reopen the week first; it is recorded.',
      'week_settled',
    );
}

/**
 * The statement for one settlement week, from the closed day lines. Owner, manager and crew read the same function,
 * so both sides see the same numbers; a crew member's copy is simply filtered to their own line.
 */
export async function weekStatement(
  ctx: Ctx,
  weekEnd: string,
  onlyCrewId?: number,
): Promise<WeekStatement> {
  const rules = loadRules(ctx.db);
  if (weekEnd !== weekEndOf(weekEnd, rules.settlementDow))
    throw unprocessable('That is not the last day of a settlement week.', 'weekEnd');
  if (ctx.actor.role === 'crew') {
    if (ctx.actor.crewId === null) throw notFound();
    onlyCrewId = ctx.actor.crewId;
  } else requirePerm(ctx, 'statement.view');
  if (onlyCrewId !== undefined) assertCrew(ctx, onlyCrewId);
  const days = weekDates(weekEnd);
  const start = days[0] as string;
  const last = lastClosedDate(ctx.db);
  const closedDays = days.filter((d) => last !== null && d <= last).length;

  const lines = all<LineRow>(
    ctx.db,
    `SELECT date, crew_id, vehicle_id, share_bp, opening_kes, target_kes, adjusted_kes, remitted_kes, deducted_kes, waived_kes, carried_kes, closing_kes
       FROM close_lines WHERE date >= ? AND date <= ? ${onlyCrewId === undefined ? '' : 'AND crew_id = ?'} ORDER BY date, crew_id`,
    ...(onlyCrewId === undefined ? [start, weekEnd] : [start, weekEnd, onlyCrewId]),
  );
  const status = new Map(
    all<{ date: string; vehicle_id: number; status: string }>(
      ctx.db,
      'SELECT date, vehicle_id, status FROM close_vehicles WHERE date >= ? AND date <= ?',
      start,
      weekEnd,
    ).map((r) => [`${r.date}|${r.vehicle_id}`, r.status]),
  );
  const crewNames = new Map(
    all<{ id: number; name: string }>(ctx.db, 'SELECT id, name FROM crews').map((c) => [
      c.id,
      c.name,
    ]),
  );
  const vehicles = new Map(
    all<{ id: number; plate: string; route: string }>(
      ctx.db,
      'SELECT id, plate, route FROM vehicles',
    ).map((v) => [v.id, v]),
  );

  const byVehicle = new Map<number, VehicleWeek>();
  const crewIndex = new Map<string, CrewWeek>();
  let total = ZERO_TOTALS;
  for (const l of lines) {
    const v = vehicles.get(l.vehicle_id);
    let vw = byVehicle.get(l.vehicle_id);
    if (!vw) {
      vw = {
        vehicleId: l.vehicle_id,
        plate: v?.plate ?? '',
        route: v?.route ?? '',
        totals: ZERO_TOTALS,
        crews: [],
      };
      byVehicle.set(l.vehicle_id, vw);
    }
    const key = `${l.vehicle_id}|${l.crew_id}`;
    let cw = crewIndex.get(key);
    if (!cw) {
      cw = {
        crewId: l.crew_id,
        name: crewNames.get(l.crew_id) ?? '',
        shareBp: l.share_bp,
        openingKes: l.opening_kes,
        closingKes: l.closing_kes,
        totals: ZERO_TOTALS,
        days: [],
      };
      crewIndex.set(key, cw);
      vw.crews.push(cw);
    }
    const part: Partial<Totals> = {
      targetKes: l.target_kes,
      adjustedKes: l.adjusted_kes,
      expectedKes: l.target_kes + l.adjusted_kes,
      remittedKes: l.remitted_kes,
      deductedKes: l.deducted_kes,
      waivedKes: l.waived_kes,
      carriedKes: l.carried_kes,
    };
    cw.totals = addTotals(cw.totals, part);
    vw.totals = addTotals(vw.totals, part);
    total = addTotals(total, part);
    cw.closingKes = l.closing_kes;
    cw.days.push({
      date: l.date,
      targetKes: l.target_kes,
      adjustedKes: l.adjusted_kes,
      remittedKes: l.remitted_kes,
      deductedKes: l.deducted_kes,
      waivedKes: l.waived_kes,
      carriedKes: l.carried_kes,
      closingKes: l.closing_kes,
      vehicleStatus: status.get(`${l.date}|${l.vehicle_id}`) ?? 'working',
    });
  }

  const scopeCrew = onlyCrewId === undefined ? '' : 'AND x.crew_id = ?';
  const scopeParams = onlyCrewId === undefined ? [] : [onlyCrewId];
  const item = (sql: string, extra: (string | number)[]): WeekItem[] =>
    all<{
      date: string;
      crew_name: string;
      plate: string;
      label: string;
      amount: number;
      note: string;
    }>(ctx.db, sql, ...extra, ...scopeParams).map((r) => ({
      date: r.date,
      crewName: r.crew_name,
      plate: r.plate,
      label: r.label,
      amountKes: r.amount,
      note: r.note,
    }));

  const deductions = item(
    `SELECT x.counted_on AS date, c.name AS crew_name, v.plate, x.kind AS label, x.amount_kes AS amount, x.reason AS note
       FROM deductions x JOIN crews c ON c.id = x.crew_id JOIN vehicles v ON v.id = x.vehicle_id
      WHERE x.status = 'approved' AND x.counted_on >= ? AND x.counted_on <= ? ${scopeCrew} ORDER BY x.counted_on, x.id`,
    [start, weekEnd],
  );
  const waivers = item(
    `SELECT x.effective_date AS date, c.name AS crew_name, v.plate, 'waiver' AS label, x.amount_kes AS amount, x.reason AS note
       FROM waivers x JOIN crews c ON c.id = x.crew_id JOIN vehicles v ON v.id = x.vehicle_id
      WHERE x.effective_date >= ? AND x.effective_date <= ? ${scopeCrew} ORDER BY x.effective_date, x.id`,
    [start, weekEnd],
  );
  const adjustments = item(
    `SELECT x.effective_date AS date, c.name AS crew_name, v.plate, 'adjustment for ' || x.for_date AS label, x.amount_kes AS amount, x.reason AS note
       FROM adjustments x JOIN crews c ON c.id = x.crew_id JOIN vehicles v ON v.id = x.vehicle_id
      WHERE x.effective_date >= ? AND x.effective_date <= ? ${scopeCrew} ORDER BY x.effective_date, x.id`,
    [start, weekEnd],
  );
  const lateRemittances = item(
    `SELECT x.credit_date AS date, c.name AS crew_name, v.plate, 'received after ' || x.after_close_for || ' closed' AS label, x.amount_kes AS amount, COALESCE(x.mpesa_receipt, x.source_ref) AS note
       FROM remittances x JOIN crews c ON c.id = x.crew_id JOIN vehicles v ON v.id = x.vehicle_id
      WHERE x.is_test = 0 AND x.after_close_for IS NOT NULL AND x.credit_date >= ? AND x.credit_date <= ? ${scopeCrew} ORDER BY x.credit_date, x.id`,
    [start, weekEnd],
  );

  const settled = settledRow(ctx.db, weekEnd);
  const history = all<{
    version: number;
    settled_at: number;
    reopened_at: number | null;
    reopen_reason: string;
    status: string;
  }>(
    ctx.db,
    'SELECT version, settled_at, reopened_at, reopen_reason, status FROM weeks WHERE week_end = ? ORDER BY version',
    weekEnd,
  );
  const latest = history[history.length - 1];
  const stmt: WeekStatement = {
    weekStart: weekStartOf(weekEnd),
    weekEnd,
    days,
    closedDays,
    state: settled ? 'settled' : latest ? 'reopened' : closedDays === 7 ? 'ready' : 'open',
    version: settled?.version ?? latest?.version ?? 0,
    checksum: '',
    settledAt: settled?.settled_at ?? null,
    reopenedAt: !settled && latest ? latest.reopened_at : null,
    reopenReason: !settled && latest ? latest.reopen_reason : '',
    intact: true,
    vehicles: [...byVehicle.values()].sort((a, b) => a.plate.localeCompare(b.plate)),
    totals: total,
    deductions,
    waivers,
    adjustments,
    lateRemittances,
    history: history.map((h) => ({
      version: h.version,
      settledAt: h.settled_at,
      reopenedAt: h.reopened_at,
      reopenReason: h.reopen_reason,
    })),
  };
  stmt.checksum = await checksumOf(stmt);
  if (settled)
    stmt.intact =
      onlyCrewId === undefined
        ? stmt.checksum === settled.checksum
        : (await fullChecksum(ctx, weekEnd)) === settled.checksum;
  return stmt;
}

/** A hash over the numbers that matter, in a fixed order, so any later difference is detectable. */
async function checksumOf(s: WeekStatement): Promise<string> {
  const core = s.vehicles.map((v) => [
    v.vehicleId,
    v.crews.map((c) => [
      c.crewId,
      c.days.map((d) => [
        d.date,
        d.targetKes,
        d.adjustedKes,
        d.remittedKes,
        d.deductedKes,
        d.waivedKes,
        d.carriedKes,
        d.closingKes,
      ]),
    ]),
  ]);
  return sha256Hex(JSON.stringify([s.weekEnd, core]));
}

async function fullChecksum(ctx: Ctx, weekEnd: string): Promise<string> {
  const owner: Ctx = { ...ctx, actor: { ...ctx.actor, role: 'owner', crewId: null } };
  return (await weekStatement(owner, weekEnd)).checksum;
}

export async function settleWeek(ctx: Ctx, weekEnd: string): Promise<WeekStatement> {
  requirePerm(ctx, 'week.settle');
  const before = await weekStatement(ctx, weekEnd);
  tx(ctx.db, () => {
    if (settledRow(ctx.db, weekEnd))
      throw conflict('That week is already settled.', 'already_settled');
    if (before.closedDays < 7)
      throw conflict(
        `Close all seven days first. ${before.closedDays} of 7 are closed.`,
        'week_not_closed',
      );
    const version =
      (get<{ v: number | null }>(
        ctx.db,
        'SELECT MAX(version) AS v FROM weeks WHERE week_end = ?',
        weekEnd,
      )?.v ?? 0) + 1;
    insert(
      ctx.db,
      `INSERT INTO weeks (week_end, version, status, checksum, settled_at, settled_by) VALUES (?,?,'settled',?,?,?)`,
      weekEnd,
      version,
      before.checksum,
      ctx.now(),
      ctx.actor.id,
    );
    audit(ctx, 'week.settle', 'week', weekEnd, {
      version,
      checksum: before.checksum,
      totals: before.totals,
    });
  });
  return weekStatement(ctx, weekEnd);
}

export async function reopenWeek(
  ctx: Ctx,
  weekEnd: string,
  reason: string,
): Promise<WeekStatement> {
  requirePerm(ctx, 'week.reopen');
  if (reason.trim().length < 3)
    throw unprocessable('Say why the week is being reopened.', 'reason');
  tx(ctx.db, () => {
    const s = settledRow(ctx.db, weekEnd);
    if (!s) throw conflict('That week is not settled.', 'not_settled');
    run(
      ctx.db,
      `UPDATE weeks SET status = 'reopened', reopened_at = ?, reopened_by = ?, reopen_reason = ? WHERE id = ?`,
      ctx.now(),
      ctx.actor.id,
      reason.trim(),
      s.id,
    );
    audit(ctx, 'week.reopen', 'week', weekEnd, { version: s.version, reason: reason.trim() });
  });
  return weekStatement(ctx, weekEnd);
}

/**
 * The settlement weeks that have at least one closed day, newest first, with their state. Staff see every week; a crew
 * member sees only the weeks in which they have a closed line.
 */
export function weekList(
  ctx: Ctx,
  count = 8,
): { weekEnd: string; state: string; closedDays: number }[] {
  const crewId = ctx.actor.role === 'crew' ? ctx.actor.crewId : null;
  if (ctx.actor.role === 'crew' && crewId === null) throw notFound();
  if (ctx.actor.role !== 'crew') requirePerm(ctx, 'statement.view');
  const rules = loadRules(ctx.db);
  const last = lastClosedDate(ctx.db);
  if (last === null) return [];
  const out: { weekEnd: string; state: string; closedDays: number }[] = [];
  const first = weekEndOf(rules.booksStart, rules.settlementDow);
  for (
    let e = weekEndOf(last, rules.settlementDow), n = 0;
    n < count && e >= first;
    e = addDays(e, -7)
  ) {
    const days = weekDates(e);
    if (
      crewId !== null &&
      !get(
        ctx.db,
        'SELECT 1 FROM close_lines WHERE crew_id = ? AND date >= ? AND date <= ?',
        crewId,
        days[0] as string,
        e,
      )
    )
      continue;
    const closed = days.filter((d) => d <= last).length;
    const hist = get<{ status: string }>(
      ctx.db,
      'SELECT status FROM weeks WHERE week_end = ? ORDER BY version DESC LIMIT 1',
      e,
    );
    out.push({
      weekEnd: e,
      closedDays: closed,
      state: hist
        ? hist.status === 'settled'
          ? 'settled'
          : 'reopened'
        : closed === 7
          ? 'ready'
          : 'open',
    });
    n += 1;
  }
  return out;
}
