/**
 * The read side: what each screen shows. Every function takes the caller's context and applies the same scope rules
 * as the write side, so a crew member can only ever be handed their own numbers.
 */
import { describeRule } from '../../shared/settlement.ts';
import { daysOfMask, type DayStatus } from '../../shared/targets.ts';
import { addDays, nairobiDate, startOfNairobiDay } from '../../shared/time.ts';
import { all, get, scalar } from '../db/core.ts';
import type { Db } from '../db/core.ts';
import { notFound } from '../lib/errors.ts';
import {
  accountableOn,
  allVehicles,
  crewPosition,
  crewTargetOn,
  dayPlan,
  firstOpenDate,
  loadRules,
  targetRows,
  vehicleDay,
  vehicleOn,
  type Position,
  type Rules,
} from './calendar.ts';
import { planLines, type PlannedLine } from './close.ts';
import type { Ctx } from './context.ts';
import { openDisputeCount } from './disputes.ts';
import { pendingDeductionCount } from './deductions.ts';
import { openExceptionCount } from './exceptions.ts';
import { requirePerm } from './guard.ts';
import { assertCrew } from './scope.ts';

const today = (ctx: Ctx): string => nairobiDate(ctx.now());
const nairobiMinutes = (ms: number): number =>
  Math.floor((ms - startOfNairobiDay(nairobiDate(ms))) / 60_000);

/** "Wanjiru Kamau" -> "Wanjiru": a message to one person starts with their first name. */
const firstName = (name: string): string => name.split(' ')[0] ?? name;

export const STATUS_NOTE: Record<DayStatus, string> = {
  working: '',
  off_weekday: 'Off day: no target',
  holiday: 'Public holiday: no target',
  garage: 'In the garage: no target',
};

// ---- the owner's dashboard ----------------------------------------------------------------------------------

export interface DashCrew {
  crewId: number;
  name: string;
  shareBp: number;
  expectedKes: number;
  remittedKes: number;
  deductedKes: number;
  shortfallKes: number;
}

export interface DashVehicle {
  vehicleId: number;
  plate: string;
  route: string;
  status: DayStatus;
  note: string;
  expectedKes: number;
  remittedKes: number;
  deductedKes: number;
  shortfallKes: number;
  crews: DashCrew[];
}

export interface DashboardView {
  today: string;
  cutoffMin: number;
  nowMin: number;
  pastCutoff: boolean;
  firstOpen: string;
  /** Open days before today that still need closing. */
  daysBehind: number;
  rule: string;
  vehicles: DashVehicle[];
  totals: { expectedKes: number; remittedKes: number; deductedKes: number; shortfallKes: number };
  /** Crew members still short today. After the cut-off these are the missing list. */
  missing: {
    crewId: number;
    name: string;
    plate: string;
    shortfallKes: number;
    paidKes: number;
    reminder: string;
  }[];
  trend: {
    date: string;
    expectedKes: number;
    remittedKes: number;
    deductedKes: number;
    live: boolean;
  }[];
  weekToDate: { expectedKes: number; remittedKes: number; deductedKes: number };
  month: { expectedKes: number; remittedKes: number; deductedKes: number };
  ranking: {
    vehicleId: number;
    plate: string;
    expectedKes: number;
    remittedKes: number;
    rateBp: number;
  }[];
  repeatShortfalls: { crewId: number; name: string; plate: string; days: number }[];
  deductionShare: { deductedKes: number; incomeKes: number; shareBp: number };
  counts: { pendingDeductions: number; openDisputes: number; openExceptions: number };
}

const REPEAT_DAYS = 14;
const REPEAT_MIN = 3;

