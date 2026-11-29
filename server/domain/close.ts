import { A } from '../../shared/accounts.ts';
import { settleDay, ruleReason, type CarryRule } from '../../shared/settlement.ts';
import { addDays, nairobiDate, startOfNairobiDay } from '../../shared/time.ts';
import { all, get, insert, scalar, tx } from '../db/core.ts';
import type { Db } from '../db/core.ts';
import { conflict, unprocessable } from '../lib/errors.ts';
import { audit } from './audit.ts';
import { dayPlan, firstOpenDate, loadRules, vehicleFor } from './calendar.ts';
import type { Ctx } from './context.ts';
import { moveCrew } from './journal.ts';

export interface CloseSummary {
  date: string;
  early: boolean;
  lines: number;
  targetKes: number;
  remittedKes: number;
  deductedKes: number;
  waivedKes: number;
  carriedKes: number;
}

interface Activity {
  adjusted: number;
  remitted: number;
  deducted: number;
  manualWaived: number;
}

function activityFor(db: Db, crewId: number, date: string): Activity {
  const sum = (sql: string) => scalar<number>(db, sql, [crewId, date], 0);
  return {
    adjusted: sum(
      'SELECT COALESCE(SUM(amount_kes),0) FROM adjustments WHERE crew_id = ? AND effective_date = ?',
    ),
    remitted: sum(
      'SELECT COALESCE(SUM(amount_kes),0) FROM remittances WHERE crew_id = ? AND is_test = 0 AND credit_date = ?',
    ),
    deducted: sum(
      `SELECT COALESCE(SUM(amount_kes),0) FROM deductions WHERE crew_id = ? AND status = 'approved' AND counted_on = ?`,
    ),
    manualWaived: sum(
      'SELECT COALESCE(SUM(amount_kes),0) FROM waivers WHERE crew_id = ? AND effective_date = ?',
    ),
  };
}

const lastClosing = (db: Db, crewId: number): number =>
  scalar<number>(
    db,
    'SELECT closing_kes FROM close_lines WHERE crew_id = ? ORDER BY date DESC LIMIT 1',
    [crewId],
    0,
  );

/**
 * Close the oldest open day. Every vehicle and every crew member with a target or any movement that day gets a
 * line that compares what was expected with what was remitted and deducted, applies the owner's carry rule to
 * a shortfall and carries a surplus as a visible credit. The line is a snapshot: later money, later approvals and
 * later rule changes cannot alter it, they count for the next open day.
 */
