import { notFound } from '../lib/errors.ts';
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