function crewToday(
  db: Db,
  crewId: number,
  date: string,
): { expected: number; remitted: number; deducted: number } {
  const sum = (sql: string) => scalar<number>(db, sql, [crewId, date], 0);
  return {
    expected:
      crewTargetOn(db, crewId, date) +
      sum(
        'SELECT COALESCE(SUM(amount_kes),0) FROM adjustments WHERE crew_id = ? AND effective_date = ?',
      ),
    remitted: sum(
      'SELECT COALESCE(SUM(amount_kes),0) FROM remittances WHERE crew_id = ? AND is_test = 0 AND credit_date = ?',
    ),
    deducted: sum(
      `SELECT COALESCE(SUM(amount_kes),0) FROM deductions WHERE crew_id = ? AND status = 'approved' AND counted_on = ?`,
    ),
  };
}

export function dashboard(ctx: Ctx): DashboardView {
  requirePerm(ctx, 'fleet.view');
  const db = ctx.db;
  const rules = loadRules(db);
  const t = today(ctx);
  const open = firstOpenDate(db, rules);
  const nowMin = nairobiMinutes(ctx.now());
  const names = new Map(
    all<{ id: number; name: string }>(db, 'SELECT id, name FROM crews').map((c) => [c.id, c.name]),
  );

  const vehicles: DashVehicle[] = dayPlan(db, t).map((v) => {
    const crews: DashCrew[] = v.accountable.map((a, i) => {
      const c = crewToday(db, a.crewId, t);
      const expected = (v.parts[i] ?? 0) + (c.expected - crewTargetOn(db, a.crewId, t));
      return {
        crewId: a.crewId,
        name: names.get(a.crewId) ?? '',
        shareBp: a.shareBp,
        expectedKes: expected,
        remittedKes: c.remitted,
        deductedKes: c.deducted,
        shortfallKes: Math.max(0, expected - c.remitted - c.deducted),
      };
    });
    const sum = (k: 'expectedKes' | 'remittedKes' | 'deductedKes' | 'shortfallKes') =>
      crews.reduce((n, c) => n + c[k], 0);
    return {
      vehicleId: v.vehicleId,
      plate: v.plate,
      route: v.route,
      status: v.status,
      note: v.reductionReason ? `Reduced: ${v.reductionReason}` : STATUS_NOTE[v.status],
      expectedKes: sum('expectedKes'),
      remittedKes: sum('remittedKes'),
      deductedKes: sum('deductedKes'),
      shortfallKes: sum('shortfallKes'),
      crews,
    };
  });
  const totals = vehicles.reduce(
    (n, v) => ({
      expectedKes: n.expectedKes + v.expectedKes,
      remittedKes: n.remittedKes + v.remittedKes,
      deductedKes: n.deductedKes + v.deductedKes,
      shortfallKes: n.shortfallKes + v.shortfallKes,
    }),
    { expectedKes: 0, remittedKes: 0, deductedKes: 0, shortfallKes: 0 },
  );

  const missing = vehicles
    .flatMap((v) => v.crews.filter((c) => c.shortfallKes > 0).map((c) => ({ v, c })))
    .sort((a, b) => a.c.remittedKes - b.c.remittedKes || b.c.shortfallKes - a.c.shortfallKes)
    .map(({ v, c }) => ({
      crewId: c.crewId,
      name: c.name,
      plate: v.plate,
      shortfallKes: c.shortfallKes,
      paidKes: c.remittedKes,
      reminder: reminderText(c.name, v.plate, c.shortfallKes, rules),
    }));

  // 28 days of closed lines, plus today live.
  const from = addDays(t, -27);
  const closed = all<{ date: string; e: number; r: number; d: number }>(
    db,
    `SELECT date, SUM(expected_kes) AS e, SUM(remitted_kes) AS r, SUM(deducted_kes) AS d FROM close_lines WHERE date >= ? GROUP BY date ORDER BY date`,
    from,
  );
  const byDate = new Map(closed.map((r) => [r.date, r]));
  const trend: DashboardView['trend'] = [];
  for (let d = addDays(t, -13); d <= t; d = addDays(d, 1)) {
    const r = byDate.get(d);
    if (r)
      trend.push({ date: d, expectedKes: r.e, remittedKes: r.r, deductedKes: r.d, live: false });
    else if (d === t && open <= t)
      trend.push({
        date: d,
        expectedKes: totals.expectedKes,
        remittedKes: totals.remittedKes,
        deductedKes: totals.deductedKes,
        live: true,
      });
    else trend.push({ date: d, expectedKes: 0, remittedKes: 0, deductedKes: 0, live: false });
  }
  const span = (fromDate: string) => {
    const rows = trend.filter((x) => x.date >= fromDate);
    const base = closed.filter((r) => r.date >= fromDate && !trend.some((x) => x.date === r.date));
    const sum = (k: 'expectedKes' | 'remittedKes' | 'deductedKes') =>
      rows.reduce((n, x) => n + x[k], 0);
    return {
      expectedKes: sum('expectedKes') + base.reduce((n, r) => n + r.e, 0),
      remittedKes: sum('remittedKes') + base.reduce((n, r) => n + r.r, 0),
      deductedKes: sum('deductedKes') + base.reduce((n, r) => n + r.d, 0),
    };
  };
  const weekStart = addDays(t, -((new Date(`${t}T00:00:00Z`).getUTCDay() + 6) % 7));
  const weekToDate = span(weekStart);
  const month = span(from);

  const since = addDays(t, -REPEAT_DAYS);
  const perVehicle = all<{ vehicle_id: number; plate: string; e: number; r: number; d: number }>(
    db,
    `SELECT l.vehicle_id, v.plate, SUM(l.expected_kes) AS e, SUM(l.remitted_kes) AS r, SUM(l.deducted_kes) AS d
       FROM close_lines l JOIN vehicles v ON v.id = l.vehicle_id WHERE l.date >= ? AND l.date < ? GROUP BY l.vehicle_id HAVING e > 0`,
    since,
    t,
  );
  const ranking = perVehicle
    .map((r) => ({
      vehicleId: r.vehicle_id,
      plate: r.plate,
      expectedKes: r.e,
      remittedKes: r.r,
      rateBp: Math.floor(((r.r + r.d) * 10_000) / r.e),
    }))
    .sort((a, b) => b.rateBp - a.rateBp || a.plate.localeCompare(b.plate));
  const incomeKes = perVehicle.reduce((n, r) => n + r.r + r.d, 0);
  const deductedKes = perVehicle.reduce((n, r) => n + r.d, 0);
  const repeat = all<{ crew_id: number; name: string; plate: string; n: number }>(
    db,
    `SELECT l.crew_id, c.name, v.plate, COUNT(*) AS n FROM close_lines l JOIN crews c ON c.id = l.crew_id JOIN vehicles v ON v.id = l.vehicle_id
      WHERE l.date >= ? AND l.date < ? AND l.target_kes > 0 AND l.expected_kes - l.remitted_kes - l.deducted_kes > 0
      GROUP BY l.crew_id HAVING n >= ? ORDER BY n DESC, c.name`,
    since,
    t,
    REPEAT_MIN,
  ).map((r) => ({ crewId: r.crew_id, name: r.name, plate: r.plate, days: r.n }));

  return {
    today: t,
    cutoffMin: rules.cutoffMin,
    nowMin,
    pastCutoff: nowMin >= rules.cutoffMin,
    firstOpen: open,
    daysBehind:
      open < t
        ? Math.round((Date.parse(`${t}T00:00:00Z`) - Date.parse(`${open}T00:00:00Z`)) / 86_400_000)
        : 0,
    rule: describeRule(rules.rule),
    vehicles,
    totals,
    missing,
    trend,
    weekToDate,
    month,
    ranking,
    repeatShortfalls: repeat,
    deductionShare: {
      deductedKes,
      incomeKes,
      shareBp: incomeKes === 0 ? 0 : Math.floor((deductedKes * 10_000) / incomeKes),
    },
    counts: {
      pendingDeductions: pendingDeductionCount(db),
      openDisputes: openDisputeCount(ctx),
      openExceptions: openExceptionCount(ctx),
    },
  };
}

