import './guard.ts';
import type { SqlJsStatic } from 'sql.js';
import { openNodeDb } from '../server/db/nodeSqlite.ts';
import { openSqlJsDb } from '../server/db/sqljs.ts';
import type { Db } from '../server/db/core.ts';
import { insert } from '../server/db/core.ts';
import { firstOpenDate } from '../server/domain/calendar.ts';
import { closeDay } from '../server/domain/close.ts';
import type { Actor, Ctx } from '../server/domain/context.ts';
import { recordRemittance } from '../server/domain/remit.ts';
import { assignCrew, createCrew, createVehicle } from '../server/domain/setup.ts';
import { initBooks } from '../server/seed/base.ts';
import { startOfNairobiDay } from '../shared/time.ts';

let sqlJsModule: Promise<SqlJsStatic> | undefined;

/** A fresh, migrated database. `REMIT_TEST_DB=sqljs` runs the same tests on the browser's SQLite build. */
export async function openTestDb(): Promise<Db> {
  if (process.env.REMIT_TEST_DB === 'sqljs') {
    const { default: initSqlJs } = await import('sql.js');
    sqlJsModule ??= initSqlJs();
    return openSqlJsDb(await sqlJsModule);
  }
  return openNodeDb(':memory:');
}

export const OWNER: Actor = { id: 1, name: 'Test Owner', role: 'owner', crewId: null };
export const MANAGER: Actor = { id: 2, name: 'Test Manager', role: 'manager', crewId: null };
export const crewActor = (crewId: number, id = 100 + crewId): Actor => ({
  id,
  name: `Crew ${crewId}`,
  role: 'crew',
  crewId,
});

/** A mutable clock set to a chosen Nairobi time on a fixed day, so no test depends on the date it runs. */
export function fixedClock(date = '2026-11-16', hour = 9) {
  let t = startOfNairobiDay(date) + hour * 3600 * 1000;
  return {
    now: () => t,
    set: (d: string, h = 9) => {
      t = startOfNairobiDay(d) + h * 3600 * 1000;
    },
    advance: (ms: number) => {
      t += ms;
    },
  };
}

export type Clock = ReturnType<typeof fixedClock>;

export function ctxFor(db: Db, clock: Clock, actor: Actor = OWNER): Ctx {
  return { db, now: clock.now, actor, requestId: 'test' };
}

export interface Fleet {
  db: Db;
  clock: Clock;
  owner: Ctx;
  manager: Ctx;
  as: (actor: Actor) => Ctx;
  crewCtx: (crewId: number) => Ctx;
  /** Vehicle A: KZA 101A, KES 3,000, Sunday off. */
  a: number;
  /** Vehicle B: KZA 102B, KES 2,000, Sunday off, two drivers on a 60/40 shift split. */
  b: number;
  /** Driver on A, all of it. */
  wanjala: number;
  /** Conductor on A, owes nothing. */
  chebet: number;
  /** Day driver on B (60 %). */
  akinyi: number;
  /** Night driver on B (40 %). */
  barasa: number;
}

/** Books start on Monday 2026-11-16. Two vehicles, four crew members, targets from the first day. */
export async function openFleet(opts: { booksStart?: string } = {}): Promise<Fleet> {
  const db = await openTestDb();
  const booksStart = opts.booksStart ?? '2026-11-16';
  const clock = fixedClock(booksStart);
  initBooks(db, { now: clock.now(), booksStart, ownerName: 'Test Owner Ltd' });
  insert(
    db,
    `INSERT INTO users (username, name, role, pin_hash, created_at) VALUES ('owner','Test Owner','owner','x',0)`,
  );
  const owner = ctxFor(db, clock, OWNER);
  const veh = (plate: string, route: string, target: number) =>
    createVehicle(owner, {
      plate,
      route,
      kind: 'matatu',
      capacity: 14,
      offDays: [0],
      targetKes: target,
      effectiveFrom: booksStart,
    });
  const a = veh('KZA 101A', 'Route A', 3000);
  const b = veh('KZA 102B', 'Route B', 2000);
  const crew = (name: string) => createCrew(owner, { name, phoneMasked: null, phoneHash: null });
  const wanjala = crew('Wanjala');
  const chebet = crew('Chebet');
  const akinyi = crew('Akinyi');
  const barasa = crew('Barasa');
  assignCrew(owner, {
    crewId: wanjala,
    vehicleId: a,
    role: 'driver',
    shareBp: 10_000,
    startDate: booksStart,
  });
  assignCrew(owner, {
    crewId: chebet,
    vehicleId: a,
    role: 'conductor',
    shareBp: 0,
    startDate: booksStart,
  });
  assignCrew(owner, {
    crewId: akinyi,
    vehicleId: b,
    role: 'driver',
    shareBp: 6000,
    startDate: booksStart,
  });
  assignCrew(owner, {
    crewId: barasa,
    vehicleId: b,
    role: 'driver',
    shareBp: 4000,
    startDate: booksStart,
  });
  const as = (actor: Actor) => ctxFor(db, clock, actor);
  return {
    db,
    clock,
    owner,
    manager: as(MANAGER),
    as,
    crewCtx: (id) => as(crewActor(id)),
    a,
    b,
    wanjala,
    chebet,
    akinyi,
    barasa,
  };
}

let seq = 0;
/** Record a cash remittance (staff action) with a unique reference. */
export function pay(f: Fleet, crewId: number, amountKes: number, ref = `cash:t${(seq += 1)}`) {
  return recordRemittance(f.manager, {
    crewId,
    amountKes,
    method: 'cash',
    sourceRef: ref,
    receivedAt: f.clock.now(),
  });
}

/** The oldest open day. */
export const openDay = (f: Fleet): string => firstOpenDate(f.db);

/** Move the clock to 21:00 Nairobi on the oldest open day (after the cut-off) and close it as the owner. */
export function closeNext(f: Fleet) {
  f.clock.set(openDay(f), 21);
  return closeDay(f.owner);
}
