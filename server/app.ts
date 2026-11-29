import { Hono } from 'hono/tiny';
import type { Context, MiddlewareHandler } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { can, type Permission } from '../shared/permissions.ts';
import { maskPhone, normalisePhone } from '../shared/phone.ts';
import { nairobiDate } from '../shared/time.ts';
import {
  COOKIE_NAME,
  createCrewMember,
  csrfOk,
  listLogins,
  loadSession,
  login,
  logout,
} from './auth.ts';
import type { Config } from './config.ts';
import { get } from './db/core.ts';
import type { Db } from './db/core.ts';
import { verifyBooks } from './domain/books.ts';
import { closeDay, closeThrough } from './domain/close.ts';
import type { Ctx } from './domain/context.ts';
import {
  decideDeduction,
  listDeductions,
  submitDeduction,
  DEDUCTION_KINDS,
} from './domain/deductions.ts';
import { createWaiver, listDisputes, raiseDispute, resolveDispute } from './domain/disputes.ts';
import { listExceptions, resolveException } from './domain/exceptions.ts';
import { trialBalance } from './domain/journal.ts';
import {
  createPayRequest,
  listPayRequests,
  refreshPayRequest,
  type Gateways,
} from './domain/payRequests.ts';
import { receiptView, recordRemittance } from './domain/remit.ts';
import { auditLog, crewHome, dashboard, dayDetail, daysView, setupView } from './domain/reports.ts';
import {
  addGarageSpell,
  addHoliday,
  assignCrew,
  changeTarget,
  createVehicle,
  endAssignment,
  endGarageSpell,
  reduceDay,
  removeHoliday,
  setOffDays,
  setRules,
} from './domain/setup.ts';
import { reopenWeek, settleWeek, weekList, weekStatement } from './domain/weeks.ts';
import { hmacHex, randomHex, sha256Hex } from './lib/crypto.ts';
import { badRequest, conflict, forbidden, HttpError, unauthorized } from './lib/errors.ts';
import * as v from './lib/validate.ts';

export interface AppDeps {
  db: Db;
  config: Config;
  now?: () => number;
  gateways?: Gateways;
}

type Env = {
  Variables: {
    ctx: Ctx;
    csrf: string;
    text: string;
    requestId: string;
    sessionState: 'ok' | 'idle' | 'none';
  };
};
type C = Context<Env>;

const MAX_BODY = 1_048_576;
const CSP = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "style-src 'self'",
  "img-src 'self' data:",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join('; ');

