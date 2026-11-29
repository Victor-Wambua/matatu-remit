import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  crewHome,
  dashboard,
  dayDetail,
  daysView,
  auditLog,
  reminderText,
  setupView,
} from '../server/domain/reports.ts';
import { loadRules } from '../server/domain/calendar.ts';
import { createWaiver } from '../server/domain/disputes.ts';
import { decideDeduction, submitDeduction } from '../server/domain/deductions.ts';
import { addGarageSpell, addHoliday, reduceDay } from '../server/domain/setup.ts';
import { HttpError } from '../server/lib/errors.ts';
import { closeNext, openFleet, pay } from './helpers.ts';

const status = (n: number) => (e: unknown) => e instanceof HttpError && e.status === n;

describe('the owner dashboard', () => {
  it('shows today per vehicle and per shift crew, the shortfall in numbers and a drafted reminder', async () => {
    const f = await openFleet();
    pay(f, f.wanjala, 1000);
    pay(f, f.akinyi, 1200);
    const d = dashboard(f.manager);
    assert.equal(d.today, '2026-11-16');
    const a = d.vehicles.find((v) => v.plate === 'KZA 101A');
    assert.equal(a?.expectedKes, 3000);
    assert.equal(a?.remittedKes, 1000);
    assert.equal(a?.shortfallKes, 2000);
    const b = d.vehicles.find((v) => v.plate === 'KZA 102B');
    assert.deepEqual(
      b?.crews.map((c) => [c.shareBp, c.expectedKes, c.shortfallKes]),
      [
        [6000, 1200, 0],
        [4000, 800, 800],
      ],
    );
    assert.equal(d.totals.shortfallKes, 2000 + 800);
    const first = d.missing[0];
    assert.equal(first?.name, 'Barasa', 'nobody has paid anything yet from Barasa, so he is first');
    assert.match(
      first?.reminder ?? '',
      /^Hello Barasa, KES 800 is still due for KZA 102B today\. Please remit by M-Pesa by 20:00\./,
    );
    assert.equal(d.pastCutoff, false);
    assert.equal(d.daysBehind, 0);
  });

  it('after the cut-off it reports it; a day behind is counted; off days and garage days show their reason', async () => {
    const f = await openFleet();
    addHoliday(f.owner, '2026-11-18', 'Example holiday');
    addGarageSpell(f.owner, {
      vehicleId: f.a,
      from: '2026-11-17',
      to: '2026-11-17',
      reason: 'Gearbox',
    });
    f.clock.set('2026-11-17', 21);
    const d = dashboard(f.owner);
    assert.equal(d.pastCutoff, true);
    assert.equal(d.daysBehind, 1);
    assert.equal(d.vehicles.find((v) => v.plate === 'KZA 101A')?.note, 'In the garage: no target');
    f.clock.set('2026-11-18', 12);
    assert.equal(dashboard(f.owner).vehicles[0]?.note, 'Public holiday: no target');
    f.clock.set('2026-11-19', 13);
    reduceDay(f.owner, {
      vehicleId: f.a,
      date: '2026-11-19',
      reducedKes: 1000,
      reason: 'Broke down at noon',
    });
    assert.match(
      dashboard(f.owner).vehicles.find((v) => v.plate === 'KZA 101A')?.note ?? '',
      /Reduced: Broke down at noon/,
    );
  });

  it('ranks vehicles by collection, lists crew with repeated shortfalls and the share of costs', async () => {
    const f = await openFleet();
    for (let i = 0; i < 5; i += 1) {
      pay(f, f.wanjala, 3000);
      pay(f, f.akinyi, 600);
      pay(f, f.barasa, 800);
      closeNext(f);
    }
    f.clock.set('2026-11-21', 12);
    const id = submitDeduction(f.crewCtx(f.wanjala), {
      forDate: '2026-11-21',
      kind: 'fuel',
      amountKes: 500,
      reason: 'Fuel for the run',
      slipNo: '',
    });
    decideDeduction(f.owner, id, 'approve', '');
    f.clock.set('2026-11-22', 12);
    const d = dashboard(f.owner);
    assert.equal(d.ranking[0]?.plate, 'KZA 101A');
    assert.equal(d.ranking.at(-1)?.plate, 'KZA 102B');
    assert.deepEqual(
      d.repeatShortfalls.map((r) => r.name),
      ['Akinyi'],
    );
    assert.equal(d.counts.pendingDeductions, 0);
    assert.ok(d.trend.length === 14);
    assert.ok(d.month.expectedKes > 0 && d.weekToDate.expectedKes > 0);
  });

  it('reminder text starts with the first name and names the cut-off', async () => {
    const f = await openFleet();
    assert.equal(
      reminderText('Grace Wanjiru Njeri', 'KZA 101A', 1250, {
        ...loadRules(f.db),
        cutoffMin: 19 * 60 + 5,
      }),
      'Hello Grace, KES 1,250 is still due for KZA 101A today. Please remit by M-Pesa by 19:05. Thank you.',
    );
  });

  it('is staff only', async () => {
    const f = await openFleet();
    assert.throws(() => dashboard(f.crewCtx(f.wanjala)), status(403));
    assert.throws(() => daysView(f.crewCtx(f.wanjala)), status(403));
    assert.throws(() => setupView(f.crewCtx(f.wanjala)), status(403));
    assert.throws(() => auditLog(f.crewCtx(f.wanjala)), status(403));
    assert.throws(() => dayDetail(f.crewCtx(f.wanjala), '2026-11-16'), status(403));
  });
});

