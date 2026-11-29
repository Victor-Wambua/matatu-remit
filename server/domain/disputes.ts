import { A } from '../../shared/accounts.ts';
import { addDays, isDate, nairobiDate } from '../../shared/time.ts';
import { all, get, insert, run, tx } from '../db/core.ts';
import { conflict, forbidden, notFound, unprocessable } from '../lib/errors.ts';
import { audit } from './audit.ts';
import { crewPosition, firstOpenDate, vehicleFor, vehicleOn } from './calendar.ts';
import type { Ctx } from './context.ts';
import { requirePerm } from './guard.ts';
import { moveCrew } from './journal.ts';
import { assertCrew } from './scope.ts';
import { assertWeekOpenFor } from './weeks.ts';

export const DISPUTE_DAYS_BACK = 60;

export interface DisputeView {
  id: number;
  crewId: number;
  crewName: string;
  plate: string;
  forDate: string;
  text: string;
  status: 'open' | 'resolved';
  createdAt: number;
  resolvedAt: number | null;
  resolution: string;
  adjustmentKes: number | null;
}

interface DisputeRow {
  id: number;
  crew_id: number;
  vehicle_id: number;
  for_date: string;
  text: string;
  status: 'open' | 'resolved';
  created_at: number;
  resolved_at: number | null;
  resolution: string;
  adjustment_id: number | null;
  crew_name: string;
  plate: string;
  adj: number | null;
}

/** A crew member queries a day. The day itself is never edited: the owner answers with a note, and an adjustment if one is due. */
export function raiseDispute(ctx: Ctx, forDate: string, text: string): number {
  requirePerm(ctx, 'crew.self');
  const crewId = ctx.actor.crewId;
  if (crewId === null) throw forbidden();
  if (!isDate(forDate)) throw unprocessable('Use a date like 2026-11-28.', 'forDate');
  return tx(ctx.db, () => {
    const today = nairobiDate(ctx.now());
    if (forDate > today) throw unprocessable('That day has not happened yet.', 'forDate');
    if (forDate < addDays(today, -DISPUTE_DAYS_BACK))
      throw unprocessable(`You can query a day up to ${DISPUTE_DAYS_BACK} days back.`, 'forDate');
    const vehicleId = vehicleOn(ctx.db, crewId, forDate);
    if (vehicleId === null) throw unprocessable('You were not on a vehicle that day.', 'forDate');
    if (
      get(
        ctx.db,
        `SELECT id FROM disputes WHERE crew_id = ? AND for_date = ? AND status = 'open'`,
        crewId,
        forDate,
      )
    )
      throw conflict('You already have a query open for that day.', 'duplicate_dispute');
    const id = insert(
      ctx.db,
      'INSERT INTO disputes (crew_id, vehicle_id, for_date, text, created_by, created_at) VALUES (?,?,?,?,?,?)',
      crewId,
      vehicleId,
      forDate,
      text,
      ctx.actor.id,
      ctx.now(),
    );
    audit(ctx, 'dispute.raise', 'dispute', id, { forDate, crewId });
    return id;
  });
}

/**
 * The owner resolves a query with a note. A non-zero amount creates an adjustment entry (positive: the crew owes
 * more; negative: owes less), counted on the first open day. It is refused for a settled week until the owner
 * reopens it. A zero amount resolves the query with the note and no money moving.
 */
export function resolveDispute(
  ctx: Ctx,
  id: number,
  adjustmentKes: number,
  note: string,
): DisputeView {
  requirePerm(ctx, 'dispute.resolve');
  if (note.trim().length < 3)
    throw unprocessable('Write the answer the crew member will read.', 'note');
  if (!Number.isInteger(adjustmentKes) || Math.abs(adjustmentKes) > 1_000_000)
    throw unprocessable('Enter a whole number of shillings, or 0 for no change.', 'amount');
  tx(ctx.db, () => {
    const d = get<{ crew_id: number; vehicle_id: number; for_date: string; status: string }>(
      ctx.db,
      'SELECT crew_id, vehicle_id, for_date, status FROM disputes WHERE id = ?',
      id,
    );
    if (!d) throw notFound('We could not find that query.');
    if (d.status !== 'open') throw conflict('That query was already answered.', 'already_resolved');
    let adjustmentId: number | null = null;
    if (adjustmentKes !== 0) {
      assertWeekOpenFor(ctx.db, d.for_date);
      const eff = firstOpenDate(ctx.db);
      adjustmentId = insert(
        ctx.db,
        'INSERT INTO adjustments (crew_id, vehicle_id, for_date, effective_date, amount_kes, reason, dispute_id, created_by, created_at) VALUES (?,?,?,?,?,?,?,?,?)',
        d.crew_id,
        d.vehicle_id,
        d.for_date,
        eff,
        adjustmentKes,
        note.trim(),
        id,
        ctx.actor.id,
        ctx.now(),
      );
      moveCrew(ctx, {
        kind: 'adjustment',
        refType: 'adjustment',
        refId: adjustmentId,
        bizDate: eff,
        memo: `Adjustment for ${d.for_date}`,
        crewId: d.crew_id,
        vehicleId: d.vehicle_id,
        other: A.adjust,
        amount: Math.abs(adjustmentKes),
        owes: adjustmentKes > 0,
      });
    }
    run(
      ctx.db,
      `UPDATE disputes SET status = 'resolved', resolved_by = ?, resolved_at = ?, resolution = ?, adjustment_id = ? WHERE id = ?`,
      ctx.actor.id,
      ctx.now(),
      note.trim(),
      adjustmentId,
      id,
    );
    audit(ctx, 'dispute.resolve', 'dispute', id, {
      adjustment: adjustmentKes,
      adjustmentId,
      crewId: d.crew_id,
      forDate: d.for_date,
    });
  });
  return listDisputes(ctx, { id })[0] as DisputeView;
}

