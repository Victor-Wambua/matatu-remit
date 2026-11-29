import { DEMO_ACCOUNTS, type Demo } from '../runtime/runtime.ts';
import { ApiError } from '../lib/api.ts';
import { announce } from '../lib/announce.ts';
import { button, notice } from '../lib/components.ts';
import { h, nextId } from '../lib/dom.ts';
import { signIn } from '../lib/session.ts';
import { S } from '../strings.ts';

const LABELS: Record<(typeof DEMO_ACCOUNTS)[number], string> = {
  owner: 'Owner: Njeri Kamau',
  manager: 'Manager: Kevin Mutiso',
  david: 'Driver: David Njoroge',
  grace: 'Driver, day shift: Grace Wanjiru',
  esther: 'Conductor: Esther Atieno',
};

/** The sign-in page is painted at once; the demo's database finishes starting behind it and signing in waits for that. */
export function signInPage(
  demo: Demo,
  onDone: () => void,
  reason: 'locked' | 'signed_out' | null,
  ready: () => Promise<unknown>,
): HTMLElement {
  const ids = { user: nextId('user'), pin: nextId('pin') };
  const user = h('input', {
    id: ids.user,
    name: 'username',
    type: 'text',
    autocomplete: 'username',
    autocapitalize: 'off',
    spellcheck: 'false',
    enterkeyhint: 'next',
    'aria-describedby': `${ids.user}-err`,
  });
  const pin = h('input', {
    id: ids.pin,
    name: 'pin',
    type: 'password',
    inputmode: 'numeric',
    autocomplete: 'current-password',
    enterkeyhint: 'go',
    'aria-describedby': `${ids.pin}-hint ${ids.pin}-err`,
  });
  const userErr = h('p', { id: `${ids.user}-err`, class: 'field-error', hidden: true });
  const pinErr = h('p', { id: `${ids.pin}-err`, class: 'field-error', hidden: true });
  const summary = h('div', { 'aria-live': 'assertive' });
  // Announced to screen readers only; sighted visitors see the form, not a status line.
  const status = h('p', { class: 'sr-only', role: 'status', id: 'boot-status' }, '');
  let loading = false;
  const load = (): Promise<unknown> => {
    status.textContent = S.demo.preparing;
    return ready().then(
      () => {
        status.textContent = S.demo.ready;
      },
      (e: unknown) => {
        status.textContent = S.demo.engineFailed;
        throw e;
      },
    );
  };
  // Touching the form is the first sign the visitor means to sign in: start fetching the engine then, so it is ready by the time the PIN is typed.
  const startLoading = () => {
    if (loading) return;
    loading = true;
    load().catch(() => {
      loading = false;
    });
  };
  const submit = button(S.signin.submit, { kind: 'primary', type: 'submit', block: true });

  const setErr = (el: HTMLElement, input: HTMLElement, msg: string | null) => {
    el.textContent = msg ?? '';
    el.hidden = msg === null;
    if (msg) input.setAttribute('aria-invalid', 'true');
    else input.removeAttribute('aria-invalid');
  };

  const form = h(
    'form',
    { class: 'form', novalidate: true, 'aria-label': S.signin.title },
    summary,
    h('div', { class: 'field' }, h('label', { for: ids.user }, S.signin.username), user, userErr),
    h(
      'div',
      { class: 'field' },
      h('label', { for: ids.pin }, S.signin.pin),
      h('p', { class: 'hint', id: `${ids.pin}-hint` }, S.signin.pinHint),
      pin,
      pinErr,
    ),
    submit,
  );
  form.addEventListener('focusin', startLoading);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (submit.disabled) return;
    summary.replaceChildren();
    setErr(userErr, user, null);
    setErr(pinErr, pin, null);
    const missing: HTMLElement[] = [];
    if (user.value.trim() === '') {
      setErr(userErr, user, S.errors.required);
      missing.push(user);
    }
    if (pin.value === '') {
      setErr(pinErr, pin, S.errors.required);
      missing.push(pin);
    }
    if (missing.length) {
      announce(S.errors.fixCount(missing.length));
      missing[0]?.focus();
      return;
    }
    submit.disabled = true;
    submit.textContent = S.signin.working;
    try {
      try {
        await load();
      } catch {
        throw new ApiError(0, 'engine', S.demo.engineFailed);
      }
      await signIn(user.value.trim().toLowerCase(), pin.value);
      onDone();
    } catch (err) {
      const msg = err instanceof ApiError ? err.message : S.signin.wrong;
      const n = notice('bad', null, msg);
      n.setAttribute('tabindex', '-1');
      summary.replaceChildren(n);
      n.focus();
      submit.disabled = false;
      submit.textContent = S.signin.submit;
    }
  });

  return h(
    'div',
    { class: 'signin stack-l' },
    h(
      'div',
      { class: 'stack' },
      h('h1', { id: 'page-title', tabindex: '-1' }, S.signin.title),
      reason
        ? notice('info', null, reason === 'locked' ? S.signin.locked : S.signin.signedOut)
        : null,
      h('p', null, S.signin.lead),
      status,
    ),
    form,
    h(
      'section',
      { class: 'stack', 'aria-labelledby': 'accounts-title' },
      h('h2', { id: 'accounts-title' }, S.signin.accounts),
      h('p', null, S.signin.pinIs(demo.pin)),
      h(
        'ul',
        { class: 'accounts' },
        ...DEMO_ACCOUNTS.map((u) =>
          h(
            'li',
            null,
            h(
              'div',
              null,
              h('strong', null, LABELS[u]),
              h('br'),
              h('span', { class: 'muted' }, S.signin.notes[u]),
            ),
            button(S.signin.use, {
              small: true,
              ariaLabel: `${S.signin.use} ${LABELS[u]}`,
              onclick: () => {
                user.value = u;
                pin.value = demo.pin;
                submit.focus();
              },
            }),
          ),
        ),
      ),
    ),
  );
}