/** A drafted reminder. Nothing is sent: the owner copies it. */
export function reminderText(
  name: string,
  plate: string,
  shortfallKes: number,
  rules: Rules,
): string {
  const h = String(Math.floor(rules.cutoffMin / 60)).padStart(2, '0');
  const m = String(rules.cutoffMin % 60).padStart(2, '0');
  return `Hello ${firstName(name)}, KES ${shortfallKes.toLocaleString('en-KE')} is still due for ${plate} today. Please remit by M-Pesa by ${h}:${m}. Thank you.`;
}

// ---- the crew member's own view -------------------------------------------------------------------------------

export interface CrewDayLine {
  date: string;
  vehicleStatus: string;
  targetKes: number;
  adjustedKes: number;
  remittedKes: number;
  deductedKes: number;
  waivedKes: number;
  carriedKes: number;
  closingKes: number;
}

export interface CrewHomeView {
  crew: { id: number; name: string };
  vehicle: {
    id: number;
    plate: string;
    route: string;
    role: 'driver' | 'conductor';
    shareBp: number;
    mates: string[];
  } | null;
  today: string;
  dayStatus: DayStatus;
  statusNote: string;
  cutoffMin: number;
  pastCutoff: boolean;
  rule: string;
  /** What you owe right now (can include earlier days that are not closed yet). Negative means a credit. */
  position: Position;
  history: CrewDayLine[];
  remittances: {
    id: number;
    receiptNo: string;
    amountKes: number;
    method: string;
    creditDate: string;
    afterCloseFor: string | null;
    isTest: boolean;
    receivedAt: number;
  }[];
}

