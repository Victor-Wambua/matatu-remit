import { can, type Permission } from '../../shared/permissions.ts';
import { forbidden } from '../lib/errors.ts';
import type { Ctx } from './context.ts';

/** The role check every domain action starts with, so a route that forgot its middleware still cannot act. */
export function requirePerm(ctx: Ctx, permission: Permission): void {
  if (!can(ctx.actor.role, permission))
    throw forbidden(`Your role (${ctx.actor.role}) cannot do that.`);
}
