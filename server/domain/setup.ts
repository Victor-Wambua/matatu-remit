import { MAX_KES } from '../../shared/money.ts';
import { maskOf } from '../../shared/targets.ts';
import { addDays, isDate, nairobiDate } from '../../shared/time.ts';
import { all, get, insert, run, scalar, tx } from '../db/core.ts';
import { conflict, notFound, unprocessable } from '../lib/errors.ts';
import { audit } from './audit.ts';
import { firstOpenDate, loadRules, vehicleDay } from './calendar.ts';
import type { Ctx } from './context.ts';
import { requirePerm } from './guard.ts';

const todayOf = (ctx: Ctx): string => nairobiDate(ctx.now());

/** The earliest date a rule change may take effect: today or the first open day, whichever is later. */
export const earliestChange = (ctx: Ctx): string => {
  const open = firstOpenDate(ctx.db);
  const t = todayOf(ctx);
  return open > t ? open : t;
};

function checkDate(value: string, field: string): void {
  if (!isDate(value)) throw unprocessable('Use a date like 2026-11-30.', field);
}

export interface NewVehicle {
  plate: string;
  route: string;
  kind: 'matatu' | 'bus' | 'van';
  capacity: number;
  offDays: number[];
  targetKes: number;
  effectiveFrom: string;
}

export function createVehicle(ctx: Ctx, v: NewVehicle): number {
  requirePerm(ctx, 'setup.manage');
  const plate = v.plate.toUpperCase().replace(/\s+/g, ' ').trim();
  return tx(ctx.db, () => {
    if (get(ctx.db, 'SELECT id FROM vehicles WHERE plate = ?', plate))
      throw conflict('That plate is already on the list.', 'duplicate_plate');
    const owner = get<{ id: number }>(ctx.db, 'SELECT id FROM owners ORDER BY id LIMIT 1');
    if (!owner) throw notFound('No owner is set up.');
    const id = insert(
      ctx.db,
      'INSERT INTO vehicles (owner_id, plate, kind, route, capacity, off_dow_mask, created_at) VALUES (?,?,?,?,?,?,?)',
      owner.id,
      plate,
      v.kind,
      v.route,
      v.capacity,
      maskOf(v.offDays),
      ctx.now(),
    );
    audit(ctx, 'vehicle.create', 'vehicle', id, { plate, route: v.route });
    changeTarget(ctx, {
      vehicleId: id,
      effectiveFrom: v.effectiveFrom,
      amountKes: v.targetKes,
      reason: 'Starting target',
    });
    return id;
  });
}

export function setOffDays(ctx: Ctx, vehicleId: number, days: number[]): void {
  requirePerm(ctx, 'setup.manage');
  tx(ctx.db, () => {
    if (!get(ctx.db, 'SELECT id FROM vehicles WHERE id = ?', vehicleId))
      throw notFound('We could not find that vehicle.');
    run(ctx.db, 'UPDATE vehicles SET off_dow_mask = ? WHERE id = ?', maskOf(days), vehicleId);
    audit(ctx, 'vehicle.off_days', 'vehicle', vehicleId, { days });
  });
}

export interface NewCrew {
  name: string;
  phoneMasked: string | null;
  phoneHash: string | null;
}

export function createCrew(ctx: Ctx, c: NewCrew): number {
  requirePerm(ctx, 'setup.manage');
  return tx(ctx.db, () => {
    const owner = get<{ id: number }>(ctx.db, 'SELECT id FROM owners ORDER BY id LIMIT 1');
    if (!owner) throw notFound('No owner is set up.');
    const id = insert(
      ctx.db,
      'INSERT INTO crews (owner_id, name, phone_hash, phone_masked, created_at) VALUES (?,?,?,?,?)',
      owner.id,
      c.name,
      c.phoneHash,
      c.phoneMasked,
      ctx.now(),
    );
    audit(ctx, 'crew.create', 'crew', id, {});
    return id;
  });
}

