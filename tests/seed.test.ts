import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { all, get } from '../server/db/core.ts';
import { DEFAULT_CONFIG } from '../server/config.ts';
import { verifyBooks } from '../server/domain/books.ts';
import { crewPosition } from '../server/domain/calendar.ts';
import { dashboard } from '../server/domain/reports.ts';
import { seedDemo } from '../server/seed/seed.ts';
import { DEMO_PIN_HASH } from '../server/seed/demoPinHash.ts';
import { addDays, nairobiDate, startOfNairobiDay } from '../shared/time.ts';
import { ctxFor, fixedClock, MANAGER, openTestDb } from './helpers.ts';

const CONFIG = { ...DEFAULT_CONFIG, pbkdf2Iterations: 1000, phoneHashKey: 'test' };

async function seeded(date: string, hour = 11) {
  const db = await openTestDb();
  const now = startOfNairobiDay(date) + hour * 3_600_000;
  await seedDemo(db, { now, config: CONFIG, pinHash: DEMO_PIN_HASH });
  return { db, now };
}

describe('the demo seed', () => {
  it('builds a fleet with three weeks of history whose books verify', async () => {
    const { db, now } = await seeded('2026-11-25');
    assert.equal(all(db, 'SELECT id FROM vehicles').length, 5);
    assert.equal(all(db, 'SELECT id FROM crews').length, 9);
    assert.ok(all(db, 'SELECT id FROM daily_closes').length >= 21);
    assert.deepEqual(
      verifyBooks(db).filter((c) => !c.ok),
      [],
    );
    const clock = fixedClock('2026-11-25', 11);
    const ctx = ctxFor(db, clock, MANAGER);
    const d = dashboard(ctx);
    assert.equal(d.vehicles.length, 5);
    assert.equal(d.today, nairobiDate(now));
    assert.ok(d.counts.pendingDeductions >= 1, 'a cost is waiting for a decision');
    assert.ok(d.counts.openDisputes >= 1, 'a query is waiting');
    assert.ok(d.repeatShortfalls.some((r) => r.name === 'David Njoroge'));
    assert.equal(
      d.ranking.at(-1)?.plate,
      'KZA 104D',
      'the vehicle with the driver who falls short is the worst',
    );
  });

  it('settles the older complete weeks and leaves the latest complete one ready', async () => {
    const { db } = await seeded('2026-11-25');
    const weeks = all<{ week_end: string; status: string }>(
      db,
      'SELECT week_end, status FROM weeks ORDER BY week_end',
    );
    assert.ok(weeks.length >= 1);
    assert.ok(weeks.every((w) => w.status === 'settled'));
    const lastEnd = weeks.at(-1)?.week_end as string;
    assert.ok(
      addDays(lastEnd, 7) <= nairobiDate(startOfNairobiDay('2026-11-25')),
      'the latest complete week is not settled',
    );
  });

  it('is deterministic: the same moment gives the same history', async () => {
    const a = await seeded('2026-11-25');
    const b = await seeded('2026-11-25');
    assert.deepEqual(
      all(a.db, 'SELECT * FROM close_lines ORDER BY id'),
      all(b.db, 'SELECT * FROM close_lines ORDER BY id'),
    );
  });

  it('works on every day of the week, early morning and late evening', async () => {
    for (let i = 0; i < 14; i += 1) {
      const { db } = await seeded(addDays('2026-11-23', i), i % 2 === 0 ? 7 : 22);
      assert.deepEqual(
        verifyBooks(db).filter((c) => !c.ok),
        [],
        `day ${i}`,
      );
    }
  });

  it('the demo crew account that guides the demo always owes something today', async () => {
    for (let i = 0; i < 7; i += 1) {
      const { db, now } = await seeded(addDays('2026-11-23', i));
      const david = get<{ id: number }>(
        db,
        `SELECT crew_id AS id FROM users WHERE username = 'david'`,
      )?.id as number;
      assert.ok(crewPosition(db, david, nairobiDate(now)).owedKes > 0, `day ${i}`);
    }
  });

  it('every demo login uses the one public PIN hash, and the owner and manager exist', async () => {
    const { db } = await seeded('2026-11-25');
    const hashes = new Set(
      all<{ pin_hash: string }>(db, 'SELECT pin_hash FROM users').map((u) => u.pin_hash),
    );
    assert.deepEqual([...hashes], [DEMO_PIN_HASH]);
    assert.deepEqual(
      all<{ role: string }>(db, `SELECT DISTINCT role FROM users ORDER BY role`).map((r) => r.role),
      ['crew', 'manager', 'owner'],
    );
  });
});
