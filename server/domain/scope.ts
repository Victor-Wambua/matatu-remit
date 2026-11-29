import { forbidden, notFound } from '../lib/errors.ts';
import { get } from '../db/core.ts';
import type { Ctx } from './context.ts';

/**
 * A crew member may touch only their own crew record. Everything else is staff only. A crew member asking for
 * another crew gets the same "not found" as a record that does not exist, so ids cannot be probed.
 */
export function assertCrew(ctx: Ctx, crewId: number): void {
  if (ctx.actor.role === 'crew') {
    if (ctx.actor.crewId !== crewId) throw notFound();
    return;
  }
  if (!get(ctx.db, 'SELECT id FROM crews WHERE id = ?', crewId))
    throw notFound('We could not find that crew member.');
}

export function assertVehicle(ctx: Ctx, vehicleId: number): void {
  if (ctx.actor.role === 'crew') throw forbidden();
  if (!get(ctx.db, 'SELECT id FROM vehicles WHERE id = ?', vehicleId))
    throw notFound('We could not find that vehicle.');
}

/** The crew id a request acts for: a crew member is always themselves; staff must name one. */
export function crewFor(ctx: Ctx, named: number | undefined): number {
  if (ctx.actor.role === 'crew') {
    if (ctx.actor.crewId === null) throw forbidden();
    if (named !== undefined && named !== ctx.actor.crewId) throw notFound();
    return ctx.actor.crewId;
  }
  if (named === undefined) throw notFound('Choose a crew member.');
  assertCrew(ctx, named);
  return named;
}
