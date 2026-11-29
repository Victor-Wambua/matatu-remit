import type { Role } from '../../shared/permissions.ts';
import type { Demo } from './runtime/runtime.ts';
import { S } from './strings.ts';
import { announce, mountLive } from './lib/announce.ts';
import { button, confirmDialog } from './lib/components.ts';
import { h } from './lib/dom.ts';
import { parseHash } from './lib/router.ts';
import { current, signOut } from './lib/session.ts';

interface NavItem {
  href: string;
  label: string;
  /** Shown in the phone bottom bar. The rest sit under More. */
  primary?: boolean;
  match?: (path: string) => boolean;
}

const startsWith =
  (...prefixes: string[]) =>
  (p: string) =>
    prefixes.some((x) => p.startsWith(x));

const STAFF: NavItem[] = [
  {
    href: '/',
    label: S.nav.today,
    primary: true,
    match: (p) => p === '/' || p.startsWith('/crew/'),
  },
  { href: '/days', label: S.nav.days, primary: true, match: startsWith('/days', '/day/') },
  { href: '/approvals', label: S.nav.approvals, primary: true, match: startsWith('/approvals') },
  { href: '/weeks', label: S.nav.statements, primary: true, match: startsWith('/weeks', '/week/') },
  { href: '/setup', label: S.nav.setup, match: startsWith('/setup') },
  { href: '/audit', label: S.nav.audit, match: startsWith('/audit') },
];

const CREW: NavItem[] = [
  {
    href: '/',
    label: S.nav.crewToday,
    primary: true,
    match: (p) => p === '/' || p.startsWith('/pay') || p.startsWith('/receipt'),
  },
  { href: '/costs', label: S.nav.costs, primary: true, match: startsWith('/costs') },
  {
    href: '/statement',
    label: S.nav.statement,
    primary: true,
    match: startsWith('/statement', '/week/'),
  },
  { href: '/queries', label: S.nav.queries, primary: true, match: startsWith('/queries') },
];

export const navFor = (r: Role): NavItem[] =>
  r === 'crew' ? CREW : r === 'owner' ? STAFF : STAFF.filter((i) => i.href !== '/setup');

export interface Shell {
  root: HTMLElement;
  outlet: HTMLElement;
  setActive: (path: string) => void;
  mountAuthed: () => void;
}

export function buildShell(demo: Demo, onSignedOut: () => void): Shell {
  const root = h('div', { class: 'app' });
  const outlet = h('main', { id: 'main', tabindex: '-1' });
  const nav = h('nav', { class: 'nav no-print', 'aria-label': S.nav.label });
  const who = h('div', { class: 'who' });
  const frame = h('div', { class: 'frame' }, nav, outlet);

  // One line on a phone: a short statement and a Details button. The full text, the guided path, Reset demo and the source link are inside.
  const details = h(
    'div',
    { id: 'demo-details', class: 'try-panel', hidden: true },
    h('p', null, S.demo.statement),
    h('p', null, h('strong', null, S.demo.tryTitle)),
    h('ol', null, ...S.demo.steps.map((step) => h('li', null, step))),
    h(
      'div',
      { class: 'cluster' },
      button(S.demo.reset, {
        small: true,
        onclick: () =>
          confirmDialog(
            S.demo.resetConfirmTitle,
            [h('p', null, S.demo.resetConfirmBody)],
            S.demo.reset,
            () => demo.reset(),
            true,
          ),
      }),
      h('a', { href: 'https://github.com/Victor-Wambua/matatu-remit' }, S.footer.source),
    ),
  );
  const toggle = h(
    'button',
    {
      type: 'button',
      class: 'btn btn--small',
      'aria-expanded': 'false',
      'aria-controls': 'demo-details',
      onclick: () => {
        const open = toggle.getAttribute('aria-expanded') !== 'true';
        toggle.setAttribute('aria-expanded', String(open));
        details.hidden = !open;
      },
    },
    S.demo.detailsLabel,
  );
  const demoBar = h(
    'aside',
    { class: 'demo-bar no-print', 'aria-label': 'About this demo' },
    h(
      'div',
      { class: 'demo-line' },
      h('p', null, h('strong', null, 'Demo. '), S.demo.short),
      toggle,
    ),
    details,
  );

  const top = h(
    'header',
    { class: 'top' },
    h('a', { class: 'wordmark', href: '#/' }, 'Matatu ', h('span', null, 'Remit')),
    who,
  );
  const foot = h(
    'footer',
    { class: 'foot' },
    h('p', null, S.footer.line),
    h('p', null, S.footer.privacy),
    h('p', { class: 'no-print' }, h('span', { id: 'persist-note' }, '')),
  );

  root.append(
    h(
      'a',
      {
        class: 'skip',
        href: '#main',
        onclick: (e: Event) => {
          e.preventDefault();
          outlet.focus();
        },
      },
      'Skip to content',
    ),
    demoBar,
    top,
    frame,
    foot,
  );
  mountLive(root);

  const note = foot.querySelector('#persist-note') as HTMLElement;
  setInterval(() => {
    note.textContent = demo.persistence() === 'memory' ? S.demo.notSaved : '';
  }, 4000);

  // The phone navigation bar can grow (large text wraps its items), so the page keeps clear of it by its real height.
  if (typeof ResizeObserver !== 'undefined') {
    new ResizeObserver(() => {
      const fixed = getComputedStyle(nav).position === 'fixed';
      document.documentElement.style.setProperty(
        '--nav-h',
        fixed ? `${nav.offsetHeight}px` : '0px',
      );
    }).observe(nav);
  }

  function mountAuthed(): void {
    const me = current();
    if (!me) return;
    who.replaceChildren(
      h('span', null, h('strong', null, me.user.name), ' · ', S.roles[me.user.role]),
      button(S.top.signOut, {
        small: true,
        onclick: async () => {
          await signOut();
          announce('Signed out.');
          onSignedOut();
        },
      }),
    );
    const items = navFor(me.user.role);
    const primary = items.filter((i) => i.primary);
    const more = items.filter((i) => !i.primary);
    const li = (i: NavItem, cls = '') =>
      h('li', { class: cls }, h('a', { href: `#${i.href}`, 'data-path': i.href }, i.label));
    const list = h('ul', null);
    for (const i of primary) list.append(li(i));
    if (more.length) {
      list.append(li({ href: '/more', label: S.nav.more }, 'more-only'));
      list.append(h('li', { class: 'nav-group', 'aria-hidden': 'true' }, S.nav.manage));
      for (const i of more) list.append(li(i, 'desktop-only'));
    }
    // On desktop the "More" entry is replaced by the full list; on phones the extra items live on the More page.
    nav.replaceChildren(list);
  }

  function setActive(path: string): void {
    const me = current();
    if (!me) return;
    const items = [
      ...navFor(me.user.role),
      { href: '/more', label: S.nav.more, match: (p: string) => p === '/more' } as NavItem,
    ];
    for (const a of nav.querySelectorAll('a')) {
      const href = a.getAttribute('data-path') ?? '';
      const item = items.find((i) => i.href === href);
      const active = item?.match ? item.match(path) : parseHash().path === href;
      if (active) a.setAttribute('aria-current', 'page');
      else a.removeAttribute('aria-current');
    }
  }

  return { root, outlet, setActive, mountAuthed };
}
