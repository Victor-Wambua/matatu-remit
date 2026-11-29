import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { all, get } from '../server/db/core.ts';
import { closeThrough } from '../server/domain/close.ts';
import { dayPlan, firstOpenDate } from '../server/domain/calendar.ts';
import {
  addGarageSpell,
  addHoliday,
  assignCrew,
  changeTarget,
  createCrew,
  createVehicle,
  endAssignment,
  endGarageSpell,
  listAssignments,
  reduceDay,
  removeHoliday,
  setOffDays,
  setRules,
} from '../server/domain/setup.ts';
import { settleWeek } from '../server/domain/weeks.ts';
import { HttpError } from '../server/lib/errors.ts';
import { closeNext, openFleet } from './helpers.ts';

const code = (c: string) => (e: unknown) => e instanceof HttpError && e.code === c;
const field = (f: string) => (e: unknown) => e instanceof HttpError && e.field === f;
const status = (n: number) => (e: unknown) => e instanceof HttpError && e.status === n;

describe('set up is owner only and every change is audited', () => {
  it('a manager and a crew member cannot change anything', async () => {
    const f = await openFleet();
    const m = f.manager;
    const c = f.crewCtx(f.wanjala);
    for (const who of [m, c]) {
      assert.throws(
        () =>
          createVehicle(who, {
            plate: 'KZA 900Z',
            route: 'x',
            kind: 'van',
            capacity: 3,
            offDays: [],
            targetKes: 1000,
            effectiveFrom: '2026-11-16',
          }),
        status(403),
      );
      assert.throws(
        () => createCrew(who, { name: 'X', phoneMasked: null, phoneHash: null }),
        status(403),
      );
      assert.throws(
        () =>
          changeTarget(who, {
            vehicleId: f.a,
            effectiveFrom: '2026-11-20',
            amountKes: 3500,
            reason: 'No',
          }),
        status(403),
      );
      assert.throws(() => setOffDays(who, f.a, [0]), status(403));
      assert.throws(
        () =>
          assignCrew(who, {
            crewId: f.wanjala,
            vehicleId: f.a,
            role: 'driver',
            shareBp: 10_000,
            startDate: '2026-11-20',
          }),
        status(403),
      );
      assert.throws(() => addHoliday(who, '2026-11-20', 'x'), status(403));
      assert.throws(
        () => setRules(who, { cutoffMin: 1200, carry: { kind: 'full' }, settlementDow: 0 }),
        status(403),
      );
      assert.throws(() => listAssignments(c), status(403));
    }
    assert.equal(
      all(
        f.db,
        `SELECT id FROM audit_log WHERE action IN ('target.change','vehicle.create') AND actor_role != 'owner'`,
      ).length,
      0,
    );
  });

  it('creating a vehicle records the starting target and refuses a duplicate plate', async () => {
    const f = await openFleet();
    const id = createVehicle(f.owner, {
      plate: ' kza  900z ',
      route: 'Test route',
      kind: 'van',
      capacity: 3,
      offDays: [0, 6],
      targetKes: 2500,
      effectiveFrom: '2026-11-16',
    });
    assert.equal(
      get<{ plate: string }>(f.db, 'SELECT plate FROM vehicles WHERE id = ?', id)?.plate,
      'KZA 900Z',
    );
    assert.equal(dayPlan(f.db, '2026-11-16').find((v) => v.vehicleId === id)?.baseKes, 2500);
    assert.throws(
      () =>
        createVehicle(f.owner, {
          plate: 'KZA 900Z',
          route: 'x',
          kind: 'van',
          capacity: 3,
          offDays: [],
          targetKes: 1000,
          effectiveFrom: '2026-11-16',
        }),
      code('duplicate_plate'),
    );
  });

  it('a target must be a positive whole amount from a real date', async () => {
    const f = await openFleet();
    const t = (over: object) => () =>
      changeTarget(f.owner, {
        vehicleId: f.a,
        effectiveFrom: '2026-11-20',
        amountKes: 3500,
        reason: 'Fares',
        ...over,
      });
    assert.throws(t({ amountKes: 0 }), field('amount'));
    assert.throws(t({ amountKes: 10.5 }), field('amount'));
    assert.throws(t({ effectiveFrom: '2026-13-01' }), field('effectiveFrom'));
    assert.throws(t({ vehicleId: 999 }), status(404));
    assert.doesNotThrow(t({}));
  });
});

