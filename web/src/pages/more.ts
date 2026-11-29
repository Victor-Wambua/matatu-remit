import { pageHead } from '../lib/components.ts';
import { h } from '../lib/dom.ts';
import type { RenderResult } from '../lib/router.ts';
import { allowed } from '../lib/session.ts';
import { S } from '../strings.ts';

/** On a phone the bottom bar has room for four places; the rest are here. */
export function morePage(): RenderResult {
  return {
    title: S.nav.more,
    node: h(
      'div',
      { class: 'stack' },
      pageHead(S.nav.more),
      h(
        'ul',
        { class: 'attention' },
        ...(allowed('setup.manage')
          ? [h('li', null, h('a', { href: '#/setup' }, S.nav.setup))]
          : []),
        h('li', null, h('a', { href: '#/audit' }, S.nav.audit)),
      ),
    ),
  };
}