export function crewHome(ctx: Ctx, crewId?: number): CrewHomeView {
  const id = ctx.actor.role === 'crew' ? (ctx.actor.crewId ?? -1) : crewId;
  if (id === undefined) throw notFound('Choose a crew member.');
  assertCrew(ctx, id);
  if (ctx.actor.role !== 'crew') requirePerm(ctx, 'fleet.view');
  const db = ctx.db;
  const rules = loadRules(db);
  const t = today(ctx);
  const crew = get<{ id: number; name: string }>(
    db,
    'SELECT id, name FROM crews WHERE id = ?',
    id,
  ) as { id: number; name: string };
  const vehicleId = vehicleOn(db, id, t);
  const veh = vehicleId === null ? undefined : allVehicles(db).find((v) => v.id === vehicleId);
  const a =
    vehicleId === null
      ? undefined
      : get<{ role: 'driver' | 'conductor'; share_bp: number }>(
          db,
          `SELECT role, share_bp FROM assignments WHERE crew_id = ? AND vehicle_id = ? AND start_date <= ? AND COALESCE(end_date,'9999-12-31') >= ? ORDER BY id DESC`,
          id,
          vehicleId as number,
          t,
          t,
        );
  const mates =
    vehicleId === null
      ? []
      : all<{ name: string }>(
          db,
          `SELECT c.name FROM assignments x JOIN crews c ON c.id = x.crew_id
            WHERE x.vehicle_id = ? AND x.crew_id != ? AND x.start_date <= ? AND COALESCE(x.end_date,'9999-12-31') >= ? ORDER BY c.name`,
          vehicleId,
          id,
          t,
          t,
        ).map((r) => r.name);
  const day = veh ? vehicleDay(db, veh, t) : undefined;
  const history = all<{ date: string; vs: string | null } & Record<string, number>>(
    db,
    `SELECT l.date, l.target_kes, l.adjusted_kes, l.remitted_kes, l.deducted_kes, l.waived_kes, l.carried_kes, l.closing_kes,
            (SELECT status FROM close_vehicles x WHERE x.date = l.date AND x.vehicle_id = l.vehicle_id) AS vs
       FROM close_lines l WHERE l.crew_id = ? ORDER BY l.date DESC LIMIT 14`,
    id,
  ).map((r) => ({
    date: r.date as unknown as string,
    vehicleStatus: r.vs ?? 'working',
    targetKes: r.target_kes as number,
    adjustedKes: r.adjusted_kes as number,
    remittedKes: r.remitted_kes as number,
    deductedKes: r.deducted_kes as number,
    waivedKes: r.waived_kes as number,
    carriedKes: r.carried_kes as number,
    closingKes: r.closing_kes as number,
  }));
  const remittances = all<{
    id: number;
    receipt_no: string;
    amount_kes: number;
    method: string;
    credit_date: string;
    after_close_for: string | null;
    is_test: number;
    received_at: number;
  }>(
    db,
    `SELECT m.id, s.receipt_no, m.amount_kes, m.method, m.credit_date, m.after_close_for, m.is_test, m.received_at
       FROM remittances m JOIN receipts s ON s.remittance_id = m.id WHERE m.crew_id = ? ORDER BY m.id DESC LIMIT 10`,
    id,
  ).map((r) => ({
    id: r.id,
    receiptNo: r.receipt_no,
    amountKes: r.amount_kes,
    method: r.method,
    creditDate: r.credit_date,
    afterCloseFor: r.after_close_for,
    isTest: r.is_test === 1,
    receivedAt: r.received_at,
  }));
  return {
    crew,
    vehicle:
      veh && a
        ? {
            id: veh.id,
            plate: veh.plate,
            route: veh.route,
            role: a.role,
            shareBp: a.share_bp,
            mates,
          }
        : null,
    today: t,
    dayStatus: day?.status ?? 'working',
    statusNote: day ? STATUS_NOTE[day.status] : '',
    cutoffMin: rules.cutoffMin,
    pastCutoff: nairobiMinutes(ctx.now()) >= rules.cutoffMin,
    rule: describeRule(rules.rule),
    position: crewPosition(db, id, t),
    history,
    remittances,
  };
}