/** Change a vehicle's target from a stated date. It can never start in the past or on a closed day, so no past day is rewritten. */
export function changeTarget(
  ctx: Ctx,
  t: { vehicleId: number; effectiveFrom: string; amountKes: number; reason: string },
): number {
  requirePerm(ctx, 'target.change');
  checkDate(t.effectiveFrom, 'effectiveFrom');
  if (!Number.isInteger(t.amountKes) || t.amountKes < 1 || t.amountKes > MAX_KES)
    throw unprocessable('Enter a target in whole shillings.', 'amount');
  return tx(ctx.db, () => {
    if (!get(ctx.db, 'SELECT id FROM vehicles WHERE id = ?', t.vehicleId))
      throw notFound('We could not find that vehicle.');
    const earliest = earliestChange(ctx);
    if (t.effectiveFrom < earliest)
      throw unprocessable(
        `A target can start from ${earliest} at the earliest. Past and closed days are never changed.`,
        'effectiveFrom',
        'past_date',
      );
    const id = insert(
      ctx.db,
      'INSERT INTO targets (vehicle_id, effective_from, amount_kes, reason, created_by, created_at) VALUES (?,?,?,?,?,?)',
      t.vehicleId,
      t.effectiveFrom,
      t.amountKes,
      t.reason,
      ctx.actor.id,
      ctx.now(),
    );
    audit(ctx, 'target.change', 'vehicle', t.vehicleId, {
      effectiveFrom: t.effectiveFrom,
      amount: t.amountKes,
      reason: t.reason,
    });
    return id;
  });
}

export interface NewAssignment {
  crewId: number;
  vehicleId: number;
  role: 'driver' | 'conductor';
  shareBp: number;
  startDate: string;
}

export function assignCrew(ctx: Ctx, a: NewAssignment): number {
  requirePerm(ctx, 'setup.manage');
  checkDate(a.startDate, 'startDate');
  return tx(ctx.db, () => {
    if (!get(ctx.db, 'SELECT id FROM crews WHERE id = ?', a.crewId))
      throw notFound('We could not find that crew member.');
    if (!get(ctx.db, 'SELECT id FROM vehicles WHERE id = ?', a.vehicleId))
      throw notFound('We could not find that vehicle.');
    const open = firstOpenDate(ctx.db);
    if (a.startDate < open)
      throw unprocessable(
        `An assignment can start from ${open} at the earliest. Closed days are never changed.`,
        'startDate',
        'past_date',
      );
    if (
      a.role === 'conductor'
        ? a.shareBp !== 0
        : !(Number.isInteger(a.shareBp) && a.shareBp >= 1 && a.shareBp <= 10_000)
    )
      throw unprocessable(
        a.role === 'conductor'
          ? 'A conductor owes no share of the target.'
          : 'A driver share is from 1 % to 100 %.',
        'shareBp',
      );
    if (a.role === 'driver') {
      const crewBusy = get(
        ctx.db,
        `SELECT id FROM assignments WHERE crew_id = ? AND role = 'driver' AND COALESCE(end_date, '9999-12-31') >= ?`,
        a.crewId,
        a.startDate,
      );
      if (crewBusy)
        throw conflict(
          'That crew member already owes a target on a vehicle from then. End that assignment first.',
          'crew_busy',
        );
      const taken = scalar<number>(
        ctx.db,
        `SELECT COALESCE(SUM(share_bp),0) FROM assignments WHERE vehicle_id = ? AND role = 'driver' AND COALESCE(end_date, '9999-12-31') >= ?`,
        [a.vehicleId, a.startDate],
        0,
      );
      if (taken + a.shareBp > 10_000)
        throw unprocessable(
          `Shares on one vehicle cannot add up to more than 100 %. ${((10_000 - taken) / 100).toFixed(0)} % is left.`,
          'shareBp',
          'share_over',
        );
    }
    const id = insert(
      ctx.db,
      'INSERT INTO assignments (crew_id, vehicle_id, role, share_bp, start_date, created_at) VALUES (?,?,?,?,?,?)',
      a.crewId,
      a.vehicleId,
      a.role,
      a.shareBp,
      a.startDate,
      ctx.now(),
    );
    audit(ctx, 'assignment.create', 'assignment', id, {
      crewId: a.crewId,
      vehicleId: a.vehicleId,
      role: a.role,
      shareBp: a.shareBp,
      startDate: a.startDate,
    });
    return id;
  });
}