export function listDisputes(
  ctx: Ctx,
  f: { status?: 'open' | 'resolved'; crewId?: number; id?: number } = {},
): DisputeView[] {
  if (ctx.actor.role === 'crew') {
    if (ctx.actor.crewId === null) throw forbidden();
    f = { ...f, crewId: ctx.actor.crewId };
  } else requirePerm(ctx, 'fleet.view');
  if (f.crewId !== undefined) assertCrew(ctx, f.crewId);
  const where: string[] = [];
  const params: (string | number)[] = [];
  if (f.status) {
    where.push('x.status = ?');
    params.push(f.status);
  }
  if (f.crewId !== undefined) {
    where.push('x.crew_id = ?');
    params.push(f.crewId);
  }
  if (f.id !== undefined) {
    where.push('x.id = ?');
    params.push(f.id);
  }
  return all<DisputeRow>(
    ctx.db,
    `SELECT x.*, c.name AS crew_name, v.plate, a.amount_kes AS adj FROM disputes x JOIN crews c ON c.id = x.crew_id JOIN vehicles v ON v.id = x.vehicle_id
       LEFT JOIN adjustments a ON a.id = x.adjustment_id ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
      ORDER BY x.status = 'open' DESC, x.created_at DESC LIMIT 100`,
    ...params,
  ).map((r) => ({
    id: r.id,
    crewId: r.crew_id,
    crewName: r.crew_name,
    plate: r.plate,
    forDate: r.for_date,
    text: r.text,
    status: r.status,
    createdAt: r.created_at,
    resolvedAt: r.resolved_at,
    resolution: r.resolution,
    adjustmentKes: r.adj,
  }));
}

/** The owner waives part of what a crew member owes, with a reason. Never more than they owe now. */
export function createWaiver(
  ctx: Ctx,
  w: { crewId: number; amountKes: number; reason: string; forDate?: string },
): number {
  requirePerm(ctx, 'waiver.create');
  if (w.reason.trim().length < 3) throw unprocessable('A waiver needs a reason.', 'reason');
  if (!Number.isInteger(w.amountKes) || w.amountKes < 1)
    throw unprocessable('Enter a whole number of shillings above zero.', 'amount');
  assertCrew(ctx, w.crewId);
  return tx(ctx.db, () => {
    if (w.forDate !== undefined) {
      if (!isDate(w.forDate)) throw unprocessable('Use a date like 2026-11-28.', 'forDate');
      assertWeekOpenFor(ctx.db, w.forDate);
    }
    const today = nairobiDate(ctx.now());
    const owed = crewPosition(ctx.db, w.crewId, today).owedKes;
    if (w.amountKes > owed)
      throw unprocessable(
        owed > 0
          ? `This crew member owes KES ${owed.toLocaleString('en-KE')}. A waiver cannot be more than that.`
          : 'This crew member owes nothing, so there is nothing to waive.',
        'amount',
      );
    const vehicleId = vehicleFor(ctx.db, w.crewId, today);
    if (vehicleId === null) throw unprocessable('That crew member has no vehicle.', 'crewId');
    const eff = firstOpenDate(ctx.db);
    const id = insert(
      ctx.db,
      'INSERT INTO waivers (crew_id, vehicle_id, for_date, effective_date, amount_kes, reason, created_by, created_at) VALUES (?,?,?,?,?,?,?,?)',
      w.crewId,
      vehicleId,
      w.forDate ?? null,
      eff,
      w.amountKes,
      w.reason.trim(),
      ctx.actor.id,
      ctx.now(),
    );
    moveCrew(ctx, {
      kind: 'waiver',
      refType: 'waiver',
      refId: id,
      bizDate: eff,
      memo: 'Waiver',
      crewId: w.crewId,
      vehicleId,
      other: A.waived,
      amount: w.amountKes,
      owes: false,
    });
    audit(ctx, 'waiver.create', 'waiver', id, {
      crewId: w.crewId,
      amount: w.amountKes,
      reason: w.reason.trim(),
    });
    return id;
  });
}

export const openDisputeCount = (ctx: Ctx): number =>
  (
    get<{ n: number }>(ctx.db, `SELECT COUNT(*) AS n FROM disputes WHERE status = 'open'`) as {
      n: number;
    }
  ).n;

export const waiversFor = (ctx: Ctx, crewId: number) => {
  assertCrew(ctx, crewId);
  return all<{ id: number; effective_date: string; amount_kes: number; reason: string }>(
    ctx.db,
    'SELECT id, effective_date, amount_kes, reason FROM waivers WHERE crew_id = ? ORDER BY id DESC LIMIT 50',
    crewId,
  );
};
