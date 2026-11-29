import { A } from '../../shared/accounts.ts';
import { isPositiveKes } from '../../shared/money.ts';
import { nairobiDate } from '../../shared/time.ts';
import { get, insert, run, tx } from '../db/core.ts';
import { conflict, notFound, unprocessable } from '../lib/errors.ts';
import { audit } from './audit.ts';
import { firstOpenDate, vehicleFor } from './calendar.ts';
import type { Ctx } from './context.ts';
import { moveCrew } from './journal.ts';
import { assertCrew } from './scope.ts';

export type RemitMethod = 'mpesa_prompt' | 'cash';

export interface RemitInput {
  crewId: number;
  amountKes: number;
  method: RemitMethod;
  /** Unique per real-world payment: `gw:<provider>:<gateway payment id>` or `cash:<idempotency key>`. */
  sourceRef: string;
  mpesaReceipt?: string | null;
  payerMasked?: string | null;
  receivedAt: number;
  note?: string;
  /** A sandbox KES 1 test: stored and receipted as a test, never counted in a balance. */
  isTest?: boolean;
}

export interface RemittanceRow {
  id: number;
  crew_id: number;
  vehicle_id: number;
  amount_kes: number;
  method: RemitMethod;
  credit_date: string;
  received_at: number;
  after_close_for: string | null;
  source_ref: string;
  mpesa_receipt: string | null;
  payer_masked: string | null;
  is_test: number;
  note: string;
  created_at: number;
}

export interface Recorded {
  remittance: RemittanceRow;
  receiptNo: string;
  replayed: boolean;
}

const receiptNoFor = (db: Ctx['db'], isTest: boolean): string => {
  const name = isTest ? 'test_receipt' : 'receipt';
  run(db, 'UPDATE counters SET value = value + 1 WHERE name = ?', name);
  const n = (
    get<{ value: number }>(db, 'SELECT value FROM counters WHERE name = ?', name) as {
      value: number;
    }
  ).value;
  return `${isTest ? 'TEST' : 'MR'}-${String(n).padStart(6, '0')}`;
};

/**
 * Record money received from a crew member. Idempotent by `sourceRef`: the same real payment recorded twice returns
 * the first entry and changes nothing. The money counts for the day it was received if that day is still open;
 * otherwise for the first open day, and says so. The journal, the receipt number and the audit row are written in
 * one transaction with the remittance, so a failure leaves none of them.
 */
export function recordRemittance(ctx: Ctx, input: RemitInput): Recorded {
  if (!isPositiveKes(input.amountKes))
    throw unprocessable('Enter a whole number of shillings above zero.', 'amount');
  if (!/^[A-Za-z0-9:._-]{4,120}$/.test(input.sourceRef))
    throw unprocessable('That payment reference is not valid.', 'sourceRef');
  assertCrew(ctx, input.crewId);
  return tx(ctx.db, () => {
    const existing = get<RemittanceRow>(
      ctx.db,
      'SELECT * FROM remittances WHERE source_ref = ?',
      input.sourceRef,
    );
    if (existing) {
      if (existing.crew_id !== input.crewId || existing.amount_kes !== input.amountKes)
        throw conflict(
          'That payment was already recorded for something else.',
          'source_ref_conflict',
        );
      const r = get<{ receipt_no: string }>(
        ctx.db,
        'SELECT receipt_no FROM receipts WHERE remittance_id = ?',
        existing.id,
      );
      return { remittance: existing, receiptNo: r?.receipt_no ?? '', replayed: true };
    }
    const received = nairobiDate(input.receivedAt);
    const open = firstOpenDate(ctx.db);
    const creditDate = received < open ? open : received;
    const vehicleId = vehicleFor(ctx.db, input.crewId, creditDate);
    if (vehicleId === null) throw unprocessable('That crew member has no vehicle yet.', 'crewId');
    const isTest = input.isTest === true;
    const id = insert(
      ctx.db,
      `INSERT INTO remittances (crew_id, vehicle_id, amount_kes, method, credit_date, received_at, after_close_for, source_ref, mpesa_receipt, payer_masked, is_test, note, created_by, created_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      input.crewId,
      vehicleId,
      input.amountKes,
      input.method,
      creditDate,
      input.receivedAt,
      received < open ? received : null,
      input.sourceRef,
      input.mpesaReceipt ?? null,
      input.payerMasked ?? null,
      isTest ? 1 : 0,
      input.note ?? '',
      ctx.actor.id,
      ctx.now(),
    );
    const receiptNo = receiptNoFor(ctx.db, isTest);
    insert(
      ctx.db,
      'INSERT INTO receipts (receipt_no, remittance_id, is_test, issued_at) VALUES (?,?,?,?)',
      receiptNo,
      id,
      isTest ? 1 : 0,
      ctx.now(),
    );
    if (!isTest) {
      moveCrew(ctx, {
        kind: 'remittance',
        refType: 'remittance',
        refId: id,
        bizDate: creditDate,
        memo: `${receiptNo} ${input.method === 'cash' ? 'cash' : 'M-Pesa prompt'}`,
        crewId: input.crewId,
        vehicleId,
        other: A.received,
        amount: input.amountKes,
        owes: false,
      });
    }
    audit(ctx, isTest ? 'remit.test' : 'remit.record', 'remittance', id, {
      crewId: input.crewId,
      amount: input.amountKes,
      method: input.method,
      receiptNo,
      creditDate,
      ...(received < open ? { afterCloseFor: received } : {}),
    });
    return {
      remittance: get<RemittanceRow>(
        ctx.db,
        'SELECT * FROM remittances WHERE id = ?',
        id,
      ) as RemittanceRow,
      receiptNo,
      replayed: false,
    };
  });
}

export interface ReceiptView {
  receiptNo: string;
  isTest: boolean;
  amountKes: number;
  method: RemitMethod;
  crewId: number;
  crewName: string;
  plate: string;
  mpesaReceipt: string | null;
  payerMasked: string | null;
  receivedAt: number;
  creditDate: string;
  afterCloseFor: string | null;
  note: string;
}

/** A receipt, for the crew member it belongs to or for staff. Anyone else gets "not found". */
export function receiptView(ctx: Ctx, remittanceId: number): ReceiptView {
  const r = get<RemittanceRow & { receipt_no: string; crew_name: string; plate: string }>(
    ctx.db,
    `SELECT m.*, r.receipt_no, c.name AS crew_name, v.plate
       FROM remittances m JOIN receipts r ON r.remittance_id = m.id
       JOIN crews c ON c.id = m.crew_id JOIN vehicles v ON v.id = m.vehicle_id WHERE m.id = ?`,
    remittanceId,
  );
  if (!r) throw notFound('We could not find that receipt.');
  assertCrew(ctx, r.crew_id);
  return {
    receiptNo: r.receipt_no,
    isTest: r.is_test === 1,
    amountKes: r.amount_kes,
    method: r.method,
    crewId: r.crew_id,
    crewName: r.crew_name,
    plate: r.plate,
    mpesaReceipt: r.mpesa_receipt,
    payerMasked: r.payer_masked,
    receivedAt: r.received_at,
    creditDate: r.credit_date,
    afterCloseFor: r.after_close_for,
    note: r.note,
  };
}