/** `lastDay` is the last day the crew member works the vehicle. It cannot be a closed day's change: the earliest is the day before the first open day. */
export function endAssignment(ctx: Ctx, id: number, lastDay: string): void {
  requirePerm(ctx, 'setup.manage');
  checkDate(lastDay, 'lastDay');
  tx(ctx.db, () => {
    const a = get<{ start_date: string; end_date: string | null }>(
      ctx.db,
      'SELECT start_date, end_date FROM assignments WHERE id = ?',
      id,
    );
    if (!a) throw notFound('We could not find that assignment.');
    const earliest = addDays(firstOpenDate(ctx.db), -1);
    if (lastDay < earliest || lastDay < a.start_date)
      throw unprocessable(
        'That would change a closed day. Choose the last day from the first open day on.',
        'lastDay',
        'past_date',
      );
    run(ctx.db, 'UPDATE assignments SET end_date = ? WHERE id = ?', lastDay, id);
    audit(ctx, 'assignment.end', 'assignment', id, { lastDay });
  });
}

export function addHoliday(ctx: Ctx, date: string, label: string): void {
  requirePerm(ctx, 'setup.manage');
  checkDate(date, 'date');
  tx(ctx.db, () => {
    if (date < firstOpenDate(ctx.db))
      throw unprocessable('That day is already closed.', 'date', 'past_date');
    if (get(ctx.db, 'SELECT date FROM calendar_days WHERE date = ?', date))
      throw conflict('That day is already on the list.', 'duplicate_holiday');
    insert(
      ctx.db,
      'INSERT INTO calendar_days (date, label, created_at) VALUES (?,?,?)',
      date,
      label,
      ctx.now(),
    );
    audit(ctx, 'calendar.add', 'calendar', date, { label });
  });
}

export function removeHoliday(ctx: Ctx, date: string): void {
  requirePerm(ctx, 'setup.manage');
  tx(ctx.db, () => {
    if (date < firstOpenDate(ctx.db))
      throw unprocessable('That day is already closed.', 'date', 'past_date');
    if (!get(ctx.db, 'SELECT date FROM calendar_days WHERE date = ?', date))
      throw notFound('That day is not on the list.');
    run(ctx.db, 'DELETE FROM calendar_days WHERE date = ?', date);
    audit(ctx, 'calendar.remove', 'calendar', date, {});
  });
}

/** A vehicle in the garage for a date range owes no target on those days. Only open days can be marked. */
export function addGarageSpell(
  ctx: Ctx,
  g: { vehicleId: number; from: string; to: string; reason: string },
): number {
  requirePerm(ctx, 'setup.manage');
  checkDate(g.from, 'from');
  checkDate(g.to, 'to');
  return tx(ctx.db, () => {
    if (!get(ctx.db, 'SELECT id FROM vehicles WHERE id = ?', g.vehicleId))
      throw notFound('We could not find that vehicle.');
    const open = firstOpenDate(ctx.db);
    if (g.from < open)
      throw unprocessable(
        `The garage dates can start from ${open} at the earliest. Closed days are never changed.`,
        'from',
        'past_date',
      );
    if (g.to < g.from) throw unprocessable('The last garage day cannot be before the first.', 'to');
    if (g.to > addDays(g.from, 365)) throw unprocessable('A garage spell is at most a year.', 'to');
    const id = insert(
      ctx.db,
      'INSERT INTO garage_spells (vehicle_id, from_date, to_date, reason, created_by, created_at) VALUES (?,?,?,?,?,?)',
      g.vehicleId,
      g.from,
      g.to,
      g.reason,
      ctx.actor.id,
      ctx.now(),
    );
    audit(ctx, 'garage.add', 'vehicle', g.vehicleId, { from: g.from, to: g.to, reason: g.reason });
    return id;
  });
}

/** "Back on the road from `backOn`": the spell now ends the day before. Closed days keep what they were closed with. */
export function endGarageSpell(ctx: Ctx, id: number, backOn: string): void {
  requirePerm(ctx, 'setup.manage');
  checkDate(backOn, 'backOn');
  tx(ctx.db, () => {
    const g = get<{ vehicle_id: number; from_date: string; to_date: string }>(
      ctx.db,
      'SELECT vehicle_id, from_date, to_date FROM garage_spells WHERE id = ?',
      id,
    );
    if (!g) throw notFound('We could not find that garage spell.');
    const open = firstOpenDate(ctx.db);
    if (backOn < open)
      throw unprocessable(
        'That would change a closed day. Choose a day from the first open day on.',
        'backOn',
        'past_date',
      );
    if (backOn > g.to_date) throw unprocessable('The vehicle is already back by then.', 'backOn');
    if (backOn <= g.from_date) {
      if (g.from_date < open)
        throw unprocessable(
          'Part of that spell is already closed. Choose a later day.',
          'backOn',
          'past_date',
        );
      run(ctx.db, 'DELETE FROM garage_spells WHERE id = ?', id);
    } else
      run(ctx.db, 'UPDATE garage_spells SET to_date = ? WHERE id = ?', addDays(backOn, -1), id);
    audit(ctx, 'garage.end', 'vehicle', g.vehicle_id, { backOn });
  });
}