// ---- days -----------------------------------------------------------------------------------------------------

export interface ClosePreviewLine {
  crewId: number;
  name: string;
  plate: string;
  shareBp: number;
  openingKes: number;
  targetKes: number;
  adjustedKes: number;
  remittedKes: number;
  deductedKes: number;
  waivedKes: number;
  carriedKes: number;
  closingKes: number;
}

export interface DaysView {
  today: string;
  firstOpen: string;
  cutoffMin: number;
  nowMin: number;
  rule: string;
  /** What closing the oldest open day would write. Null when that day has not started. */
  preview: {
    date: string;
    early: boolean;
    lines: ClosePreviewLine[];
    vehicleNotes: { plate: string; note: string; unassignedBp: number }[];
  } | null;
  closed: {
    date: string;
    early: boolean;
    closedAt: number;
    closedBy: string;
    lines: number;
    targetKes: number;
    remittedKes: number;
    deductedKes: number;
    waivedKes: number;
    carriedKes: number;
  }[];
}

const toPreviewLine = (
  l: PlannedLine,
  names: Map<number, string>,
  plates: Map<number, string>,
): ClosePreviewLine => ({
  crewId: l.crewId,
  name: names.get(l.crewId) ?? '',
  plate: plates.get(l.vehicleId) ?? '',
  shareBp: l.shareBp,
  openingKes: l.openingKes,
  targetKes: l.targetKes,
  adjustedKes: l.adjustedKes,
  remittedKes: l.remittedKes,
  deductedKes: l.deductedKes,
  waivedKes: l.result.waivedKes,
  carriedKes: l.result.carriedKes,
  closingKes: l.result.closingKes,
});

