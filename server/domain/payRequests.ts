import {
  describeFlags,
  MOCK_GATEWAY_CAP_KES,
  reviewAdvice,
  SANDBOX_CHARGE_KES,
  type GatewayPayment,
  type GatewayStatus,
  type ProviderId,
} from '../../shared/gateway.ts';
import { maskPhone, normalisePhone } from '../../shared/phone.ts';
import { nairobiDate } from '../../shared/time.ts';
import { all, get, insert, run, tx } from '../db/core.ts';
import type { Db } from '../db/core.ts';
import { GatewayError, type Gateway } from '../gateway/client.ts';
import { SCENARIOS } from '../gateway/simulator.ts';
import { randomHex } from '../lib/crypto.ts';
import { conflict, forbidden, notFound, tooMany, unprocessable } from '../lib/errors.ts';
import { audit } from './audit.ts';
import { crewPosition } from './calendar.ts';
import type { Ctx } from './context.ts';
import { requirePerm } from './guard.ts';
import { recordRemittance } from './remit.ts';

export type Gateways = Partial<Record<ProviderId, Gateway>>;
export type RequestStatus = 'creating' | GatewayStatus;

export interface PayRequestRow {
  id: string;
  crew_id: number;
  vehicle_id: number;
  amount_kes: number;
  provider: ProviderId;
  idem_key: string;
  gateway_payment_id: string | null;
  status: RequestStatus;
  flags: string;
  result_desc: string;
  receipt: string | null;
  remittance_id: number | null;
  phone_masked: string | null;
  created_at: number;
  updated_at: number;
  expires_at: number;
  last_polled_at: number;
}

export interface PayRequestView {
  id: string;
  provider: ProviderId;
  /** What the person asked to pay, and what the gateway was actually asked to charge. */
  amountKes: number;
  chargedKes: number;
  status: RequestStatus;
  phoneMasked: string | null;
  flags: string[];
  /** One sentence for a person: what is happening and what to do next. */
  message: string;
  remittanceId: number | null;
  receiptNo: string | null;
  isTest: boolean;
  creditDate: string | null;
  afterCloseFor: string | null;
  mpesaReceipt: string | null;
  expiresAt: number;
  needsPerson: boolean;
  retryAfterSeconds?: number;
}

/** How long after the gateway's deadline we keep asking, in case a late success moves it to review. */
export const LATE_WATCH_MS = 45_000;
const MIN_POLL_GAP_MS = 800;

const FAIL_COPY: Record<'failed' | 'cancelled' | 'timed_out', string> = {
  failed: 'M-Pesa did not complete this payment, so nothing was charged. You can try again.',
  cancelled: 'The prompt was cancelled on the phone, so nothing was charged. You can try again.',
  timed_out:
    'No answer came before the deadline, so nothing was recorded. If money left your M-Pesa, show the owner the M-Pesa message; do not pay twice.',
};

const shortId = (): string => `MR${randomHex(5).toUpperCase().slice(0, 8)}`;
const chargeFor = (provider: ProviderId, amount: number): number =>
  provider === 'sandbox' ? SANDBOX_CHARGE_KES : amount;
export const sourceRefFor = (provider: ProviderId, gatewayId: string): string =>
  `gw:${provider}:${gatewayId}`;

function messageFor(r: PayRequestRow, flags: string[]): string {
  if (r.status === 'needs_review' && r.remittance_id !== null)
    return 'A person checked this payment against M-Pesa and recorded it.';
  switch (r.status) {
    case 'creating':
      return 'Sending the request. If this stays here, press Try again: you will not be charged twice.';
    case 'pending':
      return 'Check your phone for the M-Pesa prompt and enter your PIN. After you approve, we confirm it with M-Pesa. That can take up to 30 seconds, and nothing is marked paid until then.';
    case 'succeeded':
      return r.provider === 'sandbox'
        ? 'The sandbox test went through. It is a KES 1 test: it is receipted as a test and does not change what you owe.'
        : 'Paid. The money has been recorded against what you owe.';
    case 'needs_review':
      return `A person needs to look at this. ${reviewAdvice(flags).why} Nothing has been recorded yet.`;
    default:
      return FAIL_COPY[r.status];
  }
}

