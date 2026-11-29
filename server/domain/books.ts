import { A } from '../../shared/accounts.ts';
import { addDays } from '../../shared/time.ts';
import { all, scalar } from '../db/core.ts';
import type { Db } from '../db/core.ts';
import { crewJournalBalance } from './journal.ts';
import { lastClosedDate, loadRules } from './calendar.ts';

export interface BookCheck {
  id: string;
  label: string;
  ok: boolean;
  detail: string;
}

const n = (db: Db, sql: string, ...p: (string | number)[]): number => scalar<number>(db, sql, p, 0);

/**
 * Recompute the invariants from the rows themselves, not from the code that wrote them. The database refuses most of
 * these violations already; this is the independent check a person can run and read.
 */
export function verifyBooks(db: Db): BookCheck[] {
  const checks: BookCheck[] = [];
  const add = (id: string, label: string, bad: number, detail: string) =>
    checks.push({
      id,
      label,
      ok: bad === 0,
      detail: bad === 0 ? detail : `${bad} problem${bad === 1 ? '' : 's'}. ${detail}`,
    });

  const unbalanced = n(
    db,
    `SELECT COUNT(*) FROM journal_entries e WHERE
       (SELECT COALESCE(SUM(amount_kes),0) FROM journal_lines WHERE entry_id = e.id AND side = 'D') != e.total_kes
    OR (SELECT COALESCE(SUM(amount_kes),0) FROM journal_lines WHERE entry_id = e.id AND side = 'C') != e.total_kes`,
  );
  add(
    'balanced',
    'Every journal entry balances',
    unbalanced,
    `${n(db, 'SELECT COUNT(*) FROM journal_entries')} entries, debits equal credits in each.`,
  );

  const last = lastClosedDate(db);
  const crews = all<{ id: number }>(db, 'SELECT id FROM crews');
  let off = 0;
  for (const c of crews) {
    const closing = n(
      db,
      'SELECT closing_kes FROM close_lines WHERE crew_id = ? ORDER BY date DESC LIMIT 1',
      c.id,
    );
    const journal = last === null ? 0 : crewJournalBalance(db, c.id, last);
    if (closing !== journal) off += 1;
  }
  add(
    'balances',
    'Each crew balance equals the sum of its journal entries',
    off,
    `${crews.length} crew members checked against the last closed day.`,
  );

  const bad = n(
    db,
    `SELECT COUNT(*) FROM close_lines WHERE expected_kes != remitted_kes + deducted_kes + waived_kes + carried_kes OR closing_kes != opening_kes + carried_kes OR expected_kes != target_kes + adjusted_kes`,
  );
  add(
    'lines',
    'Every closed line: expected = remitted + deducted + waived + carried',
    bad,
    `${n(db, 'SELECT COUNT(*) FROM close_lines')} lines.`,
  );

  const chain = all<{ crew_id: number; date: string; opening_kes: number; closing_kes: number }>(
    db,
    'SELECT crew_id, date, opening_kes, closing_kes FROM close_lines ORDER BY crew_id, date',
  );
  let broken = 0;
  const prev = new Map<number, number>();
  for (const l of chain) {
    if ((prev.get(l.crew_id) ?? 0) !== l.opening_kes) broken += 1;
    prev.set(l.crew_id, l.closing_kes);
  }
  add(
    'chain',
    'Each line opens where the previous one closed',
    broken,
    'Opening balance equals the previous closing balance for every crew member.',
  );

  const real = all<{ receipt_no: string }>(
    db,
    `SELECT receipt_no FROM receipts WHERE is_test = 0 ORDER BY id`,
  );
  const test = all<{ receipt_no: string }>(
    db,
    `SELECT receipt_no FROM receipts WHERE is_test = 1 ORDER BY id`,
  );
  const gap = (rows: { receipt_no: string }[], prefix: string) =>
    rows.filter((r, i) => r.receipt_no !== `${prefix}-${String(i + 1).padStart(6, '0')}`).length;
  add(
    'receipts',
    'Receipt numbers have no gaps',
    gap(real, 'MR') + gap(test, 'TEST'),
    `${real.length} receipts and ${test.length} sandbox test receipts, numbered in order.`,
  );

  const remitted = n(db, 'SELECT COALESCE(SUM(amount_kes),0) FROM remittances WHERE is_test = 0');
  const received = n(
    db,
    `SELECT COALESCE(SUM(amount_kes),0) FROM journal_lines WHERE account = ? AND side = 'D'`,
    A.received,
  );
  add(
    'remittances',
    'Money received equals the journal',
    remitted === received ? 0 : 1,
    `KES ${remitted.toLocaleString('en-KE')} remitted, KES ${received.toLocaleString('en-KE')} in the journal.`,
  );

  const costs = n(
    db,
    `SELECT COALESCE(SUM(amount_kes),0) FROM deductions WHERE status = 'approved'`,
  );
  const costJournal = n(
    db,
    `SELECT COALESCE(SUM(amount_kes),0) FROM journal_lines WHERE account = ? AND side = 'D'`,
    A.costs,
  );
  add(
    'deductions',
    'Approved deductions equal the journal',
    costs === costJournal ? 0 : 1,
    `KES ${costs.toLocaleString('en-KE')} approved.`,
  );

  const accrued = n(db, 'SELECT COALESCE(SUM(target_kes),0) FROM close_lines');
  const targetJournal = n(
    db,
    `SELECT COALESCE(SUM(amount_kes),0) FROM journal_lines WHERE account = ? AND side = 'C'`,
    A.target,
  );
  add(
    'targets',
    'Targets closed equal the journal',
    accrued === targetJournal ? 0 : 1,
    `KES ${accrued.toLocaleString('en-KE')} of targets closed.`,
  );

  const dates = all<{ date: string }>(db, 'SELECT date FROM daily_closes ORDER BY date').map(
    (r) => r.date,
  );
  const start = loadRules(db).booksStart;
  const gaps = dates.filter((d, i) => d !== addDays(start, i)).length;
  add(
    'order',
    'Days closed in order with none skipped',
    gaps,
    `${dates.length} days closed from ${start}.`,
  );

  return checks;
}
