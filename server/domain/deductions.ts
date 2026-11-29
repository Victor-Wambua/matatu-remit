import { A } from '../../shared/accounts.ts';
import { addDays, nairobiDate } from '../../shared/time.ts';
import { all, get, insert, run, tx } from '../db/core.ts';
import type { Db } from '../db/core.ts';
import { conflict, forbidden, notFound, unprocessable } from '../lib/errors.ts';
import { audit } from './audit.ts';
import { attributedCrew, firstOpenDate, vehicleFor } from './calendar.ts';
import type { Ctx } from './context.ts';
import { requirePerm } from './guard.ts';
import { moveCrew } from './journal.ts';
import { assertCrew } from './scope.ts';
import { assertWeekOpenFor } from './weeks.ts';

export const DEDUCTION_KINDS = ['fuel', 'repair', 'fine', 'parking'] as const;
export type DeductionKind = (typeof DEDUCTION_KINDS)[number];

/** How far back a crew member may submit a cost they paid. */
export const SUBMIT_DAYS_BACK = 7;

export interface DeductionRow {
  id: number;
  crew_id: number;
  vehicle_id: number;
  for_date: string;
  kind: DeductionKind;
  amount_kes: number;
  reason: string;
  slip_no: string;
  status: 'pending' | 'approved' | 'rejected';
  submitted_at: number;
  decided_at: number | null;
  decision_note: string;
  counted_on: string | null;
}

export interface DeductionView {
  id: number;
  crewId: number;
  crewName: string;
  plate: string;
  forDate: string;
  kind: DeductionKind;
  amountKes: number;
  reason: string;
  slipNo: string;
  status: DeductionRow['status'];
  submittedAt: number;
  decidedAt: number | null;
  decisionNote: string;
  countedOn: string | null;
  /** True when it was decided after its own day closed, so it counts on a later day. */
  late: boolean;
}

export interface NewDeduction {
  forDate: string;
  kind: DeductionKind;
  amountKes: number;
  reason: string;
  slipNo: string;
}

/**
 * A crew member records a cost they paid for the vehicle. It is charged against the driver who is accountable
 * that day (the largest share on a shift split), and it counts for nothing until a person approves it.
 */
export function submitDeduction(ctx: Ctx, d: NewDeduction): number {
  requirePerm(ctx, 'crew.self');
  const crewId = ctx.actor.crewId;
  if (crewId === null) throw forbidden();
  return tx(ctx.db, () => {
    const today = nairobiDate(ctx.now());
    if (d.forDate > today) throw unprocessable('That day has not happened yet.', 'forDate');
    if (d.forDate < addDays(today, -SUBMIT_DAYS_BACK))
      throw unprocessable(
        `Costs can be recorded up to ${SUBMIT_DAYS_BACK} days back. Query the day instead.`,
        'forDate',
      );
    if (!(DEDUCTION_KINDS as readonly string[]).includes(d.kind))
      throw unprocessable('Choose fuel, repair, fine or parking.', 'kind');
    const vehicleId = get<{ vehicle_id: number }>(
      ctx.db,
      `SELECT vehicle_id FROM assignments WHERE crew_id = ? AND start_date <= ? AND COALESCE(end_date, '9999-12-31') >= ?`,
      crewId,
      d.forDate,
      d.forDate,
    )?.vehicle_id;
    if (vehicleId === undefined)
      throw unprocessable('You were not on a vehicle that day.', 'forDate');
    const chargedTo = attributedCrew(ctx.db, vehicleId, d.forDate);
    if (chargedTo === null)
      throw unprocessable(
        'Nobody owes a target on that vehicle that day, so there is nothing to deduct from.',
        'forDate',
      );
    const id = insert(
      ctx.db,
      `INSERT INTO deductions (crew_id, vehicle_id, for_date, kind, amount_kes, reason, slip_no, submitted_by, submitted_at) VALUES (?,?,?,?,?,?,?,?,?)`,
      chargedTo,
      vehicleId,
      d.forDate,
      d.kind,
      d.amountKes,
      d.reason,
      d.slipNo,
      ctx.actor.id,
      ctx.now(),
    );
    audit(ctx, 'deduction.submit', 'deduction', id, {
      forDate: d.forDate,
      kind: d.kind,
      amount: d.amountKes,
      chargedTo,
      byCrew: crewId,
    });
    return id;
  });
}

/**
 * Approve or reject a pending deduction. Approval reduces what the crew owes: it counts on the day it is for if that
 * day is still open, otherwise on the first open day (and says so). A closed day is never rewritten. A rejection
 * changes no money, so a rejection after the day closed leaves the closed day exactly as it was.
 */