export function daysView(ctx: Ctx): DaysView {
  requirePerm(ctx, 'fleet.view');
  const db = ctx.db;
  const rules = loadRules(db);
  const t = today(ctx);
  const open = firstOpenDate(db, rules);
  const names = new Map(
    all<{ id: number; name: string }>(db, 'SELECT id, name FROM crews').map((c) => [c.id, c.name]),
  );
  const plates = new Map(allVehicles(db).map((v) => [v.id, v.plate]));
  let preview: DaysView['preview'] = null;
  if (open <= t) {
    const { plan, lines } = planLines(db, open, rules);
    preview = {
      date: open,
      early: open === t && nairobiMinutes(ctx.now()) < rules.cutoffMin,
      lines: lines.map((l) => toPreviewLine(l, names, plates)),
      vehicleNotes: plan
        .filter((v) => v.status !== 'working' || v.reductionReason || v.unassignedBp > 0)
        .map((v) => ({
          plate: v.plate,
          note: [
            STATUS_NOTE[v.status],
            v.reductionReason && `Reduced: ${v.reductionReason}`,
            v.unassignedBp > 0 && v.status === 'working'
              ? `${v.unassignedBp / 100} % of the target has nobody accountable and is not counted`
              : '',
          ]
            .filter(Boolean)
            .join('. '),
          unassignedBp: v.unassignedBp,
        })),
    };
  }
  const closed = all<{
    date: string;
    early: number;
    closed_at: number;
    by: string | null;
    n: number;
    t: number;
    r: number;
    d: number;
    w: number;
    c: number;
  }>(
    db,
    `SELECT x.date, x.early, x.closed_at, u.name AS by, COUNT(l.id) AS n, COALESCE(SUM(l.target_kes),0) AS t, COALESCE(SUM(l.remitted_kes),0) AS r,
            COALESCE(SUM(l.deducted_kes),0) AS d, COALESCE(SUM(l.waived_kes),0) AS w, COALESCE(SUM(l.carried_kes),0) AS c
       FROM daily_closes x LEFT JOIN users u ON u.id = x.closed_by LEFT JOIN close_lines l ON l.close_id = x.id
      GROUP BY x.id ORDER BY x.date DESC LIMIT 21`,
  ).map((r) => ({
    date: r.date,
    early: r.early === 1,
    closedAt: r.closed_at,
    closedBy: r.by ?? 'System',
    lines: r.n,
    targetKes: r.t,
    remittedKes: r.r,
    deductedKes: r.d,
    waivedKes: r.w,
    carriedKes: r.c,
  }));
  return {
    today: t,
    firstOpen: open,
    cutoffMin: rules.cutoffMin,
    nowMin: nairobiMinutes(ctx.now()),
    rule: describeRule(rules.rule),
    preview,
    closed,
  };
}

export interface DayDetail {
  date: string;
  early: boolean;
  closedAt: number;
  rule: string;
  vehicles: {
    plate: string;
    route: string;
    status: DayStatus;
    baseKes: number;
    effectiveKes: number;
    unassignedKes: number;
    note: string;
  }[];
  lines: ClosePreviewLine[];
}

