/**
 * The demo's invented fleet, built by replaying three weeks of working days through the real domain code with a
 * movable clock, so every number on screen was produced by the same functions the live screens call. Nothing here is
 * real: names, plates, routes' crews, phone masks and amounts are made up. The result depends only on `now`.
 */
import { createCrewMember } from '../auth.ts';
import type { Config } from '../config.ts';
import { all, insert, run } from '../db/core.ts';
import type { Db } from '../db/core.ts';
import { crewPosition, crewTargetOn } from '../domain/calendar.ts';
import { closeDay } from '../domain/close.ts';
import type { Actor, Ctx } from '../domain/context.ts';
import { decideDeduction, submitDeduction, type DeductionKind } from '../domain/deductions.ts';
import { createWaiver, raiseDispute, resolveDispute } from '../domain/disputes.ts';
import { recordRemittance } from '../domain/remit.ts';
import {
  addGarageSpell,
  addHoliday,
  assignCrew,
  changeTarget,
  createVehicle,
  reduceDay,
  setRules,
} from '../domain/setup.ts';
import { settleWeek } from '../domain/weeks.ts';
import { weekdayOf } from '../../shared/targets.ts';
import { addDays, daysBetween, nairobiDate, startOfNairobiDay } from '../../shared/time.ts';
import { weekEndOf } from '../../shared/weeks.ts';
import { initBooks } from './base.ts';

/** Shown on the sign-in page. Every account in the demo is invented. */
export const DEMO_PIN = '135790';

const OWNER: Actor = { id: 1, name: 'Njeri Kamau', role: 'owner', crewId: null };
const MANAGER: Actor = { id: 2, name: 'Kevin Mutiso', role: 'manager', crewId: null };