describe('assignments: shares, shifts and who can owe a target', () => {
  it('shares on one vehicle cannot add up to more than 100 %, and a crew member owes on one vehicle at a time', async () => {
    const f = await openFleet();
    const extra = createCrew(f.owner, { name: 'Extra', phoneMasked: null, phoneHash: null });
    assert.throws(
      () =>
        assignCrew(f.owner, {
          crewId: extra,
          vehicleId: f.b,
          role: 'driver',
          shareBp: 1000,
          startDate: '2026-11-17',
        }),
      code('share_over'),
    );
    assert.throws(
      () =>
        assignCrew(f.owner, {
          crewId: f.wanjala,
          vehicleId: f.b,
          role: 'driver',
          shareBp: 100,
          startDate: '2026-11-17',
        }),
      code('crew_busy'),
    );
    assert.throws(
      () =>
        assignCrew(f.owner, {
          crewId: extra,
          vehicleId: f.a,
          role: 'conductor',
          shareBp: 500,
          startDate: '2026-11-17',
        }),
      field('shareBp'),
    );
    assert.throws(
      () =>
        assignCrew(f.owner, {
          crewId: extra,
          vehicleId: f.a,
          role: 'driver',
          shareBp: 0,
          startDate: '2026-11-17',
        }),
      field('shareBp'),
    );
    assert.throws(
      () =>
        assignCrew(f.owner, {
          crewId: 999,
          vehicleId: f.a,
          role: 'driver',
          shareBp: 100,
          startDate: '2026-11-17',
        }),
      status(404),
    );
    assert.throws(
      () =>
        assignCrew(f.owner, {
          crewId: extra,
          vehicleId: 999,
          role: 'driver',
          shareBp: 100,
          startDate: '2026-11-17',
        }),
      status(404),
    );
    assert.doesNotThrow(() =>
      assignCrew(f.owner, {
        crewId: extra,
        vehicleId: f.a,
        role: 'conductor',
        shareBp: 0,
        startDate: '2026-11-17',
      }),
    );
  });

  it('cannot start or end an assignment on a closed day', async () => {
    const f = await openFleet();
    closeNext(f);
    const extra = createCrew(f.owner, { name: 'Extra', phoneMasked: null, phoneHash: null });
    assert.throws(
      () =>
        assignCrew(f.owner, {
          crewId: extra,
          vehicleId: f.a,
          role: 'conductor',
          shareBp: 0,
          startDate: '2026-11-16',
        }),
      code('past_date'),
    );
    const a = get<{ id: number }>(f.db, 'SELECT id FROM assignments WHERE crew_id = ?', f.wanjala)
      ?.id as number;
    assert.throws(() => endAssignment(f.owner, a, '2026-11-10'), code('past_date'));
    assert.throws(() => endAssignment(f.owner, 999, '2026-11-20'), status(404));
    endAssignment(f.owner, a, '2026-11-17');
    assert.equal(
      get<{ end_date: string }>(f.db, 'SELECT end_date FROM assignments WHERE id = ?', a)?.end_date,
      '2026-11-17',
    );
    assert.equal(listAssignments(f.owner).length, 4);
  });

  it('a share left unassigned is not counted and is shown on the close', async () => {
    const f = await openFleet();
    const a = get<{ id: number }>(f.db, 'SELECT id FROM assignments WHERE crew_id = ?', f.barasa)
      ?.id as number;
    endAssignment(f.owner, a, '2026-11-16');
    f.clock.set('2026-11-17', 21);
    closeThrough(f.owner, '2026-11-17');
    const v = get<{ unassigned_kes: number }>(
      f.db,
      `SELECT unassigned_kes FROM close_vehicles WHERE vehicle_id = ? AND date = '2026-11-17'`,
      f.b,
    );
    assert.equal(v?.unassigned_kes, 800);
  });
});

