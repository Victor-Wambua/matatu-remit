import { createApp } from '../server/app.ts';
import { DEFAULT_CONFIG, type Config } from '../server/config.ts';
import { insert } from '../server/db/core.ts';
import type { Gateways } from '../server/domain/payRequests.ts';
import { createSimulator } from '../server/gateway/simulator.ts';
import { hashSecret } from '../server/lib/crypto.ts';
import { openFleet, type Fleet } from './helpers.ts';

export const TEST_CONFIG: Config = {
  ...DEFAULT_CONFIG,
  phoneHashKey: 'test-phone-key',
  pbkdf2Iterations: 1000,
  allowScenarios: true,
};
export const PIN = '246810';

/** A browser stand-in: keeps the session cookie and the CSRF token, and sends requests straight to the app. */
export class Client {
  cookie = '';
  csrf = '';
  private n = 0;
  constructor(private readonly app: ReturnType<typeof createApp>) {}

  async call(
    method: string,
    path: string,
    body?: unknown,
    headers: Record<string, string> = {},
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- test helper: JSON bodies are asserted field by field
  ): Promise<{ status: number; body: any; headers: Headers }> {
    const h: Record<string, string> = { ...headers };
    if (this.cookie) h.cookie = this.cookie;
    if (this.csrf && method !== 'GET') h['x-csrf-token'] = this.csrf;
    if (body !== undefined) h['content-type'] = 'application/json';
    if (method !== 'GET' && !('idempotency-key' in h) && !('Idempotency-Key' in h)) {
      this.n += 1;
      h['Idempotency-Key'] = `auto-key-${this.n}-${Math.random().toString(16).slice(2)}`;
    }
    const res = await this.app.request(`http://remit.test${path}`, {
      method,
      headers: { host: 'remit.test', ...h },
      ...(body === undefined
        ? {}
        : { body: typeof body === 'string' ? body : JSON.stringify(body) }),
    });
    for (const line of res.headers.getSetCookie?.() ?? []) {
      const pair = line.split(';')[0] as string;
      this.cookie = /Max-Age=0|expires=Thu, 01 Jan 1970/i.test(line) ? '' : pair;
    }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- same reason
    let parsed: any = null;
    try {
      parsed = await res.json();
    } catch {
      /* no body */
    }
    return { status: res.status, body: parsed, headers: res.headers };
  }
  get = (path: string) => this.call('GET', path);
  post = (path: string, body: unknown, headers?: Record<string, string>) =>
    this.call('POST', path, body, headers);

  async signIn(username: string, pin: string) {
    const r = await this.post('/api/auth/login', { username, pin });
    if (r.status === 200) this.csrf = r.body.data.csrf;
    return r;
  }
}

export interface Rig {
  f: Fleet;
  app: ReturnType<typeof createApp>;
  gateways: Gateways;
  config: Config;
  client: (username?: string, pin?: string) => Promise<Client>;
}

/** The two-vehicle fleet from `openFleet`, with an owner, a manager and logins for two crew members. */
export async function rig(over: Partial<Config> = {}): Promise<Rig> {
  const config: Config = { ...TEST_CONFIG, ...over };
  const f = await openFleet();
  const hash = await hashSecret(PIN, config.pbkdf2Iterations);
  const user = (id: number, username: string, role: string, crewId: number | null) =>
    insert(
      f.db,
      'INSERT INTO users (id, username, name, role, pin_hash, crew_id, created_at) VALUES (?,?,?,?,?,?,0)',
      id,
      username,
      `${username} user`,
      role,
      hash,
      crewId,
    );
  f.db.exec('DELETE FROM users');
  user(1, 'owner', 'owner', null);
  user(2, 'manager', 'manager', null);
  user(3, 'wanjala', 'crew', f.wanjala);
  user(4, 'akinyi', 'crew', f.akinyi);
  user(5, 'chebet', 'crew', f.chebet);
  const gateways: Gateways = {
    simulator: createSimulator({ now: f.clock.now }),
    gateway: createSimulator({ now: f.clock.now, cap: 1_000 }),
  };
  const app = createApp({ db: f.db, config, now: f.clock.now, gateways });
  return {
    f,
    app,
    gateways,
    config,
    client: async (username, pin = PIN) => {
      const c = new Client(app);
      if (username) {
        const r = await c.signIn(username, pin);
        if (r.status !== 200)
          throw new Error(`sign-in failed for ${username}: ${JSON.stringify(r.body)}`);
      }
      return c;
    },
  };
}
