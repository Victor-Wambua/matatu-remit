import type { AuditRow } from '../../../server/domain/reports.ts';
import type { BookCheck } from '../../../server/domain/books.ts';
import type { TrialBalanceRow } from '../../../server/domain/journal.ts';
import { api } from '../lib/api.ts';
import {
  button,
  dataTable,
  empty,
  notice,
  pageHead,
  sectionTitle,
  status,
  tabBar,
} from '../lib/components.ts';
import { h } from '../lib/dom.ts';
import { formatAmount, formatDateTime } from '../lib/format.ts';
import type { RenderResult } from '../lib/router.ts';
import { S } from '../strings.ts';

const A = S.audit;
const TABS = [
  ['log', A.tabs.log],
  ['books', A.tabs.books],
] as const;

/** Detail is shown as plain words: ids and amounts only, so there is no phone number or PIN to leak. */
const detailText = (d: Record<string, unknown>): string =>
  Object.entries(d)
    .map(([k, v]) => `${k}: ${typeof v === 'object' ? JSON.stringify(v) : String(v)}`)
    .join(', ');

export async function auditPage(q: URLSearchParams): Promise<RenderResult> {
  const tab = q.get('tab') === 'books' ? 'books' : 'log';
  const root = h('div', { class: 'stack-l' }, pageHead(A.title), tabBar('/audit', TABS, tab));
  if (tab === 'log') {
    const rows = await api.get<AuditRow[]>('/api/audit');
    const body = h('div', { class: 'stack' });
    let oldest = rows.at(-1)?.id ?? 0;
    const table = (list: AuditRow[]) =>
      dataTable({
        caption: A.logCaption,
        hideCaption: true,
        wide: true,
        empty: empty(A.empty),
        rows: list,
        columns: [
          { label: A.colWhen, rowHeader: true, cell: (r) => formatDateTime(r.at) },
          {
            label: A.colWho,
            cell: (r) =>
              `${r.actorName} (${S.roles[r.actorRole as keyof typeof S.roles] ?? r.actorRole})`,
          },
          {
            label: A.colWhat,
            cell: (r) => h('span', { class: 'mono' }, `${r.action} ${r.entity} ${r.entityId}`),
          },
          { label: A.colDetail, cell: (r) => detailText(r.detail) },
        ],
      });
    body.append(table(rows));
    const more = button(A.older, {
      onclick: async () => {
        const next = await api.get<AuditRow[]>(`/api/audit?before=${oldest}`);
        if (next.length === 0) {
          more.remove();
          return;
        }
        oldest = next.at(-1)?.id ?? oldest;
        more.before(table(next));
      },
    });
    root.append(h('p', { class: 'muted' }, A.logLead), body, rows.length >= 50 ? more : '');
  } else {
    const { checks, trialBalance } = await api.get<{
      checks: BookCheck[];
      trialBalance: TrialBalanceRow[];
    }>('/api/books');
    root.append(
      h('p', { class: 'muted' }, A.booksLead),
      checks.every((c) => c.ok)
        ? notice('ok', null, 'Every check passes.')
        : notice('bad', null, 'A check failed. Read the detail below.'),
      dataTable({
        caption: A.checksCaption,
        hideCaption: true,
        wide: true,
        rows: checks,
        columns: [
          { label: A.colCheck, rowHeader: true, cell: (c) => c.label },
          { label: A.colResult, cell: (c) => status(c.ok ? 'ok' : 'bad', c.ok ? A.ok : A.bad) },
          { label: A.colDetail, cell: (c) => c.detail },
        ],
      }),
      sectionTitle(A.trialTitle),
      dataTable({
        caption: A.trialCaption,
        hideCaption: true,
        empty: empty(A.empty),
        rows: trialBalance,
        columns: [
          { label: A.colAccount, rowHeader: true, cell: (r) => `${r.account} ${r.name}` },
          { label: A.colDebit, num: true, cell: (r) => formatAmount(r.debit) },
          { label: A.colCredit, num: true, cell: (r) => formatAmount(r.credit) },
        ],
      }),
    );
  }
  return { title: A.title, node: root };
}
