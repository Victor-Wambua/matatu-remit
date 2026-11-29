import './styles/tokens.css';
import './styles/base.css';
import './styles/app.css';
import './styles/print.css';
import { DEMO_PIN } from '../../server/seed/seed.ts';
import { SESSION_KEY, startDemo, type Demo } from './runtime/runtime.ts';
import { buildShell } from './shell.ts';
import { signInPage } from './pages/signin.ts';
import { dashboardPage } from './pages/dashboard.ts';
import { crewHomePage } from './pages/crewHome.ts';
import { payPage } from './pages/pay.ts';
import { costsPage } from './pages/costs.ts';
import { queriesPage } from './pages/queries.ts';
import { daysPage, dayPage } from './pages/days.ts';
import { approvalsPage } from './pages/approvals.ts';
import { weeksPage, weekPage, crewStatementPage } from './pages/weeks.ts';
import { setupPage } from './pages/setup.ts';
import { auditPage } from './pages/audit.ts';
import { morePage } from './pages/more.ts';
import { receiptPage } from './pages/receipt.ts';
import { ApiError, onSessionEnd } from './lib/api.ts';
import { h } from './lib/dom.ts';
import { route, start, type RenderResult } from './lib/router.ts';
import { clearLocal, current, restore } from './lib/session.ts';
import { showUpdateBanner, watchForUpdate } from './lib/swUpdate.ts';
import { S } from './strings.ts';
import { notice } from './lib/components.ts';
import { announce, clearToasts } from './lib/announce.ts';

const boot = document.getElementById('boot');
const mount = document.getElementById('app') as HTMLElement;

const hadSession = (): boolean => {
  try {
    return sessionStorage.getItem(SESSION_KEY) !== null;
  } catch {
    return false;
  }
};