describe('calendar, garage and breakdown rules', () => {
  it('holidays: no duplicates, removable while open, never on a closed day', async () => {
    const f = await openFleet();
    addHoliday(f.owner, '2026-11-18', 'Example holiday');
    assert.throws(() => addHoliday(f.owner, '2026-11-18', 'Again'), code('duplicate_holiday'));
    assert.throws(() => addHoliday(f.owner, '2026-02-30', 'Bad'), field('date'));
    removeHoliday(f.owner, '2026-11-18');
    assert.throws(() => removeHoliday(f.owner, '2026-11-18'), status(404));
    closeNext(f);
    assert.throws(() => removeHoliday(f.owner, '2026-11-16'), code('past_date'));
  });

  it('garage spells: validated, ended early, or removed when they have not started', async () => {
    const f = await openFleet();
    const g = (over: object) => () =>
      addGarageSpell(f.owner, {
        vehicleId: f.a,
        from: '2026-11-18',
        to: '2026-11-20',
        reason: 'Gearbox',
        ...over,
      });
    assert.throws(g({ to: '2026-11-17' }), field('to'));
    assert.throws(g({ to: '2027-12-31' }), field('to'));
    assert.throws(g({ vehicleId: 999 }), status(404));
    const id = g({})() as number;
    assert.throws(() => endGarageSpell(f.owner, id, '2026-11-25'), field('backOn'));
    endGarageSpell(f.owner, id, '2026-11-19');
    assert.equal(
      get<{ to_date: string }>(f.db, 'SELECT to_date FROM garage_spells WHERE id = ?', id)?.to_date,
      '2026-11-18',
    );
    endGarageSpell(f.owner, id, '2026-11-18');
    assert.equal(all(f.db, 'SELECT id FROM garage_spells').length, 0);
    assert.throws(() => endGarageSpell(f.owner, 999, '2026-11-20'), status(404));
  });

  it('a spell that has started cannot be removed whole, and closed days are not touched', async () => {
    const f = await openFleet();
    const id = addGarageSpell(f.owner, {
      vehicleId: f.a,
      from: '2026-11-16',
      to: '2026-11-19',
      reason: 'Engine',
    });
    closeNext(f);
    assert.throws(() => endGarageSpell(f.owner, id, '2026-11-16'), code('past_date'));
    assert.doesNotThrow(
      () => endGarageSpell(f.owner, id, '2026-11-18'),
      'ending later than the first open day is allowed',
    );
    assert.equal(
      get<{ target_kes: number }>(
        f.db,
        `SELECT target_kes FROM close_lines WHERE crew_id = ? AND date = '2026-11-16'`,
        f.wanjala,
      )?.target_kes,
      0,
    );
  });

  it('a breakdown reduction needs a working day with a target, a lower amount and a past or present date', async () => {
    const f = await openFleet();
    f.clock.set('2026-11-17', 13);
    const r = (over: object) => () =>
      reduceDay(f.owner, {
        vehicleId: f.a,
        date: '2026-11-17',
        reducedKes: 1200,
        reason: 'Broke down',
        ...over,
      });
    assert.throws(r({ date: '2026-11-18' }), field('date'));
    assert.throws(r({ reducedKes: 3000 }), field('amount'));
    assert.throws(r({ reducedKes: -1 }), field('amount'));
    assert.throws(r({ vehicleId: 999 }), status(404));
    assert.throws(r({ date: '2026-11-15' }), code('past_date'));
    assert.doesNotThrow(r({}));
    assert.equal(dayPlan(f.db, '2026-11-17').find((v) => v.vehicleId === f.a)?.effectiveKes, 1200);
    setOffDays(f.owner, f.a, [0, 2]);
    assert.throws(r({ reducedKes: 100 }), field('date'));
    assert.throws(() => setOffDays(f.owner, 999, []), status(404));
  });
});

describe('rules', () => {
  it('can be changed until a week is settled, then the settlement weekday is fixed', async () => {
    const f = await openFleet();
    setRules(f.owner, { cutoffMin: 1140, carry: { kind: 'cap', capKes: 600 }, settlementDow: 5 });
    setRules(f.owner, { cutoffMin: 1200, carry: { kind: 'full' }, settlementDow: 0 });
    for (let i = 0; i < 7; i += 1) closeNext(f);
    await settleWeek(f.owner, '2026-11-22');
    assert.throws(
      () => setRules(f.owner, { cutoffMin: 1200, carry: { kind: 'full' }, settlementDow: 3 }),
      code('weeks_settled'),
    );
    assert.doesNotThrow(() =>
      setRules(f.owner, { cutoffMin: 1260, carry: { kind: 'forgive' }, settlementDow: 0 }),
    );
    assert.equal(firstOpenDate(f.db), '2026-11-23');
  });
});