export function dayDetail(ctx: Ctx, date: string): DayDetail {
  requirePerm(ctx, 'fleet.view');
  const db = ctx.db;
  const c = get<{ id: number; early: number; closed_at: number; rule: string }>(
    db,
    'SELECT id, early, closed_at, rule FROM daily_closes WHERE date = ?',
    date,
  );
  if (!c) throw notFound('That day is not closed yet.');
  const rule = JSON.parse(c.rule) as Rules['rule'];
  const vehicles = all<{
    plate: string;
    route: string;
    status: DayStatus;
    base_kes: number;
    effective_kes: number;
    unassigned_kes: number;
    reduction_reason: string;
  }>(
    db,
    `SELECT v.plate, v.route, x.status, x.base_kes, x.effective_kes, x.unassigned_kes, x.reduction_reason FROM close_vehicles x JOIN vehicles v ON v.id = x.vehicle_id WHERE x.close_id = ? ORDER BY v.plate`,
    c.id,
  ).map((r) => ({
    plate: r.plate,
    route: r.route,
    status: r.status,
    baseKes: r.base_kes,
    effectiveKes: r.effective_kes,
    unassignedKes: r.unassigned_kes,
    note: r.reduction_reason ? `Reduced: ${r.reduction_reason}` : STATUS_NOTE[r.status],
  }));
  const lines = all<{ crew_id: number; name: string; plate: string } & Record<string, number>>(
    db,
    `SELECT l.crew_id, c.name, v.plate, l.share_bp, l.opening_kes, l.target_kes, l.adjusted_kes, l.remitted_kes, l.deducted_kes, l.waived_kes, l.carried_kes, l.closing_kes
       FROM close_lines l JOIN crews c ON c.id = l.crew_id JOIN vehicles v ON v.id = l.vehicle_id WHERE l.close_id = ? ORDER BY v.plate, c.name`,
    c.id,
  ).map((r) => ({
    crewId: r.crew_id as number,
    name: r.name as unknown as string,
    plate: r.plate as unknown as string,
    shareBp: r.share_bp as number,
    openingKes: r.opening_kes as number,
    targetKes: r.target_kes as number,
    adjustedKes: r.adjusted_kes as number,
    remittedKes: r.remitted_kes as number,
    deductedKes: r.deducted_kes as number,
    waivedKes: r.waived_kes as number,
    carriedKes: r.carried_kes as number,
    closingKes: r.closing_kes as number,
  }));
  return {
    date,
    early: c.early === 1,
    closedAt: c.closed_at,
    rule: describeRule(rule),
    vehicles,
    lines,
  };
}

// ---- set up ---------------------------------------------------------------------------------------------------

export interface SetupView {
  rules: { cutoffMin: number; carry: Rules['rule']; settlementDow: number; booksStart: string };
  earliestChange: string;
  firstOpen: string;
  today: string;
  vehicles: {
    id: number;
    plate: string;
    route: string;
    kind: string;
    capacity: number;
    offDays: number[];
    currentTargetKes: number;
    targets: { id: number; effectiveFrom: string; amountKes: number; reason: string }[];
    assignments: {
      id: number;
      crewId: number;
      crewName: string;
      role: string;
      shareBp: number;
      startDate: string;
      endDate: string | null;
    }[];
    garage: { id: number; from: string; to: string; reason: string }[];
    unassignedBp: number;
  }[];
  crews: {
    id: number;
    name: string;
    phoneMasked: string | null;
    plate: string | null;
    username: string | null;
  }[];
  holidays: { date: string; label: string }[];
}