describe('a crew member’s home', () => {
  it('shows what is owed now, the vehicle, the shift mates and the rule in words', async () => {
    const f = await openFleet();
    pay(f, f.akinyi, 500);
    const h = crewHome(f.crewCtx(f.akinyi));
    assert.equal(h.vehicle?.plate, 'KZA 102B');
    assert.equal(h.vehicle?.role, 'driver');
    assert.deepEqual(h.vehicle?.mates, ['Barasa']);
    assert.equal(h.position.todayTargetKes, 1200);
    assert.equal(h.position.owedKes, 700);
    assert.match(h.rule, /carried forward in full/);
    assert.equal(h.remittances.length, 1);
  });

  it('a conductor sees the vehicle and owes nothing; staff can open any crew member read-only; a crew member cannot open another', async () => {
    const f = await openFleet();
    const c = crewHome(f.crewCtx(f.chebet));
    assert.equal(c.vehicle?.role, 'conductor');
    assert.equal(c.position.owedKes, 0);
    assert.equal(crewHome(f.manager, f.wanjala).crew.name, 'Wanjala');
    assert.throws(() => crewHome(f.manager), status(404));
    // a crew member who names someone else still gets only their own home
    assert.equal(crewHome(f.crewCtx(f.akinyi), f.wanjala).crew.name, 'Akinyi');
  });

  it('a crew member with no vehicle gets an empty home, not an error', async () => {
    const f = await openFleet();
    const { createCrew } = await import('../server/domain/setup.ts');
    const id = createCrew(f.owner, { name: 'No Vehicle', phoneMasked: null, phoneHash: null });
    const h = crewHome(f.manager, id);
    assert.equal(h.vehicle, null);
    assert.equal(h.position.owedKes, 0);
  });

  it('shows the history of closed days with the kind of day', async () => {
    const f = await openFleet();
    addGarageSpell(f.owner, {
      vehicleId: f.a,
      from: '2026-11-16',
      to: '2026-11-16',
      reason: 'Gearbox',
    });
    closeNext(f);
    const h = crewHome(f.crewCtx(f.wanjala));
    assert.equal(h.history[0]?.vehicleStatus, 'garage');
    assert.equal(h.history[0]?.targetKes, 0);
  });
});

describe('days, the day detail, set up and audit views', () => {
  it('the days view previews what closing records and notes unusual vehicle days; a closed day opens in detail', async () => {
    const f = await openFleet();
    addGarageSpell(f.owner, {
      vehicleId: f.a,
      from: '2026-11-16',
      to: '2026-11-16',
      reason: 'Gearbox',
    });
    pay(f, f.akinyi, 1200);
    const v = daysView(f.owner);
    assert.equal(v.preview?.date, '2026-11-16');
    assert.equal(v.preview?.early, true);
    assert.ok(v.preview?.vehicleNotes.some((n) => /garage/.test(n.note)));
    assert.equal(v.preview?.lines.find((l) => l.name === 'Akinyi')?.carriedKes, 0);
    closeNext(f);
    const after = daysView(f.owner);
    assert.equal(after.preview, null);
    assert.equal(after.closed[0]?.date, '2026-11-16');
    const d = dayDetail(f.owner, '2026-11-16');
    assert.equal(d.lines.length, 3);
    assert.equal(d.vehicles.find((x) => x.plate === 'KZA 101A')?.status, 'garage');
    assert.throws(() => dayDetail(f.owner, '2026-12-01'), status(404));
  });

  it('the set up view lists targets, assignments, garage dates, holidays and the unassigned share', async () => {
    const f = await openFleet();
    addHoliday(f.owner, '2026-11-20', 'Example holiday');
    addGarageSpell(f.owner, {
      vehicleId: f.a,
      from: '2026-11-18',
      to: '2026-11-19',
      reason: 'Gearbox',
    });
    const v = setupView(f.owner);
    assert.equal(v.vehicles.length, 2);
    assert.equal(v.vehicles[0]?.targets[0]?.amountKes, 3000);
    assert.equal(v.vehicles[0]?.garage.length, 1);
    assert.deepEqual(
      v.holidays.map((h) => ({ ...h })),
      [{ date: '2026-11-20', label: 'Example holiday' }],
    );
    assert.equal(v.vehicles[1]?.unassignedBp, 0);
    assert.equal(v.crews.find((c) => c.name === 'Wanjala')?.plate, 'KZA 101A');
    assert.equal(v.earliestChange, '2026-11-16');
  });

  it('the audit log lists newest first, pages by id and filters by action', async () => {
    const f = await openFleet();
    pay(f, f.wanjala, 100);
    closeNext(f);
    createWaiver(f.owner, { crewId: f.wanjala, amountKes: 50, reason: 'Goodwill' });
    const all = auditLog(f.owner, { limit: 500 });
    assert.ok(all.length > 5);
    assert.ok(all[0] && all[1] && all[0].id > all[1].id);
    assert.deepEqual(
      auditLog(f.manager, { action: 'waiver' }).map((r) => r.action),
      ['waiver.create'],
    );
    const older = auditLog(f.owner, { before: all[0]?.id ?? 0, limit: 1 });
    assert.equal(older.length, 1);
    assert.ok((older[0]?.id ?? 0) < (all[0]?.id ?? 0));
    assert.ok(
      all.every((r) => !JSON.stringify(r.detail).match(/\b2547\d{8}\b/)),
      'no phone numbers in the audit log',
    );
  });
});