/** A breakdown at noon: lower one open day's target, with a reason. It can only lower it. */
export function reduceDay(
  ctx: Ctx,
  r: { vehicleId: number; date: string; reducedKes: number; reason: string },
): number {
  requirePerm(ctx, 'setup.manage');
  checkDate(r.date, 'date');
  if (!Number.isInteger(r.reducedKes) || r.reducedKes < 0)
    throw unprocessable('Enter the reduced target in whole shillings.', 'amount');
  return tx(ctx.db, () => {
    const v = get<{ id: number; plate: string; route: string; off_dow_mask: number }>(
      ctx.db,
      'SELECT id, plate, route, off_dow_mask FROM vehicles WHERE id = ?',
      r.vehicleId,
    );
    if (!v) throw notFound('We could not find that vehicle.');
    if (r.date < firstOpenDate(ctx.db))
      throw unprocessable(
        'That day is already closed. Use a waiver or an adjustment instead.',
        'date',
        'past_date',
      );
    if (r.date > todayOf(ctx))
      throw unprocessable(
        'A breakdown cannot be recorded for a day that has not happened.',
        'date',
      );
    const day = vehicleDay(ctx.db, v, r.date);
    if (day.status !== 'working') throw unprocessable('That day has no target to reduce.', 'date');
    if (r.reducedKes >= day.baseKes)
      throw unprocessable(
        `The reduced target must be below the normal target of KES ${day.baseKes.toLocaleString('en-KE')}.`,
        'amount',
      );
    const id = insert(
      ctx.db,
      'INSERT INTO day_reductions (vehicle_id, date, reduced_kes, reason, created_by, created_at) VALUES (?,?,?,?,?,?)',
      r.vehicleId,
      r.date,
      r.reducedKes,
      r.reason,
      ctx.actor.id,
      ctx.now(),
    );
    audit(ctx, 'day.reduce', 'vehicle', r.vehicleId, {
      date: r.date,
      from: day.baseKes,
      to: r.reducedKes,
      reason: r.reason,
    });
    return id;
  });
}

export interface RuleChange {
  cutoffMin: number;
  carry: { kind: 'full' } | { kind: 'cap'; capKes: number } | { kind: 'forgive' };
  settlementDow: number;
}

/** The carry rule and cut-off apply to the next close. Closed days keep the rule they were closed under. */
export function setRules(ctx: Ctx, c: RuleChange): void {
  requirePerm(ctx, 'setup.manage');
  tx(ctx.db, () => {
    const before = loadRules(ctx.db);
    if (c.settlementDow !== before.settlementDow && get(ctx.db, 'SELECT id FROM weeks LIMIT 1'))
      throw conflict(
        'The settlement weekday cannot change once a week has been settled.',
        'weeks_settled',
      );
    const put = (k: string, v: string) =>
      run(
        ctx.db,
        'INSERT INTO settings (key, value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
        k,
        v,
      );
    put('cutoff_min', String(c.cutoffMin));
    put('carry_rule', c.carry.kind);
    put('carry_cap_kes', String(c.carry.kind === 'cap' ? c.carry.capKes : 0));
    put('settlement_dow', String(c.settlementDow));
    audit(ctx, 'rules.change', 'settings', 'rules', {
      before: { cutoffMin: before.cutoffMin, rule: before.rule, dow: before.settlementDow },
      after: c,
    });
  });
}

export function listAssignments(
  ctx: Ctx,
): {
  id: number;
  crewId: number;
  crewName: string;
  vehicleId: number;
  plate: string;
  role: string;
  shareBp: number;
  startDate: string;
  endDate: string | null;
}[] {
  requirePerm(ctx, 'fleet.view');
  return all(
    ctx.db,
    `SELECT a.id, a.crew_id AS crewId, c.name AS crewName, a.vehicle_id AS vehicleId, v.plate, a.role, a.share_bp AS shareBp, a.start_date AS startDate, a.end_date AS endDate
       FROM assignments a JOIN crews c ON c.id = a.crew_id JOIN vehicles v ON v.id = a.vehicle_id ORDER BY v.plate, a.id`,
  );
}