export function setupView(ctx: Ctx): SetupView {
  requirePerm(ctx, 'fleet.view');
  const db = ctx.db;
  const rules = loadRules(db);
  const t = today(ctx);
  const open = firstOpenDate(db, rules);
  const names = new Map(
    all<{ id: number; name: string }>(db, 'SELECT id, name FROM crews').map((c) => [c.id, c.name]),
  );
  const vehicles = all<{
    id: number;
    plate: string;
    route: string;
    kind: string;
    capacity: number;
    off_dow_mask: number;
  }>(db, 'SELECT id, plate, route, kind, capacity, off_dow_mask FROM vehicles ORDER BY plate').map(
    (v) => {
      const targets = targetRows(db, v.id).sort(
        (a, b) => a.effectiveFrom.localeCompare(b.effectiveFrom) || a.id - b.id,
      );
      const reasons = new Map(
        all<{ id: number; reason: string }>(
          db,
          'SELECT id, reason FROM targets WHERE vehicle_id = ?',
          v.id,
        ).map((r) => [r.id, r.reason]),
      );
      const day = vehicleDay(db, v, open > t ? open : t);
      return {
        id: v.id,
        plate: v.plate,
        route: v.route,
        kind: v.kind,
        capacity: v.capacity,
        offDays: daysOfMask(v.off_dow_mask),
        currentTargetKes: targets.filter((x) => x.effectiveFrom <= t).at(-1)?.amountKes ?? 0,
        targets: targets.map((x) => ({
          id: x.id,
          effectiveFrom: x.effectiveFrom,
          amountKes: x.amountKes,
          reason: reasons.get(x.id) ?? '',
        })),
        assignments: all<{
          id: number;
          crew_id: number;
          role: string;
          share_bp: number;
          start_date: string;
          end_date: string | null;
        }>(
          db,
          'SELECT id, crew_id, role, share_bp, start_date, end_date FROM assignments WHERE vehicle_id = ? AND COALESCE(end_date, ?) >= ? ORDER BY id',
          v.id,
          '9999-12-31',
          addDays(open, -1),
        ).map((a) => ({
          id: a.id,
          crewId: a.crew_id,
          crewName: names.get(a.crew_id) ?? '',
          role: a.role,
          shareBp: a.share_bp,
          startDate: a.start_date,
          endDate: a.end_date,
        })),
        garage: all<{ id: number; from_date: string; to_date: string; reason: string }>(
          db,
          'SELECT id, from_date, to_date, reason FROM garage_spells WHERE vehicle_id = ? AND to_date >= ? ORDER BY from_date',
          v.id,
          open,
        ).map((g) => ({ id: g.id, from: g.from_date, to: g.to_date, reason: g.reason })),
        unassignedBp: accountableOn(db, v.id, day.date).length === 0 ? 10_000 : day.unassignedBp,
      };
    },
  );
  const crews = all<{
    id: number;
    name: string;
    phone_masked: string | null;
    username: string | null;
  }>(
    db,
    'SELECT c.id, c.name, c.phone_masked, (SELECT username FROM users WHERE crew_id = c.id) AS username FROM crews c ORDER BY c.name',
  ).map((c) => {
    const vid = vehicleOn(db, c.id, t);
    return {
      id: c.id,
      name: c.name,
      phoneMasked: c.phone_masked,
      plate: vid === null ? null : (allVehicles(db).find((v) => v.id === vid)?.plate ?? null),
      username: c.username,
    };
  });
  const holidays = all<{ date: string; label: string }>(
    db,
    'SELECT date, label FROM calendar_days WHERE date >= ? ORDER BY date',
    open,
  );
  const earliest = open > t ? open : t;
  return {
    rules: {
      cutoffMin: rules.cutoffMin,
      carry: rules.rule,
      settlementDow: rules.settlementDow,
      booksStart: rules.booksStart,
    },
    earliestChange: earliest,
    firstOpen: open,
    today: t,
    vehicles,
    crews,
    holidays,
  };
}

// ---- audit ----------------------------------------------------------------------------------------------------

export interface AuditRow {
  id: number;
  at: number;
  actorName: string;
  actorRole: string;
  action: string;
  entity: string;
  entityId: string;
  detail: Record<string, unknown>;
}

export function auditLog(
  ctx: Ctx,
  f: { limit?: number; before?: number; action?: string } = {},
): AuditRow[] {
  requirePerm(ctx, 'audit.view');
  const where: string[] = [];
  const params: (string | number)[] = [];
  if (f.before !== undefined) {
    where.push('id < ?');
    params.push(f.before);
  }
  if (f.action) {
    where.push('action LIKE ?');
    params.push(`${f.action.replace(/[%_]/g, '')}%`);
  }
  return all<{
    id: number;
    at: number;
    actor_name: string;
    actor_role: string;
    action: string;
    entity: string;
    entity_id: string;
    detail: string;
  }>(
    ctx.db,
    `SELECT id, at, actor_name, actor_role, action, entity, entity_id, detail FROM audit_log ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY id DESC LIMIT ?`,
    ...params,
    Math.min(f.limit ?? 50, 200),
  ).map((r) => ({
    id: r.id,
    at: r.at,
    actorName: r.actor_name,
    actorRole: r.actor_role,
    action: r.action,
    entity: r.entity,
    entityId: r.entity_id,
    detail: JSON.parse(r.detail) as Record<string, unknown>,
  }));
}
