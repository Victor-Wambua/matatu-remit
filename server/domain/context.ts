import type { Role } from '../../shared/permissions.ts';
import type { Clock } from '../../shared/time.ts';
import type { Db } from '../db/core.ts';

export interface Actor {
  id: number | null;
  name: string;
  role: Role;
  /** The crew member this login belongs to; null for the owner and managers. */
  crewId: number | null;
}

/** Everything a domain function needs. Time and the actor are explicit; nothing reads a global clock. */
export interface Ctx {
  db: Db;
  now: Clock;
  actor: Actor;
  requestId: string;
}

export const SYSTEM_ACTOR: Actor = { id: null, name: 'System', role: 'owner', crewId: null };