/** A small deterministic generator, so the same `now` always produces the same history. */
function mulberry32(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface SeedOptions {
  now: number;
  config: Config;
  pinHash: string;
  /** Let the page breathe between days of history. */
  yieldToMain?: () => Promise<void>;
}

export interface SeedResult {
  booksStart: string;
  today: string;
}

const MASKS = [
  '2547****214',
  '2547****385',
  '2547****507',
  '2547****642',
  '2547****718',
  '2547****893',
];

export async function seedDemo(db: Db, o: SeedOptions): Promise<SeedResult> {
  const today = nairobiDate(o.now);
  // History starts on the Monday on or before three weeks ago, so every settlement week in it is a whole week.
  const raw = addDays(today, -21);
  const booksStart = addDays(raw, -((weekdayOf(raw) + 6) % 7));
  const historyDays = daysBetween(booksStart, today);
  let t = startOfNairobiDay(booksStart) + 8 * 3_600_000;
  const at = (date: string, hour: number, minute = 0): void => {
    t = startOfNairobiDay(date) + hour * 3_600_000 + minute * 60_000;
  };
  const ctxAs = (actor: Actor): Ctx => ({ db, now: () => t, actor, requestId: 'seed' });
  const owner = ctxAs(OWNER);
  const manager = ctxAs(MANAGER);
  const as = (crewId: number): Ctx =>
    ctxAs({ id: 100 + crewId, name: 'Crew', role: 'crew', crewId });
  const rand = mulberry32(Number(booksStart.replaceAll('-', '')));

  initBooks(db, { now: t, booksStart, ownerName: "Njeri Kamau's fleet (demo)" });
  for (const u of [
    { id: 1, username: 'owner', name: OWNER.name, role: 'owner' },
    { id: 2, username: 'manager', name: MANAGER.name, role: 'manager' },
  ])
    insert(
      db,
      'INSERT INTO users (id, username, name, role, pin_hash, created_at) VALUES (?,?,?,?,?,?)',
      u.id,
      u.username,
      u.name,
      u.role,
      o.pinHash,
      t,
    );
  setRules(owner, { cutoffMin: 20 * 60, carry: { kind: 'full' }, settlementDow: 0 });

  // ---- vehicles and crews ------------------------------------------------------------------------
  const vehicle = (
    plate: string,
    route: string,
    kind: 'matatu' | 'bus' | 'van',
    capacity: number,
    target: number,
    offDays: number[],
  ) =>
    createVehicle(owner, {
      plate,
      route,
      kind,
      capacity,
      offDays,
      targetKes: target,
      effectiveFrom: booksStart,
    });
  const v101 = vehicle('KZA 101A', 'Kawangware to CBD (46)', 'matatu', 14, 3000, [0]);
  const v102 = vehicle('KZA 102B', 'Ngong Road to CBD (23)', 'matatu', 14, 3200, [0]);
  const v103 = vehicle('KZA 103C', 'Rongai to CBD (126)', 'bus', 33, 5500, [0]);
  const v104 = vehicle('KZA 104D', 'Githurai to CBD (45)', 'matatu', 14, 2800, []);
  const v105 = vehicle('KZA 105E', 'Industrial Area deliveries', 'van', 3, 3500, [0, 6]);

  const crew = async (name: string, username: string): Promise<number> =>
    createCrewMember(owner, o.config, {
      name,
      phoneMasked: null,
      phoneHash: null,
      username,
      pin: DEMO_PIN,
      pinHash: o.pinHash,
    });
  const peter = await crew('Peter Mwangi', 'peter');
  const grace = await crew('Grace Wanjiru', 'grace');
  const hassan = await crew('Hassan Omondi', 'hassan');
  const samuel = await crew('Samuel Kiptoo', 'samuel');
  const david = await crew('David Njoroge', 'david');
  const moses = await crew('Moses Otieno', 'moses');
  const esther = await crew('Esther Atieno', 'esther');
  const faith = await crew('Faith Chebet', 'faith');
  const joyce = await crew('Joyce Mutua', 'joyce');
  const drive = (crewId: number, vehicleId: number, shareBp: number) =>
    assignCrew(owner, { crewId, vehicleId, role: 'driver', shareBp, startDate: booksStart });
  const conduct = (crewId: number, vehicleId: number) =>
    assignCrew(owner, { crewId, vehicleId, role: 'conductor', shareBp: 0, startDate: booksStart });
  drive(peter, v101, 10_000);
  conduct(esther, v101);
  drive(grace, v102, 6000);
  drive(hassan, v102, 4000);
  conduct(faith, v102);
  drive(samuel, v103, 10_000);
  conduct(joyce, v103);
  drive(david, v104, 10_000);
  drive(moses, v105, 10_000);

  // How reliably each driver remits: the chance of paying the full share, and the fraction paid otherwise.
  const habits = new Map<number, { full: number; otherwise: [number, number] }>([
    [peter, { full: 0.92, otherwise: [0.6, 0.9] }],
    [grace, { full: 0.9, otherwise: [0.7, 0.95] }],
    [hassan, { full: 0.88, otherwise: [0.7, 0.95] }],
    [samuel, { full: 0.78, otherwise: [0.55, 0.85] }],
    [david, { full: 0.3, otherwise: [0.6, 0.9] }],
    [moses, { full: 1, otherwise: [1, 1] }],
  ]);
  let n = 0;
  const pay = (ctx: Ctx, crewId: number, amountKes: number, method: 'mpesa_prompt' | 'cash') => {
    if (amountKes < 1) return;
    n += 1;
    recordRemittance(ctx, {
      crewId,
      amountKes,
      method,
      sourceRef: `seed:${n}`,
      receivedAt: t,
      payerMasked: method === 'cash' ? null : (MASKS[n % MASKS.length] ?? null),
      note: method === 'cash' ? 'Cash handed over (demo)' : 'Demo data',
    });
  };
  const share = (date: string, crewId: number): number => {
    const target = crewTargetOn(db, crewId, date);
    const h = habits.get(crewId);
    if (target === 0 || !h) return 0;
    if (rand() < h.full) return target;
    const f = h.otherwise[0] + rand() * (h.otherwise[1] - h.otherwise[0]);
    return Math.max(50, Math.round((target * f) / 50) * 50);
  };

  const day = (i: number): string => addDays(booksStart, i);
  let query = 0;
  const deduct = (
    crewId: number,
    forDate: string,
    kind: DeductionKind,
    amountKes: number,
    reason: string,
    slipNo: string,
  ) => submitDeduction(as(crewId), { forDate, kind, amountKes, reason, slipNo });

  // ---- three weeks of working days -------------------------------------------------------------
  for (let i = 0; i < historyDays; i += 1) {
    const d = day(i);
    at(d, 8);
    if (i === 3)
      changeTarget(owner, {
        vehicleId: v101,
        effectiveFrom: day(8),
        amountKes: 3200,
        reason: 'Fares went up on this route',
      });
    if (i === 4) addHoliday(owner, day(10), 'Public holiday (example)');
    if (i === 6)
      addGarageSpell(owner, {
        vehicleId: v103,
        from: day(7),
        to: day(9),
        reason: 'Gearbox repair',
      });
    if (i === 11) {
      at(d, 13);
      reduceDay(owner, {
        vehicleId: v104,
        date: d,
        reducedKes: 1400,
        reason: 'Broke down at noon on Thika Road',
      });
    }

    at(d, 15);
    if (i === 2) {
      const id = deduct(peter, d, 'fuel', 1500, 'Diesel on Ngong Road, tank was empty', 'S-1042');
      at(d, 17);
      decideDeduction(manager, id, 'approve', 'Slip checked');
    }
    if (i === 5) {
      const id = deduct(samuel, d, 'repair', 2400, 'Puncture and a new tyre at Rongai', 'R-208');
      at(d, 17);
      decideDeduction(owner, id, 'approve', 'Receipt seen');
    }
    if (i === 8) {
      const id = deduct(david, d, 'parking', 300, 'CBD parking, no slip given', '');
      at(d, 17);
      decideDeduction(manager, id, 'reject', 'No slip attached. Bring one next time.');
    }
    if (i === 12) {
      const id = deduct(grace, d, 'fuel', 1800, 'Diesel, day shift', 'S-3377');
      at(d, 17);
      decideDeduction(manager, id, 'approve', 'Slip checked');
    }
    if (i === 16)
      deduct(hassan, day(15), 'repair', 2000, 'Brake pads, bought on the night shift', 'R-77');
    if (i === 18) {
      at(d, 10);
      const pending = all<{ id: number }>(db, `SELECT id FROM deductions WHERE status = 'pending'`);
      for (const p of pending) decideDeduction(manager, p.id, 'approve', 'Slip found, counted now');
    }

    at(d, 19);
    for (const [crewId] of habits) {
      const amount = share(d, crewId);
      if (amount === 0) continue;
      if (crewId === samuel && i % 5 === 3) pay(manager, crewId, amount, 'cash');
      else if (amount >= 2000 && rand() < 0.3) {
        const first = Math.round((amount * 0.5) / 50) * 50;
        at(d, 13);
        pay(as(crewId), crewId, first, 'mpesa_prompt');
        at(d, 19);
        pay(as(crewId), crewId, amount - first, 'mpesa_prompt');
      } else pay(as(crewId), crewId, amount, 'mpesa_prompt');
    }
    if (i === 8 || i === 15) {
      at(d, 18);
      pay(manager, david, 3000, 'cash');
    }

    if (i === 10) {
      at(d, 12);
      query = raiseDispute(
        as(peter),
        day(8),
        'I handed KES 500 in cash to the owner at the stage on the 8th. It is not on my day.',
      );
    }
    if (i === 11) {
      at(d, 9);
      resolveDispute(owner, query, -500, 'Cash confirmed with the owner. KES 500 credited.');
    }
    if (i === 15) {
      at(d, 18, 30);
      const owed = crewPosition(db, david, d).owedKes;
      if (owed >= 100)
        createWaiver(owner, {
          crewId: david,
          amountKes: Math.min(400, owed),
          reason: 'Goodwill after the puncture on Kenyatta Road',
        });
    }

    at(d, 21);
    closeDay(owner);
    if (o.yieldToMain && i % 3 === 2) await o.yieldToMain();
  }

  // ---- settle the older complete weeks, leave the latest complete one ready --------------------------
  const lastClosed = addDays(today, -1);
  const ends: string[] = [];
  for (let e = weekEndOf(booksStart, 0); e <= lastClosed; e = addDays(e, 7)) ends.push(e);
  for (const e of ends.slice(0, -1)) {
    at(addDays(e, 1), 9);
    await settleWeek(manager, e);
  }

  // ---- today, in real time: part-paid, one cost waiting for a decision, one query waiting --------------
  t = o.now;
  for (const [crewId, f] of [
    [grace, 1],
    [peter, 0.4],
    [moses, 1],
    [hassan, 0.5],
  ] as const) {
    const target = crewTargetOn(db, crewId, today);
    if (target > 0)
      pay(as(crewId), crewId, Math.max(50, Math.round((target * f) / 50) * 50), 'mpesa_prompt');
  }
  deduct(
    samuel,
    today,
    'fine',
    1000,
    'Traffic fine at Haile Selassie Avenue, paid on the spot',
    'F-5521',
  );
  raiseDispute(
    as(hassan),
    day(historyDays - 2),
    'My night-shift share looks too high for that day. Please check.',
  );
  run(db, `INSERT INTO settings (key, value) VALUES ('seeded_on', ?)`, today);
  return { booksStart, today };
}