export function closeDay(ctx: Ctx, opts: { date?: string; early?: boolean } = {}): CloseSummary {
  return tx(ctx.db, () => {
    const rules = loadRules(ctx.db);
    const open = firstOpenDate(ctx.db, rules);
    const date = opts.date ?? open;
    const today = nairobiDate(ctx.now());
    if (date !== open)
      throw conflict(
        date < open ? `${date} is already closed.` : `Close ${open} first. Days close in order.`,
        date < open ? 'already_closed' : 'close_in_order',
      );
    if (date > today) throw unprocessable('A day that has not started cannot be closed.', 'date');
    const early = date === today && ctx.now() < startOfNairobiDay(date) + rules.cutoffMin * 60_000;
    if (early && opts.early !== true)
      throw conflict(
        `It is before the cut-off. Closing now counts only what has been remitted so far. Confirm to close early.`,
        'before_cutoff',
      );
    const closeId = insert(
      ctx.db,
      'INSERT INTO daily_closes (date, closed_at, closed_by, early, rule) VALUES (?,?,?,?,?)',
      date,
      ctx.now(),
      ctx.actor.id,
      early ? 1 : 0,
      JSON.stringify(rules.rule),
    );
    const plan = dayPlan(ctx.db, date);
    for (const v of plan) {
      insert(
        ctx.db,
        `INSERT INTO close_vehicles (close_id, date, vehicle_id, status, base_kes, effective_kes, unassigned_kes, reduction_reason) VALUES (?,?,?,?,?,?,?,?)`,
        closeId,
        date,
        v.vehicleId,
        v.status,
        v.baseKes,
        v.effectiveKes,
        v.effectiveKes === 0 ? 0 : v.effectiveKes - v.parts.reduce((a, b) => a + b, 0),
        v.reductionReason,
      );
    }
    // Crews that owe a target today, plus anyone with a balance or movement (a former crew member paying arrears).
    const targets = new Map<number, { vehicleId: number; targetKes: number; shareBp: number }>();
    for (const v of plan)
      v.accountable.forEach((a, i) =>
        targets.set(a.crewId, {
          vehicleId: v.vehicleId,
          targetKes: v.parts[i] ?? 0,
          shareBp: a.shareBp,
        }),
      );
    const crewIds = new Set<number>(targets.keys());
    for (const c of all<{ id: number }>(ctx.db, 'SELECT id FROM crews')) {
      if (crewIds.has(c.id)) continue;
      const a = activityFor(ctx.db, c.id, date);
      if (
        lastClosing(ctx.db, c.id) !== 0 ||
        a.adjusted !== 0 ||
        a.remitted > 0 ||
        a.deducted > 0 ||
        a.manualWaived > 0
      )
        crewIds.add(c.id);
    }
    const out: CloseSummary = {
      date,
      early,
      lines: 0,
      targetKes: 0,
      remittedKes: 0,
      deductedKes: 0,
      waivedKes: 0,
      carriedKes: 0,
    };
    for (const crewId of [...crewIds].sort((a, b) => a - b)) {
      const t = targets.get(crewId);
      const vehicleId = t?.vehicleId ?? vehicleFor(ctx.db, crewId, date);
      if (vehicleId === null) continue;
      const act = activityFor(ctx.db, crewId, date);
      const opening = lastClosing(ctx.db, crewId);
      const target = t?.targetKes ?? 0;
      const r = settleDay({
        openingKes: opening,
        expectedKes: target + act.adjusted,
        remittedKes: act.remitted,
        deductedKes: act.deducted,
        manualWaivedKes: act.manualWaived,
        rule: rules.rule,
      });
      const ruleWaived = r.waivedKes - act.manualWaived;
      insert(
        ctx.db,
        `INSERT INTO close_lines (close_id, date, crew_id, vehicle_id, share_bp, opening_kes, target_kes, adjusted_kes, expected_kes, remitted_kes, deducted_kes, waived_kes, carried_kes, closing_kes, rule_waived_kes)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        closeId,
        date,
        crewId,
        vehicleId,
        t?.shareBp ?? 0,
        opening,
        target,
        act.adjusted,
        target + act.adjusted,
        act.remitted,
        act.deducted,
        r.waivedKes,
        r.carriedKes,
        r.closingKes,
        ruleWaived,
      );
      if (target > 0)
        moveCrew(ctx, {
          kind: 'accrual',
          refType: 'close',
          refId: closeId,
          bizDate: date,
          memo: `Target ${date}`,
          crewId,
          vehicleId,
          other: A.target,
          amount: target,
          owes: true,
        });
      if (ruleWaived > 0)
        moveCrew(ctx, {
          kind: 'rule_waiver',
          refType: 'close',
          refId: closeId,
          bizDate: date,
          memo: ruleReason(rules.rule as CarryRule),
          crewId,
          vehicleId,
          other: A.waived,
          amount: ruleWaived,
          owes: false,
        });
      out.lines += 1;
      out.targetKes += target;
      out.remittedKes += act.remitted;
      out.deductedKes += act.deducted;
      out.waivedKes += r.waivedKes;
      out.carriedKes += r.carriedKes;
    }
    audit(ctx, early ? 'day.close_early' : 'day.close', 'daily_close', date, { ...out });
    return out;
  });
}

/** Close every open day up to and including `through` (never later than yesterday unless `early`). */
export function closeThrough(
  ctx: Ctx,
  through: string,
  opts: { early?: boolean } = {},
): CloseSummary[] {
  return tx(ctx.db, () => {
    const out: CloseSummary[] = [];
    for (let d = firstOpenDate(ctx.db); d <= through; d = addDays(d, 1))
      out.push(
        closeDay(ctx, { date: d, ...(opts.early === undefined ? {} : { early: opts.early }) }),
      );
    return out;
  });
}

export const isClosed = (db: Db, date: string): boolean =>
  !!get(db, 'SELECT 1 FROM daily_closes WHERE date = ?', date);