function view(
  db: Db,
  r: PayRequestRow,
  extra: { retryAfterSeconds?: number } = {},
): PayRequestView {
  const flags = JSON.parse(r.flags) as string[];
  const rem =
    r.remittance_id === null
      ? null
      : get<{
          receipt_no: string;
          mpesa_receipt: string | null;
          is_test: number;
          credit_date: string;
          after_close_for: string | null;
        }>(
          db,
          `SELECT s.receipt_no, m.mpesa_receipt, m.is_test, m.credit_date, m.after_close_for
             FROM remittances m JOIN receipts s ON s.remittance_id = m.id WHERE m.id = ?`,
          r.remittance_id,
        );
  const unresolved = r.status === 'needs_review' && r.remittance_id === null;
  return {
    id: r.id,
    provider: r.provider,
    amountKes: r.amount_kes,
    chargedKes: chargeFor(r.provider, r.amount_kes),
    status: r.status,
    phoneMasked: r.phone_masked,
    flags,
    message:
      messageFor(r, flags) +
      (describeFlags(flags).length && !unresolved && r.status !== 'needs_review'
        ? ` ${describeFlags(flags).join(' ')}`
        : ''),
    remittanceId: r.remittance_id,
    receiptNo: rem?.receipt_no ?? null,
    isTest: rem?.is_test === 1,
    creditDate: rem?.credit_date ?? null,
    afterCloseFor: rem?.after_close_for ?? null,
    mpesaReceipt: rem?.mpesa_receipt ?? r.receipt,
    expiresAt: r.expires_at,
    needsPerson: unresolved,
    ...extra,
  };
}

const rowById = (db: Db, id: string): PayRequestRow | undefined =>
  get<PayRequestRow>(db, 'SELECT * FROM payment_requests WHERE id = ?', id);

export interface CreateInput {
  amountKes: number;
  phone: string;
  provider: ProviderId;
  scenario?: string;
  idempotencyKey: string;
  /** The person ticked "this sends a real prompt". Never stored. */
  sandboxAcknowledged?: boolean;
}

/**
 * Start a remittance by prompt. The request row, with its idempotency key, is written and committed BEFORE the gateway
 * is called, so a reload, a double tap or a dropped connection can only ever retry the same payment, never create a
 * second one. Nothing is recorded as received here: only `apply` does that, and only when the gateway itself says
 * `succeeded` for a payment that matches this request.
 */
