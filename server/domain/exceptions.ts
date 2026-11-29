import { all, get, run, tx } from '../db/core.ts';
import { conflict, notFound, unprocessable } from '../lib/errors.ts';
import { audit } from './audit.ts';
import type { Ctx } from './context.ts';
import { requirePerm } from './guard.ts';
import { recordRemittance } from './remit.ts';
import { sourceRefFor } from './payRequests.ts';
import type { ProviderId } from '../../shared/gateway.ts';
import { reviewAdvice } from '../../shared/gateway.ts';

export interface ExceptionView {
  id: number;
  status: 'open' | 'applied' | 'dismissed';
  crewId: number | null;
  crewName: string;
  plate: string;
  amountKes: number;
  mpesaReceipt: string | null;
  phoneMasked: string | null;
  details: string;
  why: string;
  steps: string[];
  resolution: string;
  createdAt: number;
  resolvedAt: number | null;
  remittanceId: number | null;
}

interface Row {
  id: number;
  status: 'open' | 'applied' | 'dismissed';
  crew_id: number | null;
  crew_name: string | null;
  plate: string | null;
  amount_kes: number;
  mpesa_receipt: string | null;
  phone_masked: string | null;
  details: string;
  resolution: string;
  created_at: number;
  resolved_at: number | null;
  remittance_id: number | null;
  flags: string | null;
}

export function listExceptions(
  ctx: Ctx,
  status?: 'open' | 'applied' | 'dismissed',
): ExceptionView[] {
  requirePerm(ctx, 'exception.resolve');
  return all<Row>(
    ctx.db,
    `SELECT x.id, x.status, x.crew_id, c.name AS crew_name, v.plate, x.amount_kes, x.mpesa_receipt, x.phone_masked, x.details, x.resolution,
            x.created_at, x.resolved_at, x.remittance_id, p.flags
       FROM exceptions x LEFT JOIN crews c ON c.id = x.crew_id LEFT JOIN vehicles v ON v.id = x.vehicle_id
       LEFT JOIN payment_requests p ON p.id = x.request_id
      ${status ? 'WHERE x.status = ?' : ''} ORDER BY x.status = 'open' DESC, x.created_at DESC LIMIT 100`,
    ...(status ? [status] : []),
  ).map((r) => {
    const advice = reviewAdvice(r.flags ? (JSON.parse(r.flags) as string[]) : []);
    return {
      id: r.id,
      status: r.status,
      crewId: r.crew_id,
      crewName: r.crew_name ?? '',
      plate: r.plate ?? '',
      amountKes: r.amount_kes,
      mpesaReceipt: r.mpesa_receipt,
      phoneMasked: r.phone_masked,
      details: r.details,
      why: advice.why,
      steps: advice.steps,
      resolution: r.resolution,
      createdAt: r.created_at,
      resolvedAt: r.resolved_at,
      remittanceId: r.remittance_id,
    };
  });
}

/**
 * A person resolves a payment the gateway could not confirm. Apply it only after seeing the money in the M-Pesa
 * statement: it is then recorded exactly like any remittance (idempotent by the gateway payment id, counted for the
 * first open day if its own day has closed). Or dismiss it with a note. Either way it is audited.
 */
export function resolveException(
  ctx: Ctx,
  id: number,
  action: 'apply' | 'dismiss',
  note: string,
): ExceptionView {
  requirePerm(ctx, 'exception.resolve');
  if (note.trim().length < 3) throw unprocessable('Write what you checked.', 'note');
  tx(ctx.db, () => {
    const x = get<{
      status: string;
      request_id: string | null;
      crew_id: number | null;
      amount_kes: number;
    }>(ctx.db, 'SELECT status, request_id, crew_id, amount_kes FROM exceptions WHERE id = ?', id);
    if (!x) throw notFound('We could not find that item.');
    if (x.status !== 'open') throw conflict('That item was already resolved.', 'already_resolved');
    if (action === 'apply') {
      const req = x.request_id
        ? get<{
            provider: ProviderId;
            gateway_payment_id: string | null;
            crew_id: number;
            phone_masked: string | null;
          }>(
            ctx.db,
            'SELECT provider, gateway_payment_id, crew_id, phone_masked FROM payment_requests WHERE id = ?',
            x.request_id,
          )
        : undefined;
      if (!req || !req.gateway_payment_id)
        throw unprocessable('That payment has no gateway record to apply.', 'id');
      const rec = recordRemittance(ctx, {
        crewId: req.crew_id,
        amountKes: x.amount_kes,
        method: 'mpesa_prompt',
        sourceRef: sourceRefFor(req.provider, req.gateway_payment_id),
        payerMasked: req.phone_masked,
        receivedAt: ctx.now(),
        note: `Confirmed by a person: ${note.trim()}`.slice(0, 200),
        isTest: req.provider === 'sandbox',
      });
      run(
        ctx.db,
        'UPDATE payment_requests SET remittance_id = ? WHERE id = ?',
        rec.remittance.id,
        x.request_id,
      );
      run(
        ctx.db,
        `UPDATE exceptions SET status = 'applied', resolution = ?, remittance_id = ?, resolved_by = ?, resolved_at = ? WHERE id = ?`,
        note.trim(),
        rec.remittance.id,
        ctx.actor.id,
        ctx.now(),
        id,
      );
      audit(ctx, 'exception.apply', 'exception', id, {
        crewId: req.crew_id,
        amount: x.amount_kes,
        remittanceId: rec.remittance.id,
      });
    } else {
      run(
        ctx.db,
        `UPDATE exceptions SET status = 'dismissed', resolution = ?, resolved_by = ?, resolved_at = ? WHERE id = ?`,
        note.trim(),
        ctx.actor.id,
        ctx.now(),
        id,
      );
      audit(ctx, 'exception.dismiss', 'exception', id, { note: note.trim() });
    }
  });
  return listExceptions(ctx).find((e) => e.id === id) as ExceptionView;
}

export const openExceptionCount = (ctx: Ctx): number =>
  (
    get<{ n: number }>(ctx.db, `SELECT COUNT(*) AS n FROM exceptions WHERE status = 'open'`) as {
      n: number;
    }
  ).n;
