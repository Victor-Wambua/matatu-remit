import type { Role } from '../shared/permissions.ts';
import { all, get, insert, run, tx } from './db/core.ts';
import type { Db } from './db/core.ts';
import type { Config } from './config.ts';
import type { Actor } from './domain/context.ts';
import { audit } from './domain/audit.ts';
import type { Ctx } from './domain/context.ts';
import { requirePerm } from './domain/guard.ts';
import { createCrew } from './domain/setup.ts';
import { conflict, tooMany, unauthorized, unprocessable } from './lib/errors.ts';
import { hashSecret, randomToken, safeEqual, sha256Hex, verifySecret } from './lib/crypto.ts';

export const COOKIE_NAME = 'remit_sid';

const MAX_FAILURES = 5;
const BASE_LOCK_MS = 30_000;
const MAX_LOCK_MS = 15 * 60_000;

/** A PIN is 6 to 12 digits. It is rate limited and locked out, never the only protection. */
export const isValidPin = (pin: unknown): pin is string =>
  typeof pin === 'string' && /^\d{6,12}$/.test(pin);

interface UserRow {
  id: number;
  username: string;
  name: string;
  role: Role;
  pin_hash: string;
  crew_id: number | null;
  active: number;
}

let dummyHash: Promise<string> | undefined;

export interface Session {
  token: string;
  csrf: string;
  actor: Actor;
}

/**
 * Check a username and PIN. After 5 wrong tries the account is locked for 30 seconds, doubling each
 * time up to 15 minutes. A wrong PIN and an unknown username look the same, in message and in time.
 */
export async function login(
  db: Db,
  config: Config,
  now: () => number,
  username: string,
  pin: string,
): Promise<Session> {
  const key = username.trim().toLowerCase();
  const attempts = get<{ failures: number; locked_until: number }>(
    db,
    'SELECT failures, locked_until FROM login_attempts WHERE username = ?',
    key,
  );
  if (attempts && attempts.locked_until > now()) {
    throw tooMany(
      `Too many wrong tries. Wait ${Math.ceil((attempts.locked_until - now()) / 1000)} seconds and try again.`,
      Math.ceil((attempts.locked_until - now()) / 1000),
    );
  }
  const user = get<UserRow>(
    db,
    'SELECT id, username, name, role, pin_hash, crew_id, active FROM users WHERE username = ?',
    key,
  );
  dummyHash ??= hashSecret('not-a-real-pin', config.pbkdf2Iterations);
  const ok = await verifySecret(pin, user ? user.pin_hash : await dummyHash);
  if (!user || !ok || user.active !== 1) {
    const failures = (attempts?.failures ?? 0) + 1;
    const lock =
      failures >= MAX_FAILURES
        ? Math.min(MAX_LOCK_MS, BASE_LOCK_MS * 2 ** (failures - MAX_FAILURES))
        : 0;
    run(
      db,
      `INSERT INTO login_attempts (username, failures, locked_until, updated_at) VALUES (?,?,?,?)
       ON CONFLICT(username) DO UPDATE SET failures = excluded.failures, locked_until = excluded.locked_until, updated_at = excluded.updated_at`,
      key,
      failures,
      lock ? now() + lock : 0,
      now(),
    );
    throw unauthorized('That username and PIN do not match.');
  }
  run(db, 'DELETE FROM login_attempts WHERE username = ?', key);
  const token = randomToken(32);
  const csrf = randomToken(24);
  const t = now();
  insert(
    db,
    'INSERT INTO sessions (token_hash, user_id, csrf_token, created_at, last_seen_at, expires_at) VALUES (?,?,?,?,?,?)',
    await sha256Hex(token),
    user.id,
    csrf,
    t,
    t,
    t + config.sessionTtlMs,
  );
  return { token, csrf, actor: actorFor(user) };
}

function actorFor(user: Pick<UserRow, 'id' | 'name' | 'role' | 'crew_id'>): Actor {
  return { id: user.id, name: user.name, role: user.role, crewId: user.crew_id };
}