export function decideDeduction(
  ctx: Ctx,
  id: number,
  decision: 'approve' | 'reject',
  note: string,
): DeductionView {
  requirePerm(ctx, 'deduction.decide');
  const trimmed = note.trim();
  if (decision === 'reject' && trimmed.length < 3)
    throw unprocessable('Say why it was rejected.', 'note');
  tx(ctx.db, () => {
    const d = get<DeductionRow>(ctx.db, 'SELECT * FROM deductions WHERE id = ?', id);
    if (!d) throw notFound('We could not find that deduction.');
    if (d.status !== 'pending')
      throw conflict(`That deduction was already ${d.status}.`, 'already_decided');
    if (decision === 'approve') {
      const open = firstOpenDate(ctx.db);
      const countedOn = d.for_date < open ? open : d.for_date;
      if (d.for_date < open) assertWeekOpenFor(ctx.db, d.for_date);
      run(
        ctx.db,
        `UPDATE deductions SET status = 'approved', decided_by = ?, decided_at = ?, decision_note = ?, counted_on = ? WHERE id = ?`,
        ctx.actor.id,
        ctx.now(),
        trimmed,
        countedOn,
        id,
      );
      moveCrew(ctx, {
        kind: 'deduction',
        refType: 'deduction',
        refId: id,
        bizDate: countedOn,
        memo: `${d.kind} ${d.slip_no}`.trim(),
        crewId: d.crew_id,
        vehicleId: d.vehicle_id,
        other: A.costs,
        amount: d.amount_kes,
        owes: false,
      });
      audit(ctx, 'deduction.approve', 'deduction', id, {
        amount: d.amount_kes,
        forDate: d.for_date,
        countedOn,
        crewId: d.crew_id,
      });
    } else {
      run(
        ctx.db,
        `UPDATE deductions SET status = 'rejected', decided_by = ?, decided_at = ?, decision_note = ? WHERE id = ?`,
        ctx.actor.id,
        ctx.now(),
        trimmed,
        id,
      );
      audit(ctx, 'deduction.reject', 'deduction', id, {
        amount: d.amount_kes,
        forDate: d.for_date,
        crewId: d.crew_id,
        note: trimmed,
      });
    }
  });
  return listDeductions(ctx, { id }).at(0) as DeductionView;
}

export function listDeductions(
  ctx: Ctx,
  f: { status?: DeductionRow['status']; crewId?: number; id?: number } = {},
): DeductionView[] {
  if (ctx.actor.role === 'crew') {
    if (ctx.actor.crewId === null) throw forbidden();
    f = { ...f, crewId: ctx.actor.crewId };
  } else requirePerm(ctx, 'fleet.view');
  if (f.crewId !== undefined) assertCrew(ctx, f.crewId);
  const where: string[] = [];
  const params: (string | number)[] = [];
  if (f.status) (where.push('x.status = ?'), params.push(f.status));
  if (f.crewId !== undefined) (where.push('x.crew_id = ?'), params.push(f.crewId));
  if (f.id !== undefined) (where.push('x.id = ?'), params.push(f.id));
  return all<DeductionRow & { crew_name: string; plate: string }>(
    ctx.db,
    `SELECT x.*, c.name AS crew_name, v.plate FROM deductions x JOIN crews c ON c.id = x.crew_id JOIN vehicles v ON v.id = x.vehicle_id
      ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY x.status = 'pending' DESC, x.submitted_at DESC LIMIT 100`,
    ...params,
  ).map((r) => ({
    id: r.id,
    crewId: r.crew_id,
    crewName: r.crew_name,
    plate: r.plate,
    forDate: r.for_date,
    kind: r.kind,
    amountKes: r.amount_kes,
    reason: r.reason,
    slipNo: r.slip_no,
    status: r.status,
    submittedAt: r.submitted_at,
    decidedAt: r.decided_at,
    decisionNote: r.decision_note,
    countedOn: r.counted_on,
    late: r.counted_on !== null && r.counted_on !== r.for_date,
  }));
}

export const pendingDeductionCount = (db: Db): number =>
  (
    get<{ n: number }>(db, `SELECT COUNT(*) AS n FROM deductions WHERE status = 'pending'`) as {
      n: number;
    }
  ).n;

/** The vehicle a crew member is on, for a form's default. */
export const myVehicle = (db: Db, crewId: number, date: string): number | null =>
  vehicleFor(db, crewId, date);