export function createApp({ db, config, now = Date.now, gateways = {} }: AppDeps) {
  const app = new Hono<Env>();
  const hashPhone = (p: string) => hmacHex(config.phoneHashKey, p);
  const running = new Map<string, Promise<void>>();

  app.use('*', async (c, next) => {
    const requestId = c.req.header('x-request-id') ?? randomHex(6);
    c.header('X-Request-Id', requestId);
    c.set('requestId', requestId);
    c.set('text', '');
    await next();
    c.header('Content-Security-Policy', CSP);
    c.header('X-Content-Type-Options', 'nosniff');
    c.header('Referrer-Policy', 'no-referrer');
    c.header('X-Frame-Options', 'DENY');
    c.header('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    c.header('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
    c.header('Cache-Control', 'no-store');
  });

  // Cookie auth, so a state-changing request must come from this origin and echo the CSRF token.
  app.use('/api/*', async (c, next) => {
    const method = c.req.method;
    const mutating = !['GET', 'HEAD', 'OPTIONS'].includes(method);
    if (mutating) {
      const origin = c.req.header('origin');
      const host = c.req.header('host');
      if (origin) {
        let originHost = '';
        try {
          originHost = new URL(origin).host;
        } catch {
          /* rejected below */
        }
        if (!host || originHost !== host) throw forbidden('That request came from another site.');
      }
      const len = Number(c.req.header('content-length') ?? 0);
      if (len > MAX_BODY) throw new HttpError(413, 'too_large', 'That request is too large.');
      const text = await c.req.text();
      if (text.length > MAX_BODY)
        throw new HttpError(413, 'too_large', 'That request is too large.');
      c.set('text', text);
    }
    const session = await loadSession(db, config, now, getCookie(c, COOKIE_NAME));
    const requestId = c.get('requestId');
    if (session && session !== 'idle') {
      c.set('ctx', { db, now, actor: session.actor, requestId });
      c.set('csrf', session.csrf);
      c.set('sessionState', 'ok');
      if (mutating && !csrfOk(c.req.header('x-csrf-token'), session.csrf))
        throw forbidden('Your page is out of date. Reload and try again.');
    } else {
      c.set('sessionState', session === 'idle' ? 'idle' : 'none');
    }
    await next();
  });

  const ctxOf = (c: C): Ctx => {
    const ctx = c.get('ctx') as Ctx | undefined;
    if (!ctx) {
      if (c.get('sessionState') === 'idle') {
        deleteCookie(c, COOKIE_NAME, { path: '/' });
        throw new HttpError(
          401,
          'session_locked',
          'You were signed out after a few minutes of no activity. Sign in again.',
        );
      }
      throw unauthorized();
    }
    return ctx;
  };
  /** The route-level role check. The domain code checks again, so a route that forgot this still cannot act. */
  const perm =
    (p: Permission): MiddlewareHandler<Env> =>
    async (c, next) => {
      const ctx = ctxOf(c);
      if (!can(ctx.actor.role, p)) throw forbidden(`Your role (${ctx.actor.role}) cannot do that.`);
      await next();
    };
  const json = (c: C): Record<string, unknown> => {
    try {
      return v.asObject(JSON.parse(c.get('text') || 'null'));
    } catch (e) {
      if (e instanceof HttpError) throw e;
      throw badRequest('Send a JSON object.');
    }
  };

  /**
   * Every create needs an Idempotency-Key. The same key with the same body returns the first answer and does nothing
   * again; the same key with a different body is refused. Concurrent repeats wait for the first to finish.
   */
  const idem: MiddlewareHandler<Env> = async (c, next) => {
    const ctx = ctxOf(c);
    const key = c.req.header('idempotency-key') ?? '';
    if (!/^[\x21-\x7e]{8,128}$/.test(key))
      throw badRequest(
        'Send an Idempotency-Key header of 8 to 128 characters.',
        undefined,
        'idempotency_key_required',
      );
    const scope = `${ctx.actor.id}|${c.req.method} ${c.req.path}`;
    const hash = await sha256Hex(c.get('text'));
    const id = `${scope}|${key}`;
    const prior = running.get(id);
    if (prior) await prior.catch(() => undefined);
    const stored = get<{ request_hash: string; status: number; response: string }>(
      db,
      'SELECT request_hash, status, response FROM idempotency_keys WHERE key = ? AND scope = ?',
      key,
      scope,
    );
    if (stored) {
      if (stored.request_hash !== hash)
        throw conflict(
          'That Idempotency-Key was already used for a different request.',
          'idempotency_conflict',
        );
      return new Response(stored.response, {
        status: stored.status,
        headers: { 'Content-Type': 'application/json', 'Idempotent-Replayed': 'true' },
      });
    }
    let release: () => void = () => undefined;
    running.set(id, new Promise<void>((r) => (release = r)));
    try {
      await next();
      const res = c.res;
      if (res.status >= 200 && res.status < 300) {
        const body = await res.clone().text();
        db.prepare(
          'INSERT OR IGNORE INTO idempotency_keys (key, scope, request_hash, status, response, created_at) VALUES (?,?,?,?,?,?)',
        ).run(key, scope, hash, res.status, body, now());
      }
    } finally {
      running.delete(id);
      release();
    }
    return undefined;
  };

  const keyOf = (c: C): string => c.req.header('idempotency-key') as string;
  const idParam = (c: C, name = 'id'): number => v.id(c.req.param(name), name);
  const dateParam = (c: C, name: string): string => v.date({ d: c.req.param(name) }, 'd');

  // ---- auth -----------------------------------------------------------------------------------
  app.get('/api/health', (c) => c.json({ ok: true }));

  app.post('/api/auth/login', async (c) => {
    const body = json(c);
    v.only(body, ['username', 'pin']);
    const username = v.str(body, 'username', { max: 40 });
    const pin = typeof body.pin === 'string' ? body.pin : '';
    const s = await login(db, config, now, username, pin);
    setCookie(c, COOKIE_NAME, s.token, {
      httpOnly: true,
      secure: true,
      sameSite: 'Strict',
      path: '/',
      maxAge: Math.floor(config.sessionTtlMs / 1000),
    });
    db.prepare(
      `INSERT INTO audit_log (at, actor_id, actor_name, actor_role, action, entity, entity_id, request_id) VALUES (?,?,?,?,?,?,?,?)`,
    ).run(
      now(),
      s.actor.id,
      s.actor.name,
      s.actor.role,
      'auth.login',
      'user',
      String(s.actor.id),
      'login',
    );
    return c.json({ data: { csrf: s.csrf, user: publicUser(s.actor) } });
  });

  app.post('/api/auth/logout', async (c) => {
    await logout(db, getCookie(c, COOKIE_NAME));
    deleteCookie(c, COOKIE_NAME, { path: '/' });
    return c.json({ data: { ok: true } });
  });

  app.get('/api/auth/me', (c) => {
    const ctx = ctxOf(c);
    return c.json({
      data: {
        csrf: c.get('csrf'),
        user: publicUser(ctx.actor),
        today: nairobiDate(now()),
        demo: config.demo,
        allowScenarios: config.allowScenarios,
        idleTimeoutMs: config.idleTimeoutMs,
      },
    });
  });

  // ---- staff reads ----------------------------------------------------------------------------
  app.get('/api/dashboard', perm('fleet.view'), (c) => c.json({ data: dashboard(ctxOf(c)) }));
  app.get('/api/setup', perm('fleet.view'), (c) => c.json({ data: setupView(ctxOf(c)) }));
  app.get('/api/days', perm('fleet.view'), (c) => c.json({ data: daysView(ctxOf(c)) }));
  app.get('/api/days/:date', perm('fleet.view'), (c) =>
    c.json({ data: dayDetail(ctxOf(c), dateParam(c, 'date')) }),
  );
  app.get('/api/crews/:id/home', perm('fleet.view'), (c) =>
    c.json({ data: crewHome(ctxOf(c), idParam(c)) }),
  );
  app.get('/api/audit', perm('audit.view'), (c) => {
    const before = c.req.query('before');
    const action = c.req.query('action');
    return c.json({
      data: auditLog(ctxOf(c), {
        ...(before ? { before: v.id(before, 'before') } : {}),
        ...(action ? { action } : {}),
        limit: 50,
      }),
    });
  });
  app.get('/api/books', perm('audit.view'), (c) =>
    c.json({ data: { checks: verifyBooks(db), trialBalance: trialBalance(db) } }),
  );
  app.get('/api/logins', perm('setup.manage'), (c) => c.json({ data: listLogins(db) }));

  // ---- days -----------------------------------------------------------------------------------
  app.post('/api/days/close', perm('day.close'), idem, (c) => {
    const b = json(c);
    v.only(b, ['early', 'through']);
    const ctx = ctxOf(c);
    const early = b.early === true;
    if (b.through !== undefined) {
      const through = v.date(b, 'through');
      return c.json({ data: closeThrough(ctx, through, { early }) });
    }
    return c.json({ data: [closeDay(ctx, { early })] });
  });

  // ---- remittances ----------------------------------------------------------------------------
  app.post('/api/remittances/cash', perm('cash.record'), idem, (c) => {
    const b = json(c);
    v.only(b, ['crewId', 'amountKes', 'note']);
    const r = recordRemittance(ctxOf(c), {
      crewId: v.id(b.crewId, 'crewId'),
      amountKes: v.kes(b, 'amountKes'),
      method: 'cash',
      sourceRef: `cash:${keyOf(c)}`,
      receivedAt: now(),
      note: v.str(b, 'note', { optional: true, max: 120 }),
    });
    return c.json(
      {
        data: { id: r.remittance.id, receiptNo: r.receiptNo, creditDate: r.remittance.credit_date },
      },
      201,
    );
  });
  app.get('/api/receipts/:id', (c) => c.json({ data: receiptView(ctxOf(c), idParam(c)) }));

  // ---- deductions -----------------------------------------------------------------------------
  app.get('/api/deductions', (c) => {
    const s = c.req.query('status');
    return c.json({
      data: listDeductions(
        ctxOf(c),
        s === 'pending' || s === 'approved' || s === 'rejected' ? { status: s } : {},
      ),
    });
  });
  app.post('/api/deductions', perm('crew.self'), idem, (c) => {
    const b = json(c);
    v.only(b, ['forDate', 'kind', 'amountKes', 'reason', 'slipNo']);
    const id = submitDeduction(ctxOf(c), {
      forDate: v.date(b, 'forDate'),
      kind: v.oneOf(b, 'kind', DEDUCTION_KINDS),
      amountKes: v.kes(b, 'amountKes', { max: 100_000 }),
      reason: v.str(b, 'reason', { min: 3, max: 200 }),
      slipNo: v.str(b, 'slipNo', { optional: true, max: 40 }),
    });
    return c.json({ data: { id } }, 201);
  });
  app.post('/api/deductions/:id/decide', perm('deduction.decide'), idem, (c) => {
    const b = json(c);
    v.only(b, ['decision', 'note']);
    return c.json({
      data: decideDeduction(
        ctxOf(c),
        idParam(c),
        v.oneOf(b, 'decision', ['approve', 'reject'] as const),
        v.str(b, 'note', { optional: true, max: 200 }),
      ),
    });
  });

  // ---- disputes, waivers ----------------------------------------------------------------------
  app.get('/api/disputes', (c) => {
    const s = c.req.query('status');
    return c.json({
      data: listDisputes(ctxOf(c), s === 'open' || s === 'resolved' ? { status: s } : {}),
    });
  });
  app.post('/api/disputes', perm('crew.self'), idem, (c) => {
    const b = json(c);
    v.only(b, ['forDate', 'text']);
    const id = raiseDispute(ctxOf(c), v.date(b, 'forDate'), v.str(b, 'text', { min: 3, max: 400 }));
    return c.json({ data: { id } }, 201);
  });
  app.post('/api/disputes/:id/resolve', perm('dispute.resolve'), idem, (c) => {
    const b = json(c);
    v.only(b, ['adjustmentKes', 'note']);
    const amount = b.adjustmentKes;
    if (typeof amount !== 'number' || !Number.isInteger(amount))
      throw badRequest('Enter a whole number of shillings, or 0 for no change.', 'adjustmentKes');
    return c.json({
      data: resolveDispute(ctxOf(c), idParam(c), amount, v.str(b, 'note', { min: 3, max: 400 })),
    });
  });
  app.post('/api/waivers', perm('waiver.create'), idem, (c) => {
    const b = json(c);
    v.only(b, ['crewId', 'amountKes', 'reason', 'forDate']);
    const id = createWaiver(ctxOf(c), {
      crewId: v.id(b.crewId, 'crewId'),
      amountKes: v.kes(b, 'amountKes'),
      reason: v.str(b, 'reason', { min: 3, max: 400 }),
      ...(b.forDate === undefined || b.forDate === '' ? {} : { forDate: v.date(b, 'forDate') }),
    });
    return c.json({ data: { id } }, 201);
  });

  // ---- exceptions -----------------------------------------------------------------------------
  app.get('/api/exceptions', perm('exception.resolve'), (c) =>
    c.json({ data: listExceptions(ctxOf(c)) }),
  );
  app.post('/api/exceptions/:id/resolve', perm('exception.resolve'), idem, (c) => {
    const b = json(c);
    v.only(b, ['action', 'note']);
    return c.json({
      data: resolveException(
        ctxOf(c),
        idParam(c),
        v.oneOf(b, 'action', ['apply', 'dismiss'] as const),
        v.str(b, 'note', { min: 3, max: 400 }),
      ),
    });
  });

  // ---- weeks ----------------------------------------------------------------------------------
  app.get('/api/weeks', perm('statement.view'), (c) => c.json({ data: weekList(ctxOf(c)) }));
  app.get('/api/weeks/:end', async (c) =>
    c.json({ data: await weekStatement(ctxOf(c), dateParam(c, 'end')) }),
  );
  app.post('/api/weeks/:end/settle', perm('week.settle'), idem, async (c) =>
    c.json({ data: await settleWeek(ctxOf(c), dateParam(c, 'end')) }),
  );
  app.post('/api/weeks/:end/reopen', perm('week.reopen'), idem, async (c) => {
    const b = json(c);
    v.only(b, ['reason']);
    return c.json({
      data: await reopenWeek(
        ctxOf(c),
        dateParam(c, 'end'),
        v.str(b, 'reason', { min: 3, max: 200 }),
      ),
    });
  });

  // ---- the crew member's own home -------------------------------------------------------------
  app.get('/api/me/home', perm('crew.self'), (c) => c.json({ data: crewHome(ctxOf(c)) }));

  // ---- set up (owner) -------------------------------------------------------------------------
  const offDays = (b: Record<string, unknown>): number[] => {
    if (
      !Array.isArray(b.offDays) ||
      b.offDays.some((d) => !Number.isInteger(d) || (d as number) < 0 || (d as number) > 6)
    )
      throw badRequest('Choose off days from Sunday to Saturday.', 'offDays');
    return [...new Set(b.offDays as number[])];
  };
  app.post('/api/vehicles', perm('setup.manage'), idem, (c) => {
    const b = json(c);
    v.only(b, ['plate', 'route', 'kind', 'capacity', 'offDays', 'targetKes', 'effectiveFrom']);
    const id = createVehicle(ctxOf(c), {
      plate: v.str(b, 'plate', { min: 4, max: 12 }),
      route: v.str(b, 'route', { max: 60 }),
      kind: v.oneOf(b, 'kind', ['matatu', 'bus', 'van'] as const),
      capacity: v.int(b, 'capacity', 1, 80),
      offDays: offDays(b),
      targetKes: v.kes(b, 'targetKes', { max: 1_000_000 }),
      effectiveFrom: v.date(b, 'effectiveFrom'),
    });
    return c.json({ data: { id } }, 201);
  });
  app.post('/api/vehicles/:id/target', perm('target.change'), idem, (c) => {
    const b = json(c);
    v.only(b, ['effectiveFrom', 'amountKes', 'reason']);
    const id = changeTarget(ctxOf(c), {
      vehicleId: idParam(c),
      effectiveFrom: v.date(b, 'effectiveFrom'),
      amountKes: v.kes(b, 'amountKes', { max: 1_000_000 }),
      reason: v.str(b, 'reason', { min: 3, max: 200 }),
    });
    return c.json({ data: { id } }, 201);
  });
  app.post('/api/vehicles/:id/off-days', perm('setup.manage'), (c) => {
    const b = json(c);
    v.only(b, ['offDays']);
    setOffDays(ctxOf(c), idParam(c), offDays(b));
    return c.json({ data: { ok: true } });
  });
  app.post('/api/vehicles/:id/garage', perm('setup.manage'), idem, (c) => {
    const b = json(c);
    v.only(b, ['from', 'to', 'reason']);
    const id = addGarageSpell(ctxOf(c), {
      vehicleId: idParam(c),
      from: v.date(b, 'from'),
      to: v.date(b, 'to'),
      reason: v.str(b, 'reason', { min: 3, max: 200 }),
    });
    return c.json({ data: { id } }, 201);
  });
  app.post('/api/garage/:id/end', perm('setup.manage'), (c) => {
    const b = json(c);
    v.only(b, ['backOn']);
    endGarageSpell(ctxOf(c), idParam(c), v.date(b, 'backOn'));
    return c.json({ data: { ok: true } });
  });
  app.post('/api/vehicles/:id/reduce', perm('setup.manage'), idem, (c) => {
    const b = json(c);
    v.only(b, ['date', 'reducedKes', 'reason']);
    const id = reduceDay(ctxOf(c), {
      vehicleId: idParam(c),
      date: v.date(b, 'date'),
      reducedKes: v.kes(b, 'reducedKes', { min: 0, max: 1_000_000 }),
      reason: v.str(b, 'reason', { min: 3, max: 200 }),
    });
    return c.json({ data: { id } }, 201);
  });
  app.post('/api/crews', perm('setup.manage'), idem, async (c) => {
    const b = json(c);
    v.only(b, ['name', 'phone', 'username', 'pin']);
    const ctx = ctxOf(c);
    const phoneRaw = v.str(b, 'phone', { optional: true, max: 20 });
    const phone = phoneRaw ? normalisePhone(phoneRaw) : null;
    if (phoneRaw && !phone)
      throw badRequest('Enter a Safaricom number like 0712 345 678.', 'phone');
    const name = v.str(b, 'name', { max: 80 });
    const username = v.str(b, 'username', { max: 40 }).toLowerCase();
    const pin = typeof b.pin === 'string' ? b.pin : '';
    const crewId = await createCrewMember(ctx, config, {
      name,
      phoneMasked: phone ? maskPhone(phone) : null,
      phoneHash: phone ? await hashPhone(phone) : null,
      username,
      pin,
    });
    return c.json({ data: { id: crewId } }, 201);
  });
  app.post('/api/assignments', perm('setup.manage'), idem, (c) => {
    const b = json(c);
    v.only(b, ['crewId', 'vehicleId', 'role', 'shareBp', 'startDate']);
    const id = assignCrew(ctxOf(c), {
      crewId: v.id(b.crewId, 'crewId'),
      vehicleId: v.id(b.vehicleId, 'vehicleId'),
      role: v.oneOf(b, 'role', ['driver', 'conductor'] as const),
      shareBp: v.int(b, 'shareBp', 0, 10_000),
      startDate: v.date(b, 'startDate'),
    });
    return c.json({ data: { id } }, 201);
  });
  app.post('/api/assignments/:id/end', perm('setup.manage'), (c) => {
    const b = json(c);
    v.only(b, ['lastDay']);
    endAssignment(ctxOf(c), idParam(c), v.date(b, 'lastDay'));
    return c.json({ data: { ok: true } });
  });
  app.post('/api/calendar', perm('setup.manage'), idem, (c) => {
    const b = json(c);
    v.only(b, ['date', 'label']);
    addHoliday(ctxOf(c), v.date(b, 'date'), v.str(b, 'label', { max: 60 }));
    return c.json({ data: { ok: true } }, 201);
  });
  app.post('/api/calendar/remove', perm('setup.manage'), (c) => {
    const b = json(c);
    v.only(b, ['date']);
    removeHoliday(ctxOf(c), v.date(b, 'date'));
    return c.json({ data: { ok: true } });
  });
  app.post('/api/rules', perm('setup.manage'), (c) => {
    const b = json(c);
    v.only(b, ['cutoffMin', 'carry', 'capKes', 'settlementDow']);
    const kind = v.oneOf(b, 'carry', ['full', 'cap', 'forgive'] as const);
    setRules(ctxOf(c), {
      cutoffMin: v.int(b, 'cutoffMin', 0, 1439),
      carry:
        kind === 'cap'
          ? { kind, capKes: v.kes(b, 'capKes', { min: 0, max: 1_000_000 }) }
          : { kind },
      settlementDow: v.int(b, 'settlementDow', 0, 6),
    });
    return c.json({ data: { ok: true } });
  });

  // ---- paying by prompt -----------------------------------------------------------------------
  app.get('/api/pay/options', perm('crew.self'), (c) => {
    ctxOf(c);
    return c.json({
      data: { providers: Object.keys(gateways), allowScenarios: config.allowScenarios },
    });
  });
  app.get('/api/pay/requests', perm('crew.self'), (c) =>
    c.json({ data: listPayRequests(ctxOf(c)) }),
  );
  app.post('/api/pay/requests', perm('crew.self'), idem, async (c) => {
    const b = json(c);
    v.only(b, ['amountKes', 'phone', 'provider', 'scenario', 'sandboxAcknowledged']);
    const view = await createPayRequest(ctxOf(c), gateways, config.allowScenarios, {
      amountKes: v.kes(b, 'amountKes'),
      phone: v.str(b, 'phone', { max: 20 }),
      provider: v.oneOf(b, 'provider', ['simulator', 'gateway', 'sandbox'] as const),
      ...(b.scenario === undefined ? {} : { scenario: v.str(b, 'scenario', { max: 40 }) }),
      idempotencyKey: keyOf(c),
      sandboxAcknowledged: b.sandboxAcknowledged === true,
    });
    return c.json({ data: view }, 202);
  });
  app.get('/api/pay/requests/:id', perm('crew.self'), async (c) =>
    c.json({ data: await refreshPayRequest(ctxOf(c), gateways, c.req.param('id')) }),
  );

  app.notFound((c) =>
    c.json({ error: { code: 'not_found', message: 'There is nothing at that address.' } }, 404),
  );

  app.onError((err, c) => {
    if (err instanceof HttpError) {
      const retry = (err as HttpError & { retryAfterSeconds?: number }).retryAfterSeconds;
      if (retry) c.header('Retry-After', String(retry));
      return c.json(
        {
          error: {
            code: err.code,
            message: err.message,
            ...(err.field ? { field: err.field } : {}),
          },
        },
        err.status as 400,
      );
    }
    const msg = err instanceof Error ? err.message : 'unknown';
    // Database constraint failures are our own rules refusing a write: say so without internals.
    if (
      /append-only|exceed|date order|cannot change|cannot be deleted|CHECK constraint|UNIQUE constraint/.test(
        msg,
      )
    )
      return c.json(
        {
          error: {
            code: 'rule_violation',
            message: 'That change would break a money rule, so it was not made.',
          },
        },
        409,
      );
    console.error(
      JSON.stringify({
        level: 'error',
        requestId: c.get('requestId'),
        path: c.req.path,
        message: msg.slice(0, 200),
      }),
    );
    return c.json(
      {
        error: {
          code: 'internal',
          message: 'Something went wrong on our side. Nothing was saved. Try again.',
        },
      },
      500,
    );
  });

  return app;
}

function publicUser(a: { id: number | null; name: string; role: string; crewId: number | null }) {
  return { id: a.id, name: a.name, role: a.role, crewId: a.crewId };
}