async function main(): Promise<void> {
  // The sign-in page is painted at once and is small. The database engine (SQLite as WebAssembly, 337 KB gzip) is fetched only
  // when the visitor first touches the sign-in form, or at once when a session is being resumed. A failed start can be retried.
  let started: Promise<Demo> | null = null;
  const ensureDemo = (): Promise<Demo> => {
    const p = (started ??= startDemo());
    p.catch(() => {
      if (started === p) started = null;
    });
    return p;
  };
  let real: Demo | null = null;
  const demo: Demo = {
    persistence: () => real?.persistence() ?? 'saved',
    seededOn: '',
    pin: DEMO_PIN,
    reset: async () => (await ensureDemo()).reset(),
  };
  let signedOutReason: 'locked' | 'signed_out' | null = null;
  let sessionLive = false;
  const shell = buildShell(demo, () => showSignIn(null));
  mount.replaceChildren(shell.root);
  if (!hadSession()) {
    boot?.remove();
    showSignIn(null, false);
  }

  function showSignIn(reason: 'locked' | 'signed_out' | null, moveFocus = true): void {
    sessionLive = false;
    clearToasts();
    clearLocal();
    shell.root.querySelector('.frame')?.classList.add('no-nav');
    shell.root.querySelector('.nav')?.replaceChildren();
    shell.root.querySelector('.who')?.replaceChildren();
    shell.outlet.replaceChildren(signInPage(demo, () => void begin(), reason, ensureDemo));
    document.title = `${S.signin.title} · Matatu Remit`;
    // Not on the first paint: focus there would put the skip link behind the reader's starting point.
    if (moveFocus) (document.getElementById('page-title') as HTMLElement | null)?.focus();
  }

  onSessionEnd((reason) => {
    // Several requests can fail together when a session ends. The first one names the reason; the rest are ignored.
    if (!sessionLive) return;
    sessionLive = false;
    signedOutReason = reason;
    showSignIn(reason);
    announce(reason === 'locked' ? S.signin.locked : S.signin.signedOut);
  });

  async function begin(): Promise<void> {
    real ??= await ensureDemo();
    const me = await restore();
    if (!me) return showSignIn(signedOutReason);
    signedOutReason = null;
    sessionLive = true;
    shell.root.querySelector('.frame')?.classList.remove('no-nav');
    shell.mountAuthed();
    registerRoutes();
    location.hash = location.hash && location.hash !== '#/signin' ? location.hash : '#/';
    start(shell.outlet, {
      notFound: () => ({
        title: S.errors.notFound,
        node: h(
          'div',
          { class: 'stack' },
          h('h1', { id: 'page-title', tabindex: '-1' }, S.errors.notFound),
          h('a', { href: '#/' }, 'Go to the start'),
        ),
      }),
      after: (path) => {
        shell.setActive(path);
        const heading = document.getElementById('page-title');
        (heading ?? shell.outlet).focus();
        window.scrollTo(0, 0);
      },
    });
  }

  type Handler = (
    q: URLSearchParams,
    p: Record<string, string>,
  ) => Promise<RenderResult> | RenderResult;
  const wrap =
    (fn: Handler) =>
    async (c: {
      query: URLSearchParams;
      params: Record<string, string>;
    }): Promise<RenderResult | null> => {
      try {
        return await fn(c.query, c.params);
      } catch (e) {
        // The session ended while loading: the sign-in page is already showing, so leave it alone.
        if (e instanceof ApiError && e.status === 401) return null;
        return {
          title: S.errors.loadFailed,
          node: h(
            'div',
            { class: 'stack' },
            h('h1', { id: 'page-title', tabindex: '-1' }, S.errors.loadFailed),
            notice('bad', null, e instanceof Error ? e.message : S.errors.loadFailedHint),
            h(
              'button',
              { class: 'btn', type: 'button', onclick: () => location.reload() },
              S.common.retry,
            ),
          ),
        };
      }
    };

  let registered = false;
  const isCrew = () => current()?.user.role === 'crew';
  const isOwner = () => current()?.user.role === 'owner';
  const denied = (): RenderResult => ({
    title: S.errors.forbidden,
    node: h(
      'div',
      { class: 'stack' },
      h('h1', { id: 'page-title', tabindex: '-1' }, S.errors.forbidden),
      h('a', { href: '#/' }, 'Go to the start'),
    ),
  });
  function registerRoutes(): void {
    if (registered) return;
    registered = true;
    const staff = (fn: Handler) => wrap(async (q, p) => (isCrew() ? denied() : await fn(q, p)));
    const crew = (fn: Handler) => wrap(async (q, p) => (isCrew() ? await fn(q, p) : denied()));
    const owner = (fn: Handler) => wrap(async (q, p) => (isOwner() ? await fn(q, p) : denied()));
    const anyone = (fn: Handler) => wrap(fn);
    route(
      '/',
      anyone(() => (isCrew() ? crewHomePage() : dashboardPage())),
    );
    route(
      '/crew/:id',
      staff((_q, p) => crewHomePage(Number(p.id))),
    );
    route(
      '/days',
      staff(() => daysPage()),
    );
    route(
      '/day/:date',
      staff((_q, p) => dayPage(p.date ?? '')),
    );
    route(
      '/approvals',
      staff((q) => approvalsPage(q)),
    );
    route(
      '/weeks',
      staff(() => weeksPage()),
    );
    route(
      '/week/:end',
      anyone((_q, p) => weekPage(p.end ?? '')),
    );
    route(
      '/setup',
      owner((q) => setupPage(q)),
    );
    route(
      '/audit',
      staff((q) => auditPage(q)),
    );
    route(
      '/more',
      staff(() => morePage()),
    );
    route(
      '/receipt/:id',
      anyone((_q, p) => receiptPage(Number(p.id))),
    );
    route(
      '/pay',
      crew(() => payPage()),
    );
    route(
      '/costs',
      crew(() => costsPage()),
    );
    route(
      '/queries',
      crew(() => queriesPage()),
    );
    route(
      '/statement',
      crew(() => crewStatementPage()),
    );
  }

  if (hadSession()) {
    // A session from before a reload: the engine is needed at once to restore it.
    real = await ensureDemo();
    if (await restore()) {
      boot?.remove();
      await begin();
    } else if (boot?.isConnected) {
      boot.remove();
      showSignIn(null, false);
    }
  }

  if ('serviceWorker' in navigator && import.meta.env.PROD) {
    // The page may have finished loading while the demo database was starting, so do not wait for a `load` that already happened.
    const register = () =>
      navigator.serviceWorker
        .register(`${import.meta.env.BASE_URL}sw.js`)
        .then((registration) =>
          watchForUpdate(navigator.serviceWorker, registration, () => showUpdateBanner(document)),
        )
        .catch(() => undefined);
    if (document.readyState === 'complete') void register();
    else window.addEventListener('load', () => void register());
  }
}

main().catch((err: unknown) => {
  console.error(err);
  const message = `The demo could not start in this browser (${err instanceof Error ? err.message : 'unknown error'}). It needs a recent browser with WebAssembly. Try a private window if storage is blocked.`;
  mount.replaceChildren(
    h(
      'div',
      { class: 'boot', role: 'alert' },
      h('h1', null, 'Matatu Remit'),
      h('p', null, message),
    ),
  );
  boot?.remove();
});