export type LoadedSession =
  { actor: Actor; csrf: string; expiresAt: number; idleAt: number } | 'idle' | null;

/** Look a session up. Past its idle limit it is deleted and reported as `idle` so the page can say why. */
export async function loadSession(
  db: Db,
  config: Config,
  now: () => number,
  token: string | undefined,
): Promise<LoadedSession> {
  if (!token) return null;
  const hash = await sha256Hex(token);
  const row = get<UserRow & { csrf_token: string; last_seen_at: number; expires_at: number }>(
    db,
    `SELECT s.csrf_token, s.last_seen_at, s.expires_at, u.id, u.username, u.name, u.role, u.pin_hash, u.crew_id, u.active
       FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?`,
    hash,
  );
  if (!row) return null;
  const t = now();
  if (row.expires_at <= t || row.active !== 1) {
    run(db, 'DELETE FROM sessions WHERE token_hash = ?', hash);
    return null;
  }
  if (t - row.last_seen_at > config.idleTimeoutMs) {
    run(db, 'DELETE FROM sessions WHERE token_hash = ?', hash);
    return 'idle';
  }
  if (t - row.last_seen_at > 20_000)
    run(db, 'UPDATE sessions SET last_seen_at = ? WHERE token_hash = ?', t, hash);
  return {
    actor: actorFor(row),
    csrf: row.csrf_token,
    expiresAt: row.expires_at,
    idleAt: Math.max(t, row.last_seen_at) + config.idleTimeoutMs,
  };
}

export async function logout(db: Db, token: string | undefined): Promise<void> {
  if (token) run(db, 'DELETE FROM sessions WHERE token_hash = ?', await sha256Hex(token));
}

export const csrfOk = (sent: string | undefined, expected: string): boolean =>
  !!sent && safeEqual(sent, expected);

export interface NewCrewMember {
  name: string;
  phoneMasked: string | null;
  phoneHash: string | null;
  username: string;
  pin: string;
  /** A crew member's PIN hash can be supplied (the demo seed does, to avoid hashing at start-up). */
  pinHash?: string;
}

/**
 * Add a crew member and their login together, or neither. The PIN is checked and hashed before anything is written;
 * it is stored only as a salted slow hash.
 */
export async function createCrewMember(
  ctx: Ctx,
  config: Config,
  u: NewCrewMember,
): Promise<number> {
  requirePerm(ctx, 'setup.manage');
  if (!/^[a-z0-9]{2,40}$/.test(u.username))
    throw unprocessable('Use 2 to 40 lowercase letters or digits.', 'username');
  if (!u.pinHash && !isValidPin(u.pin))
    throw unprocessable('The PIN must be 6 to 12 digits.', 'pin');
  const pinHash = u.pinHash ?? (await hashSecret(u.pin, config.pbkdf2Iterations));
  return tx(ctx.db, () => {
    if (get(ctx.db, 'SELECT id FROM users WHERE username = ?', u.username))
      throw conflict('That username is taken.', 'duplicate_username');
    const crewId = createCrew(ctx, {
      name: u.name,
      phoneMasked: u.phoneMasked,
      phoneHash: u.phoneHash,
    });
    const id = insert(
      ctx.db,
      `INSERT INTO users (username, name, role, pin_hash, crew_id, created_at) VALUES (?,?,?,?,?,?)`,
      u.username,
      u.name,
      'crew',
      pinHash,
      crewId,
      ctx.now(),
    );
    audit(ctx, 'user.create', 'user', id, { username: u.username, role: 'crew' });
    return crewId;
  });
}

export function listLogins(
  db: Db,
): { id: number; username: string; name: string; role: Role; crewId: number | null }[] {
  return all<UserRow>(
    db,
    'SELECT id, username, name, role, pin_hash, crew_id, active FROM users WHERE active = 1 ORDER BY role, username',
  ).map((u) => ({ id: u.id, username: u.username, name: u.name, role: u.role, crewId: u.crew_id }));
}