export async function createPayRequest(
  ctx: Ctx,
  gateways: Gateways,
  allowScenarios: boolean,
  input: CreateInput,
): Promise<PayRequestView> {
  requirePerm(ctx, 'crew.self');
  const crewId = ctx.actor.crewId;
  if (crewId === null) throw forbidden();
  const gw = gateways[input.provider];
  if (!gw) throw unprocessable('That way of paying is not available here.', 'provider');

  const existing = get<PayRequestRow>(
    ctx.db,
    'SELECT * FROM payment_requests WHERE idem_key = ?',
    input.idempotencyKey,
  );
  let row: PayRequestRow;
  if (existing) {
    if (
      existing.crew_id !== crewId ||
      existing.amount_kes !== input.amountKes ||
      existing.provider !== input.provider
    )
      throw conflict(
        'That idempotency key was already used for a different payment.',
        'idempotency_conflict',
      );
    row = existing;
    if (row.status !== 'creating') return view(ctx.db, row);
  } else {
    const phone = normalisePhone(input.phone);
    if (!phone) throw unprocessable('Enter a Safaricom number like 0712 345 678.', 'phone');
    if (input.provider === 'sandbox' && input.sandboxAcknowledged !== true)
      throw unprocessable(
        'Tick the box to confirm you understand this sends a real prompt.',
        'sandboxAcknowledged',
        'acknowledgement_required',
      );
    if (
      input.scenario !== undefined &&
      (!allowScenarios ||
        input.provider === 'sandbox' ||
        !(SCENARIOS as readonly string[]).includes(input.scenario))
    )
      throw unprocessable('That test outcome is not available.', 'scenario');
    const today = nairobiDate(ctx.now());
    const pos = crewPosition(ctx.db, crewId, today);
    if (pos.owedKes <= 0) throw conflict('You owe nothing right now.', 'nothing_owed');
    if (!Number.isInteger(input.amountKes) || input.amountKes < 1 || input.amountKes > pos.owedKes)
      throw unprocessable(
        `Enter an amount from KES 1 up to KES ${pos.owedKes.toLocaleString('en-KE')}, which is what you owe.`,
        'amount',
      );
    if (input.provider === 'gateway' && input.amountKes > MOCK_GATEWAY_CAP_KES)
      throw unprocessable(
        `The mock gateway accepts up to KES ${MOCK_GATEWAY_CAP_KES.toLocaleString('en-KE')} a payment. Use the in-browser simulator for a larger amount, or pay part now.`,
        'amount',
        'over_cap',
      );
    if (pos.vehicleId === null) throw unprocessable('You are not on a vehicle yet.', 'amount');
    const open = get<{ id: string }>(
      ctx.db,
      `SELECT id FROM payment_requests WHERE crew_id = ? AND status IN ('creating','pending')`,
      crewId,
    );
    if (open)
      throw conflict(
        'A payment is already waiting for an answer. Wait for it to finish first.',
        'request_in_flight',
      );
    const now = ctx.now();
    const id = shortId();
    tx(ctx.db, () => {
      insert(
        ctx.db,
        `INSERT INTO payment_requests (id, crew_id, vehicle_id, amount_kes, provider, idem_key, status, phone_masked, requested_by, created_at, updated_at, expires_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
        id,
        crewId,
        pos.vehicleId,
        input.amountKes,
        input.provider,
        input.idempotencyKey,
        'creating',
        maskPhone(phone),
        ctx.actor.id,
        now,
        now,
        now + 150_000,
      );
      audit(ctx, 'pay.request', 'payment_request', id, {
        crewId,
        amount: input.amountKes,
        provider: input.provider,
      });
    });
    row = rowById(ctx.db, id) as PayRequestRow;
    // The phone is held only in this call; it is sent to the gateway and not stored.
    return send(ctx, gw, row, phone, input.scenario);
  }
  // A retry of a request that never got an answer: same row, same key, so the gateway cannot create a second payment.
  const phone = normalisePhone(input.phone);
  if (!phone) throw unprocessable('Enter the number again to retry.', 'phone');
  return send(ctx, gw, row, phone, input.scenario);
}

async function send(
  ctx: Ctx,
  gw: Gateway,
  row: PayRequestRow,
  phone: string,
  scenario: string | undefined,
): Promise<PayRequestView> {
  try {
    const { payment } = await gw.createPayment(
      {
        amount: chargeFor(row.provider, row.amount_kes),
        phone,
        reference: row.id,
        description: 'Daily remittance',
        ...(scenario && row.provider !== 'sandbox' ? { scenario } : {}),
      },
      row.idem_key,
    );
    return apply(ctx, row, payment);
  } catch (err) {
    if (!(err instanceof GatewayError)) throw err;
    // We do not know whether the payment exists. Keep the row as `creating`; a retry reuses the key.
    if (err.unknownOutcome) return view(ctx.db, rowById(ctx.db, row.id) as PayRequestRow);
    run(
      ctx.db,
      `UPDATE payment_requests SET status = 'failed', result_desc = ?, updated_at = ? WHERE id = ?`,
      err.message.slice(0, 200),
      ctx.now(),
      row.id,
    );
    if (err.status === 429)
      throw tooMany(
        'The gateway is limiting requests right now. Nothing was charged. Wait a moment and try again.',
        err.retryAfterSeconds ?? 30,
      );
    if (err.code === 'amount_exceeds_key_cap')
      throw unprocessable(
        'That amount is over this gateway’s limit for the demo. Nothing was charged.',
        'amount',
        'over_cap',
      );
    if (err.code === 'phone_not_approved')
      throw unprocessable(
        'This gateway only accepts approved phone numbers. Nothing was charged.',
        'phone',
        'phone_not_approved',
      );
    throw unprocessable(
      `The gateway did not accept the request, so nothing was charged. ${err.message}`,
      err.field,
      'rejected',
    );
  }
}

/** Update our row from the gateway's payment and, only when the gateway says succeeded and it matches, record the money. */
function apply(ctx: Ctx, row: PayRequestRow, p: GatewayPayment): PayRequestView {
  return tx(ctx.db, () => {
    const fresh = rowById(ctx.db, row.id) as PayRequestRow;
    let status: RequestStatus = p.status;
    let flags = [...p.flags];
    let remittanceId = fresh.remittance_id;
    const expected = chargeFor(fresh.provider, fresh.amount_kes);
    if (p.status === 'succeeded') {
      if (p.amount !== expected || p.reference !== fresh.id) {
        // The success does not describe this request. Never apply it; hand it to a person.
        status = 'needs_review';
        flags = [...flags, 'amount_mismatch'];
      } else if (remittanceId === null) {
        remittanceId = recordRemittance(ctx, {
          crewId: fresh.crew_id,
          amountKes: expected,
          method: 'mpesa_prompt',
          sourceRef: sourceRefFor(fresh.provider, p.id),
          mpesaReceipt: p.mpesa_receipt ?? null,
          payerMasked: p.phone_masked,
          receivedAt: Date.parse(p.updated_at) || ctx.now(),
          note:
            fresh.provider === 'sandbox'
              ? 'Safaricom sandbox KES 1 test charge'
              : `Prompt ${fresh.id}`,
          isTest: fresh.provider === 'sandbox',
        }).remittance.id;
      }
    }
    run(
      ctx.db,
      `UPDATE payment_requests SET gateway_payment_id = ?, status = ?, flags = ?, result_desc = ?, receipt = ?, remittance_id = ?, updated_at = ?, last_polled_at = ?, expires_at = ? WHERE id = ?`,
      p.id,
      status,
      JSON.stringify(flags),
      (p.result_desc ?? '').slice(0, 200),
      p.mpesa_receipt ?? null,
      remittanceId,
      ctx.now(),
      ctx.now(),
      Date.parse(p.expires_at) || fresh.expires_at,
      fresh.id,
    );
    if (
      status === 'needs_review' &&
      !get(
        ctx.db,
        'SELECT id FROM exceptions WHERE source_ref = ?',
        `gwx:${fresh.provider}:${p.id}`,
      )
    ) {
      insert(
        ctx.db,
        `INSERT INTO exceptions (kind, source_ref, request_id, crew_id, vehicle_id, amount_kes, mpesa_receipt, phone_masked, details, created_at)
         VALUES (?,?,?,?,?,?,?,?,?,?)`,
        'gateway_review',
        `gwx:${fresh.provider}:${p.id}`,
        fresh.id,
        fresh.crew_id,
        fresh.vehicle_id,
        expected,
        p.mpesa_receipt ?? null,
        fresh.phone_masked,
        `Prompt ${fresh.id}. ${describeFlags(flags).join(' ')}`.trim(),
        ctx.now(),
      );
      audit(ctx, 'pay.needs_review', 'payment_request', fresh.id, { flags });
    }
    return view(ctx.db, rowById(ctx.db, fresh.id) as PayRequestRow);
  });
}

/**
 * Ask the gateway where a payment stands. Safe to call as often as a poll loop likes: calls closer than a second return
 * the stored state, a settled payment is never asked about again, and a repeat of a success records nothing twice.
 */
export async function refreshPayRequest(
  ctx: Ctx,
  gateways: Gateways,
  id: string,
): Promise<PayRequestView> {
  const row = rowById(ctx.db, id);
  if (!row) throw notFound('We could not find that payment.');
  if (ctx.actor.role === 'crew' && ctx.actor.crewId !== row.crew_id)
    throw notFound('We could not find that payment.');
  const settled =
    row.status === 'succeeded' || row.status === 'failed' || row.status === 'cancelled';
  const lateWatch = row.status === 'timed_out' && ctx.now() < row.expires_at + LATE_WATCH_MS;
  if (
    settled ||
    (row.status === 'timed_out' && !lateWatch) ||
    row.status === 'needs_review' ||
    row.status === 'creating' ||
    !row.gateway_payment_id
  )
    return view(ctx.db, row);
  if (ctx.now() - row.last_polled_at < MIN_POLL_GAP_MS) return view(ctx.db, row);
  const gw = gateways[row.provider];
  if (!gw) return view(ctx.db, row);
  try {
    return apply(ctx, row, await gw.getPayment(row.gateway_payment_id));
  } catch (err) {
    if (err instanceof GatewayError) {
      run(ctx.db, 'UPDATE payment_requests SET last_polled_at = ? WHERE id = ?', ctx.now(), id);
      return view(
        ctx.db,
        rowById(ctx.db, id) as PayRequestRow,
        err.retryAfterSeconds === undefined ? {} : { retryAfterSeconds: err.retryAfterSeconds },
      );
    }
    throw err;
  }
}

/** The crew member's own requests, newest first, so a reload can resume a payment in flight. */
export function listPayRequests(ctx: Ctx): PayRequestView[] {
  requirePerm(ctx, 'crew.self');
  const crewId = ctx.actor.crewId ?? -1;
  return all<PayRequestRow>(
    ctx.db,
    'SELECT * FROM payment_requests WHERE crew_id = ? ORDER BY created_at DESC LIMIT 20',
    crewId,
  ).map((r) => view(ctx.db, r));
}
