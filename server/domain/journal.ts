import { A, ACCOUNT_NAME, type AccountId } from '../../shared/accounts.ts';
import { isPositiveKes } from '../../shared/money.ts';
import { all, insert, scalar } from '../db/core.ts';
import type { Db } from '../db/core.ts';
import type { Ctx } from './context.ts';

export interface JournalLine {
  account: AccountId;
  side: 'D' | 'C';
  amount: number;
  crewId?: number | null;
  vehicleId?: number | null;
}

export interface JournalInput {
  kind: string;
  refType: string;
  refId: number | string;
  /** The business day the entry counts for (a Nairobi date). */
  bizDate: string;
  memo?: string;
  lines: JournalLine[];
}

/**
 * Post one balanced entry. Debits must equal credits, every amount is a positive whole shilling and
 * every account exists. The database independently refuses UPDATE and DELETE on the journal and
 * refuses a side that exceeds the entry's stated total.
 */
export function post(ctx: Ctx, input: JournalInput): number {
  if (input.lines.length < 2) throw new Error('A journal entry needs at least two lines');
  let debit = 0;
  let credit = 0;
  for (const l of input.lines) {
    if (!isPositiveKes(l.amount))
      throw new Error('Journal amounts must be positive whole shillings');
    if (!(l.account in ACCOUNT_NAME)) throw new Error(`Unknown account ${l.account}`);
    if (l.side === 'D') debit += l.amount;
    else credit += l.amount;
  }
  if (debit !== credit)
    throw new Error(`Unbalanced journal entry: debits ${debit}, credits ${credit}`);
  const entryId = insert(
    ctx.db,
    `INSERT INTO journal_entries (at, biz_date, kind, ref_type, ref_id, memo, total_kes, created_by) VALUES (?,?,?,?,?,?,?,?)`,
    ctx.now(),
    input.bizDate,
    input.kind,
    input.refType,
    String(input.refId),
    input.memo ?? '',
    debit,
    ctx.actor.id,
  );
  for (const l of input.lines) {
    insert(
      ctx.db,
      `INSERT INTO journal_lines (entry_id, account, side, amount_kes, crew_id, vehicle_id) VALUES (?,?,?,?,?,?)`,
      entryId,
      l.account,
      l.side,
      l.amount,
      l.crewId ?? null,
      l.vehicleId ?? null,
    );
  }
  return entryId;
}

/** Move an amount between the crew's balance and another account. `owes` is true when the crew owes more afterwards. */
export function moveCrew(
  ctx: Ctx,
  opts: {
    kind: string;
    refType: string;
    refId: number | string;
    bizDate: string;
    memo?: string;
    crewId: number;
    vehicleId: number;
    other: AccountId;
    amount: number;
    owes: boolean;
  },
): number {
  const crewLine: JournalLine = {
    account: A.owed,
    side: opts.owes ? 'D' : 'C',
    amount: opts.amount,
    crewId: opts.crewId,
    vehicleId: opts.vehicleId,
  };
  const otherLine: JournalLine = {
    account: opts.other,
    side: opts.owes ? 'C' : 'D',
    amount: opts.amount,
    crewId: opts.crewId,
    vehicleId: opts.vehicleId,
  };
  return post(ctx, {
    kind: opts.kind,
    refType: opts.refType,
    refId: opts.refId,
    bizDate: opts.bizDate,
    ...(opts.memo === undefined ? {} : { memo: opts.memo }),
    lines: [crewLine, otherLine],
  });
}

export interface TrialBalanceRow {
  account: string;
  name: string;
  debit: number;
  credit: number;
}

export function trialBalance(db: Db): TrialBalanceRow[] {
  const rows = all<{ account: AccountId; d: number; c: number }>(
    db,
    `SELECT account,
            COALESCE(SUM(CASE WHEN side='D' THEN amount_kes END),0) AS d,
            COALESCE(SUM(CASE WHEN side='C' THEN amount_kes END),0) AS c
       FROM journal_lines GROUP BY account ORDER BY account`,
  );
  return rows.map((r) => ({
    account: r.account,
    name: ACCOUNT_NAME[r.account] ?? r.account,
    debit: r.d,
    credit: r.c,
  }));
}

/**
 * A crew's balance from the journal: debits minus credits on the receivable account, optionally only the
 * entries that count for business days up to `asOf`. Positive owes, negative is a credit.
 */
export const crewJournalBalance = (db: Db, crewId: number, asOf?: string): number =>
  scalar<number>(
    db,
    `SELECT COALESCE(SUM(CASE WHEN l.side='D' THEN l.amount_kes ELSE -l.amount_kes END),0)
       FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id
      WHERE l.account = ? AND l.crew_id = ? ${asOf === undefined ? '' : 'AND e.biz_date <= ?'}`,
    asOf === undefined ? [A.owed, crewId] : [A.owed, crewId, asOf],
    0,
  );
